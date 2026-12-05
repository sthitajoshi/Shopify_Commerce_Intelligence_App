import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { env, requiredScopes } from "@/lib/env";
import { buildAuthorizeUrl, normalizeShopDomain } from "@/lib/shopify/oauth";
import { cookieOptions, OAUTH_STATE_COOKIE, OAUTH_STATE_TTL_SECONDS, signOAuthState } from "@/lib/security/session";

/**
 * Step 1 of OAuth: validate the shop, mint a single-use nonce bound to this browser via a signed
 * HttpOnly cookie, and redirect the merchant to Shopify's consent screen.
 */
export async function GET(request: NextRequest) {
  const config = env();
  const shop = normalizeShopDomain(request.nextUrl.searchParams.get("shop") ?? "");
  if (!shop) {
    return NextResponse.redirect(new URL("/connect?error=invalid_shop", config.APP_URL));
  }

  const nonce = randomBytes(32).toString("base64url");
  const stateCookie = await signOAuthState({ nonce, shop }, config.SESSION_SECRET);

  const authorizeUrl = buildAuthorizeUrl({
    shop,
    apiKey: config.SHOPIFY_API_KEY,
    scopes: requiredScopes(),
    redirectUri: `${config.APP_URL}/api/auth/shopify/callback`,
    state: nonce,
  });

  const response = NextResponse.redirect(authorizeUrl);
  response.cookies.set(
    OAUTH_STATE_COOKIE,
    stateCookie,
    cookieOptions(OAUTH_STATE_TTL_SECONDS, config.APP_URL.startsWith("https://")),
  );
  return response;
}
