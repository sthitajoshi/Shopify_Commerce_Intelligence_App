import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db/client";
import { reconcile } from "@/lib/reconciliation/reconcile";
import { resolveRange } from "@/lib/metrics/range";
import { encrypt } from "@/lib/security/encryption";
import { ShopifyGraphQLClient } from "@/lib/shopify/client";
import { linkOrderItemsToProducts, persistOrderBundles, persistProducts } from "@/lib/sync/persist";
import { mapOrder } from "@/lib/transform/order.mapper";
import { mapProduct } from "@/lib/transform/product.mapper";
import { getCatalog, getDashboard, getTrends } from "@/services/analytics.service";
import { bag, order, product, refund, variant } from "../fixtures/shopify";
import { FakeShopify } from "../support/fake-shopify";

/**
 * Hand-computed scenario, store timezone America/New_York (UTC-5 in December).
 * Reporting range: 2026-12-01 .. 2026-12-03 (store-local). "Now" = 2026-12-04 10:00 local.
 *
 *  O1  2026-12-01T04:30Z = Nov 30 23:30 local -> OUTSIDE (timezone boundary). Tee-S 1 x 20.00
 *  O2  2026-12-01T05:30Z = Dec 1 00:30 local  -> Tee-S 2 x 20.00 (disc 4.00), Mug 1 x 15.00 (disc 1.50)
 *  O3  Dec 2   -> Tee-M 1 x 20.00, custom "Gift wrap" 1 x 5.00 (no variant)
 *  O4  Dec 2   TEST order -> Mug 3 x 15.00 (excluded, and so is its refund)
 *  O5  Dec 3   CANCELLED  -> Mug 1 x 15.00 (included, like Shopify)
 *  Refunds:
 *   R1 on O1, Dec 3 local: 1 Tee-S, subtotal 20.00, tax 1.60, total 21.60  -> counted (refund date)
 *   R2 on O2, 2026-12-04T03:00Z = Dec 3 22:00 local: 1 Tee-S 18.00 + shipping 5.00, total 23.00
 *   R3 on O4 (test), Dec 3: excluded
 *   R4 on O5, 2026-12-04T06:00Z = Dec 4 01:00 local -> OUTSIDE
 *
 *  Expected: gross 95.00, discounts 5.50, returns 38.00, net 51.50, orders 3, units 6,
 *            units returned 2, AOV 29.8333, refund rate 40.00 %
 */
const NOW = new Date("2026-12-04T15:00:00Z");
const RANGE = { from: "2026-12-01", to: "2026-12-03" };
const TZ = "America/New_York";

function orders() {
  return [
    order(1, {
      processedAt: "2026-12-01T04:30:00Z",
      lines: [{ id: 101, unitPrice: "20.00", quantity: 1, variantId: 11, productId: 1 }],
      refunds: [
        refund({
          id: 1,
          processedAt: "2026-12-03T14:00:00Z",
          lines: [{ lineItemId: 101, quantity: 1, subtotal: "20.00", tax: "1.60" }],
          total: "21.60",
        }),
      ],
    }),
    order(2, {
      processedAt: "2026-12-01T05:30:00Z",
      totalDiscountsSet: bag("5.50"),
      lines: [
        { id: 201, unitPrice: "20.00", quantity: 2, variantId: 11, productId: 1, discounts: ["4.00"] },
        { id: 202, unitPrice: "15.00", quantity: 1, variantId: 20, productId: 2, discounts: ["1.50"] },
      ],
      refunds: [
        refund({
          id: 2,
          processedAt: "2026-12-04T03:00:00Z",
          lines: [{ lineItemId: 201, quantity: 1, subtotal: "18.00" }],
          shipping: ["5.00"],
          total: "23.00",
        }),
      ],
    }),
    order(3, {
      processedAt: "2026-12-02T18:00:00Z",
      lines: [
        { id: 301, unitPrice: "20.00", quantity: 1, variantId: 12, productId: 1 },
        { id: 302, unitPrice: "5.00", quantity: 1, variantId: null, productId: null, sku: null, name: "Gift wrap" },
      ],
    }),
    order(4, {
      processedAt: "2026-12-02T19:00:00Z",
      test: true,
      lines: [{ id: 401, unitPrice: "15.00", quantity: 3, variantId: 20, productId: 2 }],
      refunds: [
        refund({
          id: 3,
          processedAt: "2026-12-03T15:00:00Z",
          lines: [{ lineItemId: 401, quantity: 1, subtotal: "15.00" }],
          total: "15.00",
        }),
      ],
    }),
    order(5, {
      processedAt: "2026-12-03T16:00:00Z",
      cancelledAt: "2026-12-03T17:00:00Z",
      lines: [{ id: 501, unitPrice: "15.00", quantity: 1, variantId: 20, productId: 2 }],
      refunds: [
        refund({
          id: 4,
          processedAt: "2026-12-04T06:00:00Z",
          lines: [{ lineItemId: 501, quantity: 1, subtotal: "15.00" }],
          total: "15.00",
        }),
      ],
    }),
  ];
}

