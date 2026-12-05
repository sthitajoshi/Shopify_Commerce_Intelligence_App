import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Route-handler tests through the real handlers, database and session verification.
 * Only `next/headers` is replaced: outside a Next request scope `cookies()` has no request,
 * so the test supplies the browser's cookie jar.
 */
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }),
}));

const { GET: dashboard } = await import("@/app/api/dashboard/route");
const { GET: trends } = await import("@/app/api/dashboard/trends/route");
const { GET: catalog } = await import("@/app/api/catalog/route");
const { GET: storeRoute } = await import("@/app/api/store/route");
const { POST: syncNow } = await import("@/app/api/sync/route");
const { POST: logout } = await import("@/app/api/auth/logout/route");
const { prisma } = await import("@/lib/db/client");
const { encrypt } = await import("@/lib/security/encryption");
const { SESSION_COOKIE, signSession } = await import("@/lib/security/session");
const { persistOrderBundles } = await import("@/lib/sync/persist");
const { mapOrder } = await import("@/lib/transform/order.mapper");
const { order } = await import("../fixtures/shopify");

const APP = "http://localhost:3000";
const get = (path: string) => new NextRequest(`${APP}${path}`);

async function makeStore(domain: string) {
  return prisma.store.create({
    data: {
      shopDomain: domain,
      encryptedAccessToken: encrypt("shpat_never_returned", process.env.TOKEN_ENCRYPTION_KEY!),
      encryptedRefreshToken: encrypt("shprt_never_returned", process.env.TOKEN_ENCRYPTION_KEY!),
      scopes: "read_products,read_orders",
      currency: "USD",
      timezone: "UTC",
    },
  });
}

async function loginAs(storeId: string, shop: string) {
  jar.set(SESSION_COOKIE, await signSession({ storeId, shop }, process.env.SESSION_SECRET!));
}

let storeA: { id: string; shopDomain: string };
let storeB: { id: string; shopDomain: string };

beforeAll(async () => {
  await prisma.store.deleteMany();
  storeA = await makeStore("store-a.myshopify.com");
  storeB = await makeStore("store-b.myshopify.com");
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  await prisma.$transaction((tx) =>
    persistOrderBundles(
      tx,
      storeA.id,
      [order(1, { processedAt: yesterday, lines: [{ id: 11, unitPrice: "40.00", quantity: 2 }] })].map(mapOrder),
      false,
    ),
  );
});
beforeEach(() => jar.clear());
afterAll(async () => {
  await prisma.store.deleteMany();
});

describe("authentication", () => {
  it("rejects requests without a session", async () => {
    const res = await dashboard(get("/api/dashboard"));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it("rejects a session signed with another secret", async () => {
    jar.set(SESSION_COOKIE, await signSession({ storeId: storeA.id, shop: storeA.shopDomain }, "x".repeat(48)));
    expect((await dashboard(get("/api/dashboard"))).status).toBe(401);
  });

  it("rejects the session of an uninstalled store", async () => {
    const gone = await makeStore("gone.myshopify.com");
    await prisma.store.update({ where: { id: gone.id }, data: { status: "UNINSTALLED" } });
    await loginAs(gone.id, gone.shopDomain);
    expect((await storeRoute()).status).toBe(401);
  });
});

describe("store isolation", () => {
  it("serves each session only its own store's data", async () => {
    await loginAs(storeA.id, storeA.shopDomain);
    const a = await (await dashboard(get("/api/dashboard"))).json();
    expect(a.data.kpis).toMatchObject({ grossSales: "80.0000", orders: 1 });

    await loginAs(storeB.id, storeB.shopDomain);
    const b = await (await dashboard(get("/api/dashboard"))).json();
    expect(b.data.kpis).toMatchObject({ grossSales: "0.0000", orders: 0 });
  });

  it("ignores attempts to select another store through the query string", async () => {
    await loginAs(storeB.id, storeB.shopDomain);
    const res = await dashboard(get(`/api/dashboard?storeId=${storeA.id}`));
    expect(res.status).toBe(400); // unknown parameter rejected, never honoured
  });
});

describe("input validation", () => {
  beforeEach(async () => loginAs(storeA.id, storeA.shopDomain));

  it.each([
    ["/api/dashboard?from=2026-02-30", "impossible date"],
    ["/api/dashboard?from=2026-12-01&to=2026-11-01", "inverted range"],
    ["/api/dashboard?to=2999-01-01", "future date"],
    ["/api/dashboard/trends?from=01/12/2026", "wrong format"],
    ['/api/catalog?sort=name;DROP TABLE "Order"', "SQL in sort"],
    ["/api/catalog?grain=customer", "unknown grain"],
    ["/api/catalog?pageSize=1000", "oversized page"],
    ["/api/catalog?dir=sideways", "bad direction"],
  ])("returns 400 for %s (%s)", async (path) => {
    const handler = path.startsWith("/api/catalog")
      ? catalog
      : path.startsWith("/api/dashboard/trends")
        ? trends
        : dashboard;
    const res = await handler(get(path));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.requestId).toEqual(expect.any(String));
  });

  it("treats search text as data, not SQL", async () => {
    const res = await catalog(get(`/api/catalog?q=${encodeURIComponent("' OR 1=1 --")}`));
    expect(res.status).toBe(200);
    expect((await res.json()).data.total).toBe(0);
  });
});

describe("no secret leakage", () => {
  it("never returns tokens in the store profile", async () => {
    await loginAs(storeA.id, storeA.shopDomain);
    const text = await (await storeRoute()).text();
    expect(text).toContain("store-a.myshopify.com");
    expect(text).not.toMatch(/shpat_|shprt_|encrypted|v1:/i);
  });
});

describe("state-changing requests", () => {
  const post = (path: string, headers: Record<string, string>) =>
    new Request(`${APP}${path}`, { method: "POST", headers });

  it("rejects cross-site POSTs before doing anything", async () => {
    await loginAs(storeA.id, storeA.shopDomain);
    const res = await syncNow(post("/api/sync", { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("CROSS_SITE_REQUEST");
    expect(await prisma.syncLog.count({ where: { storeId: storeA.id } })).toBe(0);

    const out = await logout(post("/api/auth/logout", { origin: "https://evil.example" }));
    expect(out.status).toBe(403);
  });

  it("returns 409 while a sync holds the lock", async () => {
    await loginAs(storeA.id, storeA.shopDomain);
    await prisma.syncState.create({
      data: { storeId: storeA.id, entity: "ORDERS", lockOwner: "other", lockUntil: new Date(Date.now() + 60_000) },
    });
    const res = await syncNow(post("/api/sync", { origin: APP, "sec-fetch-site": "same-origin" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("SYNC_IN_PROGRESS");
  });

  it("rejects unexpected body fields", async () => {
    await loginAs(storeB.id, storeB.shopDomain);
    const res = await syncNow(
      new Request(`${APP}/api/sync`, {
        method: "POST",
        headers: { origin: APP },
        body: JSON.stringify({ storeId: storeA.id }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("answers malformed JSON with 400, not 500", async () => {
    await loginAs(storeB.id, storeB.shopDomain);
    const res = await syncNow(
      new Request(`${APP}/api/sync`, { method: "POST", headers: { origin: APP }, body: "{oops" }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
  });

  it("logs out same-origin requests by expiring the session cookie", async () => {
    const res = await logout(post("/api/auth/logout", { origin: APP }));
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${SESSION_COOKIE}=;.*Expires=Thu, 01 Jan 1970`, "i"));
  });
});
