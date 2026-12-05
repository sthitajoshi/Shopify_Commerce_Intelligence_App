import { createHmac } from "node:crypto";
import { z } from "zod";
import { safeEqual } from "@/lib/security/compare";
import { ShopifyAuthError } from "@/lib/errors";

/**
 * Shopify OAuth (authorization code grant) for a non-embedded custom app, with
 * EXPIRING offline access tokens (mandatory for custom apps created on/after 2026-12-01).
 *
 * This module is deliberately free of env/DB access: every function receives its inputs,
 * which keeps it unit-testable and keeps secrets flowing in one direction.
 */

const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** Accepts "my-store", "my-store.myshopify.com", "https://my-store.myshopify.com/admin". Returns null if invalid. */
export function normalizeShopDomain(input: string): string | null {
  let value = input.trim().toLowerCase();
  value = value.replace(/^https?:\/\//, "").split("/")[0] ?? "";
  if (value && !value.includes(".")) value = `${value}.myshopify.com`;
  return SHOP_DOMAIN_RE.test(value) ? value : null;
}

export function isValidShopDomain(shop: string): boolean {
  return SHOP_DOMAIN_RE.test(shop);
}

export function buildAuthorizeUrl(params: {
  shop: string;
  apiKey: string;
  scopes: string[];
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(`https://${params.shop}/admin/oauth/authorize`);
  url.searchParams.set("client_id", params.apiKey);
  url.searchParams.set("scope", params.scopes.join(","));
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", params.state);
  // No grant_options[]=per-user -> offline token (app keeps access when no user is present, needed for sync).
  return url.toString();
}

/**
 * Verifies the `hmac` Shopify appends to the OAuth callback.
 * Algorithm (matches Shopify's official library): drop `hmac` (and legacy `signature`),
 * sort remaining params by key, serialize as a query string, HMAC-SHA256 with the app
 * secret, hex-encode, compare in constant time.
 */
export function verifyCallbackHmac(query: URLSearchParams, apiSecret: string): boolean {
  const provided = query.get("hmac");
  if (!provided) return false;
  const message = buildHmacMessage(query);
  const expected = createHmac("sha256", apiSecret).update(message).digest("hex");
  return safeEqual(expected, provided.toLowerCase());
}

export function buildHmacMessage(query: URLSearchParams): string {
  const entries = [...query.entries()]
    .filter(([key]) => key !== "hmac" && key !== "signature")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return new URLSearchParams(entries).toString();
}

/** Rejects stale callbacks (replay window). Shopify's timestamp is unix seconds. */
export function isFreshTimestamp(timestamp: string | null, nowMs: number, maxAgeSeconds = 600): boolean {
  if (!timestamp || !/^\d+$/.test(timestamp)) return false;
  const ageSeconds = nowMs / 1000 - Number(timestamp);
  return ageSeconds >= -60 && ageSeconds <= maxAgeSeconds; // allow 60s clock skew into the future
}

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  scope: z.string(),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
});

export interface TokenSet {
  accessToken: string;
  accessTokenExpiresAt: Date | null;
  refreshToken: string | null;
  refreshTokenExpiresAt: Date | null;
  scopes: string[];
}

function toTokenSet(raw: unknown, now: number): TokenSet {
  const parsed = TokenResponseSchema.safeParse(raw);
  if (!parsed.success) throw new ShopifyAuthError("TOKEN_RESPONSE_INVALID", "Unexpected token response from Shopify");
  const t = parsed.data;
  return {
    accessToken: t.access_token,
    accessTokenExpiresAt: t.expires_in ? new Date(now + t.expires_in * 1000) : null,
    refreshToken: t.refresh_token ?? null,
    refreshTokenExpiresAt: t.refresh_token_expires_in ? new Date(now + t.refresh_token_expires_in * 1000) : null,
    scopes: t.scope
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

type FetchLike = typeof fetch;

async function postTokenEndpoint(shop: string, body: Record<string, string>, fetchImpl: FetchLike): Promise<unknown> {
  if (!isValidShopDomain(shop)) throw new ShopifyAuthError("INVALID_SHOP", "Invalid shop domain");
  let res: Response;
  try {
    res = await fetchImpl(`https://${shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (cause) {
    throw new ShopifyAuthError("TOKEN_ENDPOINT_UNREACHABLE", "Could not reach Shopify token endpoint", {
      retryable: true,
      cause,
    });
  }
  if (res.status === 401 || res.status === 400) {
    // Shopify returns 401 {error:"invalid_request"} for unknown/replaced/expired/revoked refresh tokens: terminal.
    throw new ShopifyAuthError("TOKEN_REJECTED", `Shopify rejected the token request (HTTP ${res.status})`);
  }
  if (res.status === 429 || res.status >= 500) {
    throw new ShopifyAuthError("TOKEN_ENDPOINT_UNAVAILABLE", `Shopify token endpoint HTTP ${res.status}`, {
      retryable: true,
    });
  }
  if (!res.ok) throw new ShopifyAuthError("TOKEN_REQUEST_FAILED", `Shopify token endpoint HTTP ${res.status}`);
  return res.json();
}

export async function exchangeCodeForToken(
  args: { shop: string; code: string; apiKey: string; apiSecret: string },
  fetchImpl: FetchLike = fetch,
  now: () => number = Date.now,
): Promise<TokenSet> {
  const raw = await postTokenEndpoint(
    args.shop,
    { client_id: args.apiKey, client_secret: args.apiSecret, code: args.code, expiring: "1" },
    fetchImpl,
  );
  return toTokenSet(raw, now());
}

export async function refreshAccessToken(
  args: { shop: string; refreshToken: string; apiKey: string; apiSecret: string },
  fetchImpl: FetchLike = fetch,
  now: () => number = Date.now,
): Promise<TokenSet> {
  const raw = await postTokenEndpoint(
    args.shop,
    {
      client_id: args.apiKey,
      client_secret: args.apiSecret,
      grant_type: "refresh_token",
      refresh_token: args.refreshToken,
    },
    fetchImpl,
  );
  return toTokenSet(raw, now());
}

/** Scope check after grant: merchant could have been shown a different scope set. */
export function missingScopes(granted: string[], required: string[]): string[] {
  const g = new Set(granted);
  // write_X implies read_X in Shopify.
  return required.filter((s) => !g.has(s) && !(s.startsWith("read_") && g.has(s.replace("read_", "write_"))));
}
