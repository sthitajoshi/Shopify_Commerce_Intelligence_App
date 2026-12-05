import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db/client";
import { encrypt } from "@/lib/security/encryption";
import { ShopifyGraphQLClient } from "@/lib/shopify/client";
import { acquireLock, ensureSyncState, releaseLock } from "@/lib/sync/lock";
import { runStoreSync, type SyncOptions } from "@/lib/sync/orchestrator";
import { ordersSource, type EntitySource } from "@/lib/sync/sources";
import { order, product, refund, variant } from "../fixtures/shopify";
import { FakeShopify } from "../support/fake-shopify";

const iso = (d: Date) => d.toISOString();
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));

async function makeStore(domain = "fake-store.myshopify.com") {
  return prisma.store.create({
    data: {
      shopDomain: domain,
      encryptedAccessToken: encrypt("tok", process.env.TOKEN_ENCRYPTION_KEY!),
      scopes: "read_products,read_orders",
      currency: "USD",
      timezone: "UTC",
    },
  });
}

function clientFor(fetchImpl: typeof fetch) {
  return new ShopifyGraphQLClient({
    shop: "fake-store.myshopify.com",
    apiVersion: "2026-10",
    getAccessToken: async () => "tok",
    fetchImpl,
    sleepImpl: async () => {},
  });
}

function sync(
  storeId: string,
  fake: FakeShopify | typeof fetch,
  opts: Partial<SyncOptions> = {},
  sources?: EntitySource<unknown>[],
) {
  const fetchImpl = typeof fake === "function" ? fake : fake.fetch;
  return runStoreSync(storeId, { trigger: "MANUAL", ...opts }, { prisma, client: clientFor(fetchImpl), sources });
}

async function counts(storeId: string) {
  const where = { storeId };
  const [products, orders, orderItems, refunds, refundItems] = await Promise.all([
    prisma.product.count({ where }),
    prisma.order.count({ where }),
    prisma.orderItem.count({ where }),
    prisma.refund.count({ where }),
    prisma.refundItem.count({ where }),
  ]);
  return { products, orders, orderItems, refunds, refundItems };
}

const state = (storeId: string, entity: "PRODUCTS" | "ORDERS") =>
  prisma.syncState.findUniqueOrThrow({ where: { storeId_entity: { storeId, entity } } });

/** Catalog: P1 has 5 variants (forces nested variant pagination), P2 one, P3 one without SKU. 25 recent orders + 1 old. */
function seedFake(): FakeShopify {
  const fake = new FakeShopify();
  fake.upsertProduct(
    product(1, {
      title: "Tee",
      variants: [11, 12, 13, 14, 15].map((v) => variant(v, { title: `Size ${v}`, price: "10.00" })),
      updatedAt: daysAgo(60),
    }),
  );
  fake.upsertProduct(product(2, { title: "Mug", variants: [variant(20, { price: "15.00" })], updatedAt: daysAgo(60) }));
  fake.upsertProduct(
    product(3, { title: "Sticker", variants: [variant(30, { sku: null, price: "2.00" })], updatedAt: daysAgo(60) }),
  );

  for (let i = 1; i <= 25; i++) {
    const at = daysAgo(i);
    const lines =
      i === 1
        ? [11, 12, 20, 30].map((v, idx) => ({
            id: 1000 + idx,
            unitPrice: "10.00",
            quantity: 1,
            variantId: v,
            productId: v === 20 ? 2 : v === 30 ? 3 : 1,
          }))
        : [{ id: i * 10, unitPrice: "10.00", quantity: 2, discounts: ["2.00"], variantId: 11, productId: 1 }];
    fake.upsertOrder(order(i, { processedAt: at, updatedAt: at, lines }));
  }
  // Outside the 30-day initial window.
  fake.upsertOrder(
    order(99, {
      processedAt: daysAgo(40),
      updatedAt: daysAgo(40),
      lines: [{ id: 990, unitPrice: "50.00", quantity: 1, variantId: 20, productId: 2 }],
    }),
  );
  return fake;
}

