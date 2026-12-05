import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET, POST } from "@/app/api/cron/sync/route";
import { prisma } from "@/lib/db/client";
import { encrypt } from "@/lib/security/encryption";
import { runScheduledSync } from "@/services/sync.service";

async function makeStore(domain: string, status: "ACTIVE" | "REAUTH_REQUIRED" | "UNINSTALLED", lastSync?: Date) {
  const store = await prisma.store.create({
    data: {
      shopDomain: domain,
      encryptedAccessToken: encrypt("tok", process.env.TOKEN_ENCRYPTION_KEY!),
      scopes: "read_products,read_orders",
      currency: "USD",
      timezone: "UTC",
      status,
    },
  });
  if (lastSync) {
    for (const entity of ["PRODUCTS", "ORDERS"] as const) {
      await prisma.syncState.create({ data: { storeId: store.id, entity, lastSuccessfulSyncAt: lastSync } });
    }
  }
  return store;
}

describe("cron endpoint", () => {
  beforeEach(async () => {
    await prisma.store.deleteMany();
  });
  afterAll(async () => {
    await prisma.store.deleteMany();
  });

  it("rejects requests without the exact bearer secret (GET and POST)", async () => {
    const url = "http://localhost:3000/api/cron/sync";
    for (const handler of [GET, POST]) {
      expect((await handler(new Request(url, { method: "POST" }))).status).toBe(401);
      const wrong = new Request(url, { method: "POST", headers: { authorization: "Bearer nope" } });
      const res = await handler(wrong);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    }
    // Nothing was started.
    expect(await prisma.syncLog.count()).toBe(0);
  });

  it("accepts the secret and reports per-store results", async () => {
    await makeStore("reauth.myshopify.com", "REAUTH_REQUIRED");
    const res = await POST(
      new Request("http://localhost:3000/api/cron/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      }),
    );
    expect(res.status).toBe(200);
    // Only non-ACTIVE stores exist, so no Shopify call is made and none is listed.
    expect(await res.json()).toEqual({ data: { stores: [] } });
  });

  it("orders ACTIVE stores least-recently-synced first and defers what does not fit the budget", async () => {
    const recent = await makeStore("recent.myshopify.com", "ACTIVE", new Date("2026-12-04T10:00:00Z"));
    const stale = await makeStore("stale.myshopify.com", "ACTIVE", new Date("2026-12-01T10:00:00Z"));
    const never = await makeStore("never.myshopify.com", "ACTIVE");
    await makeStore("gone.myshopify.com", "UNINSTALLED");

    // A zero budget defers every store without contacting Shopify.
    const results = await runScheduledSync({ budgetMs: 0 });
    expect(results.map((r) => [r.storeId, r.status])).toEqual([
      [never.id, "DEFERRED"],
      [stale.id, "DEFERRED"],
      [recent.id, "DEFERRED"],
    ]);
  });
});