const catalog = [
  product(1, {
    title: "Tee",
    category: { name: "T-Shirts" },
    variants: [
      variant(11, { title: "S", sku: "TEE-S", price: "20.00" }),
      variant(12, { title: "M", sku: "TEE-M", price: "20.00" }),
    ],
  }),
  product(2, { title: "Mug", productType: "Kitchen", variants: [variant(20, { sku: "MUG", price: "15.00" })] }),
  product(3, { title: "Poster", productType: "Decor", variants: [variant(30, { sku: "POSTER", price: "9.00" })] }),
];

let storeId: string;

beforeAll(async () => {
  await prisma.store.deleteMany();
  const store = await prisma.store.create({
    data: {
      shopDomain: "metrics-store.myshopify.com",
      encryptedAccessToken: encrypt("tok", process.env.TOKEN_ENCRYPTION_KEY!),
      scopes: "read_products,read_orders",
      currency: "USD",
      timezone: TZ,
    },
  });
  storeId = store.id;
  await prisma.$transaction(async (tx) => {
    await persistProducts(tx, storeId, catalog.flatMap(mapProduct), false);
    await persistOrderBundles(tx, storeId, orders().map(mapOrder), false);
    await linkOrderItemsToProducts(tx, storeId);
  });
  // A completed initial orders sync covering 30 store-local days back from NOW.
  await prisma.syncLog.create({
    data: {
      storeId,
      entity: "ORDERS",
      syncType: "INITIAL",
      trigger: "CONNECT",
      status: "SUCCESS",
      windowStart: new Date("2026-11-05T05:00:00Z"),
      windowEnd: NOW,
    },
  });
});

afterAll(async () => {
  await prisma.store.deleteMany();
});

describe("dashboard KPIs", () => {
  it("matches the hand-computed figures", async () => {
    const d = await getDashboard(storeId, RANGE, NOW);
    expect(d.kpis).toEqual({
      grossSales: "95.0000",
      discounts: "5.5000",
      returns: "38.0000",
      netSales: "51.5000",
      averageOrderValue: "29.8333",
      refundRate: "40.00",
      netUnits: 4,
      orders: 3,
      unitsSold: 6,
      unitsReturned: 2,
      refundedOrders: 2,
      refundTax: "1.6000",
      shippingRefunded: "5.0000",
      adjustments: "0.0000",
      totalRefunded: "44.6000",
    });
    expect(d.currency).toBe("USD");
    expect(d.coverage).toEqual({ ordersFrom: "2026-11-05", complete: true });
  });

  it("compares with the previous period when it lies inside synced history", async () => {
    const d = await getDashboard(storeId, RANGE, NOW);
    expect(d.previousRange).toEqual({ from: "2026-11-28", to: "2026-11-30", days: 3 });
    expect(d.previous).toMatchObject({ grossSales: "20.0000", orders: 1, returns: "0.0000" });
    expect(d.changes).toMatchObject({ grossSales: "375.00", orders: "200.00", returns: null });
  });

  it("refuses a comparison against unsynced history instead of showing fake growth", async () => {
    const d = await getDashboard(storeId, { from: "2026-11-06", to: "2026-12-03" }, NOW);
    expect(d.previous).toBeNull();
    expect(d.changes).toBeNull();
    expect(d.comparisonUnavailableReason).toBe("OUTSIDE_SYNCED_HISTORY");
  });

  it("returns zeros and null ratios for an empty period", async () => {
    const d = await getDashboard(storeId, { from: "2026-11-10", to: "2026-11-12" }, NOW);
    expect(d.kpis).toMatchObject({ grossSales: "0.0000", orders: 0, averageOrderValue: null, refundRate: null });
  });
});

describe("daily trends", () => {
  it("buckets by store-local day, returns on the refund day, with zero-filled days", async () => {
    const t = await getTrends(storeId, { from: "2026-11-30", to: "2026-12-04" }, NOW);
    expect(t.days.map((d) => [d.date, d.grossSales, d.orders, d.returns, d.unitsReturned])).toEqual([
      ["2026-11-30", "20.0000", 1, "0.0000", 0],
      ["2026-12-01", "55.0000", 1, "0.0000", 0],
      ["2026-12-02", "25.0000", 1, "0.0000", 0],
      ["2026-12-03", "15.0000", 1, "38.0000", 2],
      ["2026-12-04", "0.0000", 0, "15.0000", 1],
    ]);
    expect(t.days[1].netSales).toBe("49.5000");
  });
});