describe("sync engine", () => {
  let storeId: string;

  beforeEach(async () => {
    await prisma.store.deleteMany();
    storeId = (await makeStore()).id;
  });
  afterAll(async () => {
    await prisma.store.deleteMany();
    await prisma.$disconnect();
  });

  it("1. initial sync loads the catalog and only orders placed in the last 30 days", async () => {
    const fake = seedFake();
    const result = await sync(storeId, fake);

    expect(result.status).toBe("SUCCESS");
    expect(result.entities.map((e) => [e.entity, e.syncType])).toEqual([
      ["PRODUCTS", "INITIAL"],
      ["ORDERS", "INITIAL"],
    ]);
    expect(await counts(storeId)).toEqual({ products: 7, orders: 25, orderItems: 28, refunds: 0, refundItems: 0 });

    // Nested pagination happened (P1 has 5 variants, served 2 at a time; order 1 has 4 lines, served 3).
    expect(fake.operationsCalled("ProductVariantsPage").length).toBeGreaterThan(0);
    expect(fake.operationsCalled("OrderLineItemsPage").length).toBeGreaterThan(0);
    // The initial orders query is bounded by processed_at.
    expect(String(fake.operationsCalled("SyncOrders")[0].variables.query)).toMatch(/^processed_at:>=/);

    // Order items are linked to catalog variants; missing SKU stored as NULL.
    expect(await prisma.orderItem.count({ where: { storeId, productId: null } })).toBe(0);
    expect(await prisma.product.count({ where: { storeId, sku: null } })).toBe(1);

    const log = await prisma.syncLog.findFirstOrThrow({ where: { storeId, entity: "ORDERS" } });
    expect(log).toMatchObject({
      status: "SUCCESS",
      syncType: "INITIAL",
      recordsProcessed: 25,
      recordsInserted: 25,
      pagesProcessed: 3,
    });
    expect(log.stats).toMatchObject({ orderItems: { inserted: 28 } });
    const s = await state(storeId, "ORDERS");
    expect(s.lastSuccessfulCursor?.getTime()).toBe(log.windowEnd?.getTime());
    expect(s.activeSyncLogId).toBeNull();
    expect(s.lockOwner).toBeNull();
  });

  it("2. a repeated sync with unchanged data creates no duplicates", async () => {
    const fake = seedFake();
    // One order updated just now sits inside the 5-minute overlap window and is re-read.
    fake.upsertOrder({
      ...order(5, {
        processedAt: daysAgo(5),
        lines: [{ id: 50, unitPrice: "10.00", quantity: 2, discounts: ["2.00"], variantId: 11, productId: 1 }],
      }),
      updatedAt: iso(new Date(Date.now() - 60_000)),
    });
    await sync(storeId, fake);
    const before = await counts(storeId);

    const second = await sync(storeId, fake);
    expect(second.entities.map((e) => e.syncType)).toEqual(["INCREMENTAL", "INCREMENTAL"]);
    expect(await counts(storeId)).toEqual(before);
    const log = await prisma.syncLog.findFirstOrThrow({
      where: { storeId, entity: "ORDERS", syncType: "INCREMENTAL" },
    });
    expect(log).toMatchObject({ recordsProcessed: 1, recordsInserted: 0, recordsUpdated: 0, recordsUnchanged: 1 });

    // A forced full re-sync re-reads everything and still inserts nothing.
    const full = await sync(storeId, fake, { full: true });
    expect(full.status).toBe("SUCCESS");
    expect(await counts(storeId)).toEqual(before);
    const fullLog = await prisma.syncLog.findFirstOrThrow({ where: { storeId, entity: "ORDERS", syncType: "FULL" } });
    expect(fullLog.recordsInserted).toBe(0);
    expect(fullLog.recordsUpdated).toBe(25);
  });

  it("3-6. incremental sync picks up new orders, updated orders, refunds on old orders and product changes", async () => {
    const fake = seedFake();
    await sync(storeId, fake);
    const now = iso(new Date());

    fake.upsertOrder(
      order(200, {
        processedAt: now,
        updatedAt: now,
        lines: [{ id: 2000, unitPrice: "30.00", quantity: 1, variantId: 20, productId: 2 }],
      }),
    ); // new
    fake.upsertOrder({ ...fake.orders.get("gid://shopify/Order/3")!, cancelledAt: now, updatedAt: now }); // updated
    fake.upsertOrder({
      ...fake.orders.get("gid://shopify/Order/99")!, // 40 days old: never synced before
      updatedAt: now,
      refunds: [
        refund({
          id: 7,
          processedAt: now,
          lines: [{ lineItemId: 990, quantity: 1, subtotal: "50.00", tax: "4.00" }],
          total: "54.00",
        }),
      ],
    });
    fake.upsertProduct({
      ...fake.products.get("gid://shopify/Product/2")!,
      updatedAt: now,
      variants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [variant(20, { price: "17.50" })] },
    });

    const result = await sync(storeId, fake);
    expect(result.status).toBe("SUCCESS");
    expect(String(fake.operationsCalled("SyncOrders").at(-1)!.variables.query)).toMatch(/^updated_at:>=/);

    expect(await counts(storeId)).toEqual({ products: 7, orders: 27, orderItems: 30, refunds: 1, refundItems: 1 });
    expect(
      (await prisma.order.findFirstOrThrow({ where: { storeId, externalOrderId: "3" } })).cancelledAt,
    ).not.toBeNull();
    expect(
      (await prisma.product.findFirstOrThrow({ where: { storeId, externalVariantId: "20" } })).price.toString(),
    ).toBe("17.5");

    const refundItem = await prisma.refundItem.findFirstOrThrow({
      where: { storeId },
      include: { orderItem: true, refund: true },
    });
    expect(refundItem.orderItem.externalLineItemId).toBe("990");
    expect(refundItem.refundAmount.toString()).toBe("50");
    expect(refundItem.refundDate.getTime()).toBeGreaterThan(Date.now() - 60_000); // attributed to refund date

    const log = await prisma.syncLog.findFirstOrThrow({
      where: { storeId, entity: "ORDERS", syncType: "INCREMENTAL" },
    });
    expect(log).toMatchObject({ recordsInserted: 2, recordsUpdated: 1 });
  });

  it("7. an API failure mid-run fails the run, keeps the cursor, and the next run resumes from the checkpoint", async () => {
    const fake = seedFake();
    let ordersCalls = 0;
    const flaky: typeof fetch = async (url, init) => {
      const op = /query\s+(\w+)/.exec(JSON.parse(String(init?.body)).query)?.[1];
      if (op === "SyncOrders" && ++ordersCalls >= 2) return new Response("", { status: 503 }); // page 2+ always fails
      return fake.fetch(url, init);
    };

    const failed = await sync(storeId, flaky);
    expect(failed.status).toBe("FAILED");
    expect(failed.entities[1]).toMatchObject({
      entity: "ORDERS",
      status: "FAILED",
      error: { code: "SHOPIFY_SERVER_ERROR", retryable: true },
    });
    expect((await counts(storeId)).orders).toBe(10); // page 1 committed
    const s = await state(storeId, "ORDERS");
    expect(s.lastSuccessfulCursor).toBeNull(); // success cursor NOT advanced
    expect(s.pageCursor).not.toBeNull(); // checkpoint kept
    expect(s.lockOwner).toBeNull(); // lock released on failure
    const failedLog = await prisma.syncLog.findUniqueOrThrow({ where: { id: s.activeSyncLogId! } });
    expect(failedLog.status).toBe("FAILED");
    expect(failedLog.errorDetails).toMatchObject({ code: "SHOPIFY_SERVER_ERROR" });

    const callsBefore = fake.operationsCalled("SyncOrders").length;
    const resumed = await sync(storeId, fake);
    expect(resumed.status).toBe("SUCCESS");
    expect(fake.operationsCalled("SyncOrders").at(callsBefore)!.variables.after).toBe(s.pageCursor); // resumed, not restarted
    expect((await counts(storeId)).orders).toBe(25);
    const done = await prisma.syncLog.findUniqueOrThrow({ where: { id: failedLog.id } });
    expect(done).toMatchObject({ status: "SUCCESS", recordsProcessed: 25, recordsInserted: 25, errorDetails: null });
  });

  it("8. Shopify throttling is retried transparently", async () => {
    const fake = seedFake();
    fake.failNext(
      "SyncOrders",
      2,
      () => new Response(JSON.stringify({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] })),
    );
    const result = await sync(storeId, fake);
    expect(result.status).toBe("SUCCESS");
    expect((await counts(storeId)).orders).toBe(25);
  });

  it("9. a run that exhausts its time budget pauses with a checkpoint and the next run completes it", async () => {
    const fake = seedFake();
    const partial = await sync(storeId, fake, { timeBudgetMs: 0 }, [ordersSource as EntitySource<unknown>]);
    expect(partial.status).toBe("PARTIAL");
    expect((await counts(storeId)).orders).toBe(10);
    const log = await prisma.syncLog.findFirstOrThrow({ where: { storeId, entity: "ORDERS" } });
    expect(log.status).toBe("PARTIAL");

    const completed = await sync(storeId, fake, {}, [ordersSource as EntitySource<unknown>]);
    expect(completed.status).toBe("SUCCESS");
    expect((await counts(storeId)).orders).toBe(25);
    expect(await prisma.syncLog.count({ where: { storeId, entity: "ORDERS" } })).toBe(1); // same run continued
  });

  it("10. concurrent runs never interleave: the second gets LOCKED and no duplicates appear", async () => {
    const fake = seedFake();
    const slow: typeof fetch = async (url, init) => {
      await new Promise((r) => setTimeout(r, 40));
      return fake.fetch(url, init);
    };
    const [a, b] = await Promise.all([sync(storeId, slow), sync(storeId, slow)]);
    const byEntity = (entity: string) => [a, b].map((r) => r.entities.find((e) => e.entity === entity)!.status).sort();
    expect(byEntity("PRODUCTS")).toEqual(["LOCKED", "SUCCESS"]);
    expect(byEntity("ORDERS")).toEqual(["LOCKED", "SUCCESS"]);
    expect(await counts(storeId)).toEqual({ products: 7, orders: 25, orderItems: 28, refunds: 0, refundItems: 0 });
  });

  it("lease lock: atomic acquire, owner-only release, expired leases are recoverable", async () => {
    await ensureSyncState(prisma, storeId, "ORDERS");
    expect(await acquireLock(prisma, storeId, "ORDERS", "worker-a")).toBe(true);
    expect(await acquireLock(prisma, storeId, "ORDERS", "worker-b")).toBe(false);
    await releaseLock(prisma, storeId, "ORDERS", "worker-b"); // not the owner: no effect
    expect(await acquireLock(prisma, storeId, "ORDERS", "worker-b")).toBe(false);

    await prisma.syncState.update({
      where: { storeId_entity: { storeId, entity: "ORDERS" } },
      data: { lockUntil: new Date(Date.now() - 1000) },
    });
    expect(await acquireLock(prisma, storeId, "ORDERS", "worker-b")).toBe(true); // crashed worker's lease expired
  });

  it("store isolation: identical Shopify IDs in two stores never collide", async () => {
    const other = await makeStore("other-store.myshopify.com");
    const fake = seedFake();
    await sync(storeId, fake);
    await sync(other.id, fake);
    expect(await counts(storeId)).toEqual(await counts(other.id));
    expect(await prisma.order.count()).toBe(50);
  });
});
