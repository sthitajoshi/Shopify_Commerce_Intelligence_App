import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  buildAuthorizeUrl,
  exchangeCodeForToken,
  isFreshTimestamp,
  missingScopes,
  normalizeShopDomain,
  refreshAccessToken,
  verifyCallbackHmac,
} from "@/lib/shopify/oauth";

describe("normalizeShopDomain", () => {
  it.each([
    ["my-store", "my-store.myshopify.com"],
    ["My-Store.myshopify.com", "my-store.myshopify.com"],
    ["https://my-store.myshopify.com/admin/products", "my-store.myshopify.com"],
    ["  shop1.myshopify.com ", "shop1.myshopify.com"],
  ])("accepts %s", (input, expected) => {
    expect(normalizeShopDomain(input)).toBe(expected);
  });

  it.each([
    "",
    "evil.com",
    "my-store.myshopify.com.evil.com",
    "-bad.myshopify.com",
    "a b.myshopify.com",
    "x.myshopify.co",
  ])("rejects %s", (input) => {
    expect(normalizeShopDomain(input)).toBeNull();
  });
});

describe("verifyCallbackHmac", () => {
  // Known-answer vector published in Shopify's OAuth documentation (secret "hush").
  it("matches Shopify's documented example", () => {
    const query = new URLSearchParams(
      "code=0907a61c0c8d55e99db179b68161bc00&hmac=700e2dadb827fcc8609e9d5ce208b2e9cdaab9df07390d2cbca10d7c328fc4bf&shop=some-shop.myshopify.com&state=0.6784241404160823&timestamp=1337178173",
    );
    expect(verifyCallbackHmac(query, "hush")).toBe(true);
  });

  const secret = "test-secret";
  const sign = (params: Record<string, string>) => {
    const message = new URLSearchParams(Object.entries(params).sort(([a], [b]) => a.localeCompare(b))).toString();
    return createHmac("sha256", secret).update(message).digest("hex");
  };

  it("is independent of parameter order", () => {
    const params = { shop: "a.myshopify.com", code: "abc", state: "n1", timestamp: "1700000000", host: "YWRtaW4" };
    const hmac = sign(params);
    const reordered = new URLSearchParams({
      timestamp: params.timestamp,
      hmac,
      host: params.host,
      state: "n1",
      code: "abc",
      shop: params.shop,
    });
    expect(verifyCallbackHmac(reordered, secret)).toBe(true);
  });

  it("rejects any tampered parameter, wrong secret or missing hmac", () => {
    const params = { shop: "a.myshopify.com", code: "abc", state: "n1", timestamp: "1700000000" };
    const hmac = sign(params);
    expect(verifyCallbackHmac(new URLSearchParams({ ...params, code: "abd", hmac }), secret)).toBe(false);
    expect(verifyCallbackHmac(new URLSearchParams({ ...params, shop: "b.myshopify.com", hmac }), secret)).toBe(false);
    expect(verifyCallbackHmac(new URLSearchParams({ ...params, hmac }), "other-secret")).toBe(false);
    expect(verifyCallbackHmac(new URLSearchParams(params), secret)).toBe(false);
  });
});

describe("isFreshTimestamp", () => {
  const now = 1_700_000_000_000;
  it("accepts recent timestamps and small future skew", () => {
    expect(isFreshTimestamp(String(now / 1000 - 30), now)).toBe(true);
    expect(isFreshTimestamp(String(now / 1000 + 30), now)).toBe(true);
  });
  it("rejects stale, far-future and malformed timestamps", () => {
    expect(isFreshTimestamp(String(now / 1000 - 601), now)).toBe(false);
    expect(isFreshTimestamp(String(now / 1000 + 300), now)).toBe(false);
    expect(isFreshTimestamp("abc", now)).toBe(false);
    expect(isFreshTimestamp(null, now)).toBe(false);
  });
});

describe("buildAuthorizeUrl", () => {
  it("requests an offline token with the configured scopes, redirect and state", () => {
    const url = new URL(
      buildAuthorizeUrl({
        shop: "a.myshopify.com",
        apiKey: "key",
        scopes: ["read_products", "read_orders"],
        redirectUri: "https://app/cb",
        state: "nonce",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://a.myshopify.com/admin/oauth/authorize");
    expect(url.searchParams.get("scope")).toBe("read_products,read_orders");
    expect(url.searchParams.get("state")).toBe("nonce");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app/cb");
    expect(url.searchParams.has("grant_options[]")).toBe(false); // online tokens would break background sync
  });
});

describe("token endpoint", () => {
  const tokenJson = {
    access_token: "shpat_new",
    scope: "read_products,read_orders",
    expires_in: 3600,
    refresh_token: "shprt_new",
    refresh_token_expires_in: 7776000,
  };
  const now = () => 1_700_000_000_000;

  it("exchanges a code for an EXPIRING offline token (expiring=1, form-encoded)", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(tokenJson), { status: 200 }));
    const tokens = await exchangeCodeForToken(
      { shop: "a.myshopify.com", code: "c0de", apiKey: "id", apiSecret: "sec" },
      fetchMock as unknown as typeof fetch,
      now,
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://a.myshopify.com/admin/oauth/access_token");
    const body = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(body)).toEqual({ client_id: "id", client_secret: "sec", code: "c0de", expiring: "1" });
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(tokens.accessTokenExpiresAt?.getTime()).toBe(now() + 3600_000);
    expect(tokens.refreshTokenExpiresAt?.getTime()).toBe(now() + 7776000_000);
    expect(tokens.scopes).toEqual(["read_products", "read_orders"]);
  });

  it("refreshes with grant_type=refresh_token", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(tokenJson), { status: 200 }));
    await refreshAccessToken(
      { shop: "a.myshopify.com", refreshToken: "shprt_old", apiKey: "id", apiSecret: "sec" },
      fetchMock as unknown as typeof fetch,
      now,
    );
    const body = new URLSearchParams(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("shprt_old");
  });

  it("classifies 401 as terminal TOKEN_REJECTED and 5xx as retryable", async () => {
    const rejected = vi.fn(async () => new Response(JSON.stringify({ error: "invalid_request" }), { status: 401 }));
    await expect(
      refreshAccessToken(
        { shop: "a.myshopify.com", refreshToken: "x", apiKey: "id", apiSecret: "s" },
        rejected as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "TOKEN_REJECTED", retryable: false });

    const down = vi.fn(async () => new Response("", { status: 503 }));
    await expect(
      refreshAccessToken(
        { shop: "a.myshopify.com", refreshToken: "x", apiKey: "id", apiSecret: "s" },
        down as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "TOKEN_ENDPOINT_UNAVAILABLE", retryable: true });
  });

  it("never calls a non-Shopify host", async () => {
    const fetchMock = vi.fn();
    await expect(
      exchangeCodeForToken(
        { shop: "evil.com", code: "c", apiKey: "id", apiSecret: "s" },
        fetchMock as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "INVALID_SHOP" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("missingScopes", () => {
  it("treats write_X as satisfying read_X", () => {
    expect(missingScopes(["write_products", "read_orders"], ["read_products", "read_orders"])).toEqual([]);
    expect(missingScopes(["read_products"], ["read_products", "read_orders"])).toEqual(["read_orders"]);
  });
});