describe("catalog analytics", () => {
  it("ranks products by net sales, including unsold catalog items and custom lines", async () => {
    const c = await getCatalog(
      storeId,
      { ...RANGE, grain: "product", sort: "netSales", direction: "desc", page: 1, pageSize: 25 },
      NOW,
    );
    expect(c.total).toBe(4);
    expect(
      c.items.map((i) => [i.label, i.grossSales, i.discounts, i.returns, i.netSales, i.unitsSold, i.orders]),
    ).toEqual([
      ["Mug", "30.0000", "1.5000", "0.0000", "28.5000", 2, 2],
      ["Tee", "60.0000", "4.0000", "38.0000", "18.0000", 3, 2],
      ["Gift wrap", "5.0000", "0.0000", "0.0000", "5.0000", 1, 1],
      ["Poster", "0.0000", "0.0000", "0.0000", "0.0000", 0, 0],
    ]);
    expect(c.items[1]).toMatchObject({ category: "T-Shirts", variantCount: 2, refundRate: "63.33" });
    expect(c.items[2].category).toBe("Uncategorized");
  });

  it("groups by SKU (variant) and searches across name/SKU", async () => {
    const c = await getCatalog(
      storeId,
      { ...RANGE, grain: "sku", search: "tee-m", sort: "name", direction: "asc", page: 1, pageSize: 25 },
      NOW,
    );
    expect(c.items).toHaveLength(1);
    expect(c.items[0]).toMatchObject({ sku: "TEE-M", label: "Tee / M", grossSales: "20.0000", unitsSold: 1 });
  });

  it("treats LIKE wildcards in the search literally", async () => {
    const c = await getCatalog(
      storeId,
      { ...RANGE, grain: "sku", search: "%", sort: "name", direction: "asc", page: 1, pageSize: 25 },
      NOW,
    );
    expect(c.total).toBe(0);
  });

  it("groups by category and paginates", async () => {
    const page1 = await getCatalog(
      storeId,
      { ...RANGE, grain: "category", sort: "grossSales", direction: "desc", page: 1, pageSize: 2 },
      NOW,
    );
    expect(page1.total).toBe(4);
    expect(page1.items.map((i) => [i.label, i.grossSales])).toEqual([
      ["T-Shirts", "60.0000"],
      ["Kitchen", "30.0000"],
    ]);
    const page2 = await getCatalog(
      storeId,
      { ...RANGE, grain: "category", sort: "grossSales", direction: "desc", page: 2, pageSize: 2 },
      NOW,
    );
    expect(page2.items.map((i) => i.label)).toEqual(["Uncategorized", "Decor"]);
  });
});

describe("reconciliation", () => {
  function fakeClient(fake: FakeShopify) {
    return new ShopifyGraphQLClient({
      shop: "metrics-store.myshopify.com",
      apiVersion: "2026-10",
      getAccessToken: async () => "tok",
      fetchImpl: fake.fetch,
      sleepImpl: async () => {},
    });
  }
  const range = () => resolveRange(RANGE, TZ, NOW);

  it("passes every check when the data is consistent and complete", async () => {
    const fake = new FakeShopify();
    orders().forEach((o) => fake.upsertOrder(o));
    const report = await reconcile(prisma, { storeId, timezone: TZ }, range(), { client: fakeClient(fake), now: NOW });
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(report.status).toBe("PASS");
    expect(byId["kpi-vs-raw-rows"].status).toBe("PASS");
    expect(byId["kpi-vs-daily-trend"].status).toBe("PASS");
    expect(byId["kpi-vs-catalog"].status).toBe("PASS");
    // 4 orders in the period including the test order, on both sides.
    expect(byId["source-order-count"]).toMatchObject({
      status: "PASS",
      expected: { shopifyOrders: 4 },
      actual: { storedOrders: 4 },
    });
    expect(byId["order-discount-header"].status).toBe("PASS");
    expect(byId["unlinked-order-items"]).toMatchObject({ status: "INFO", actual: { unlinkedLines: 1 } });
    expect(report.totals).toMatchObject({ grossSales: "95.0000", netSales: "51.5000" });
  });

  it("fails when Shopify has orders we have not synced", async () => {
    const fake = new FakeShopify();
    [...orders(), order(6, { processedAt: "2026-12-02T12:00:00Z" })].forEach((o) => fake.upsertOrder(o));
    const report = await reconcile(prisma, { storeId, timezone: TZ }, range(), { client: fakeClient(fake), now: NOW });
    expect(report.status).toBe("FAIL");
    expect(report.checks.find((c) => c.id === "source-order-count")).toMatchObject({
      status: "FAIL",
      expected: { shopifyOrders: 5 },
      actual: { storedOrders: 4 },
    });
  });

  it("warns (does not fail) when Shopify cannot be reached, and skips without a client", async () => {
    const fake = new FakeShopify();
    fake.failNext("OrdersCount", 10, () => new Response("forbidden", { status: 403 }));
    const warned = await reconcile(prisma, { storeId, timezone: TZ }, range(), { client: fakeClient(fake), now: NOW });
    expect(warned.status).toBe("WARN");
    const skipped = await reconcile(prisma, { storeId, timezone: TZ }, range(), { client: null, now: NOW });
    expect(skipped.checks.find((c) => c.id === "source-order-count")?.status).toBe("SKIPPED");
    expect(skipped.status).toBe("PASS");
  });
});
