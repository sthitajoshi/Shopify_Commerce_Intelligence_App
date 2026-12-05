import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { decrypt, encrypt } from "@/lib/security/encryption";
import { getValidAccessToken } from "@/services/store.service";

const key = () => process.env.TOKEN_ENCRYPTION_KEY!;

async function createStore(opts: { accessExpiresInMs: number; refreshToken?: string | null }) {
  return prisma.store.create({
    data: {
      shopDomain: `t-${Math.random().toString(36).slice(2)}.myshopify.com`,
      encryptedAccessToken: encrypt("shpat_old", key()),
      accessTokenExpiresAt: new Date(Date.now() + opts.accessExpiresInMs),
      encryptedRefreshToken: opts.refreshToken === null ? null : encrypt(opts.refreshToken ?? "shprt_old", key()),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000),
      scopes: "read_products,read_orders",
      currency: "USD",
      timezone: "America/New_York",
    },
  });
}

describe("getValidAccessToken (expiring offline tokens)", () => {
  beforeEach(async () => {
    vi.unstubAllGlobals();
    await prisma.store.deleteMany();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.store.deleteMany();
    await prisma.$disconnect();
  });

  it("returns the stored token without calling Shopify while it is still valid", async () => {
    const store = await createStore({ accessExpiresInMs: 60 * 60_000 });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(getValidAccessToken(store.id)).resolves.toBe("shpat_old");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refreshes exactly once under concurrency and persists the rotated pair encrypted", async () => {
    const store = await createStore({ accessExpiresInMs: 60_000 }); // inside the 5-minute refresh margin
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 150)); // widen the race window
        return new Response(
          JSON.stringify({
            access_token: `shpat_new_${calls}`,
            scope: "read_products,read_orders",
            expires_in: 3600,
            refresh_token: `shprt_new_${calls}`,
            refresh_token_expires_in: 7776000,
          }),
        );
      }),
    );

    const results = await Promise.all(Array.from({ length: 5 }, () => getValidAccessToken(store.id)));

    expect(calls).toBe(1);
    expect(new Set(results)).toEqual(new Set(["shpat_new_1"]));
    const row = await prisma.store.findUniqueOrThrow({ where: { id: store.id } });
    expect(row.encryptedAccessToken).not.toContain("shpat_new_1");
    expect(decrypt(row.encryptedAccessToken, key())).toBe("shpat_new_1");
    expect(decrypt(row.encryptedRefreshToken!, key())).toBe("shprt_new_1");
    expect(row.accessTokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
  });

  it("marks the store REAUTH_REQUIRED when Shopify rejects the refresh token", async () => {
    const store = await createStore({ accessExpiresInMs: -1000 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_request" }), { status: 401 })),
    );
    await expect(getValidAccessToken(store.id)).rejects.toMatchObject({ code: "TOKEN_REJECTED" });
    const row = await prisma.store.findUniqueOrThrow({ where: { id: store.id } });
    expect(row.status).toBe("REAUTH_REQUIRED");
    expect(decrypt(row.encryptedAccessToken, key())).toBe("shpat_old"); // nothing half-written
    await expect(getValidAccessToken(store.id)).rejects.toMatchObject({ code: "STORE_REAUTH_REQUIRED" });
  });
});
