import { after, NextResponse, type NextRequest } from "next/server";
import { env, requiredScopes } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { safeEqual } from "@/lib/security/compare";
import {
  cookieOptions,
  OAUTH_STATE_COOKIE,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  signSession,
  verifyOAuthState,
} from "@/lib/security/session";
import {
  exchangeCodeForToken,
  isFreshTimestamp,
  isValidShopDomain,
  missingScopes,
  verifyCallbackHmac,
} from "@/lib/shopify/oauth";
import { fetchShopInfo, upsertConnectedStore } from "@/services/store.service";
import { runSyncForStore } from "@/services/sync.service";

export const maxDuration = 300; // the initial sync runs in after() within this budget

/**
 * Step 2 of OAuth. Order of checks matters: cheap, attacker-controlled-input checks first,
 * and nothing is exchanged with Shopify until the request is proven authentic and bound to
 * this browser.
 */
export async function GET(request: NextRequest) {
  const config = env();
  const params = request.nextUrl.searchParams;
  const fail = (reason: string) => {
    const res = NextResponse.redirect(new URL(`/connect?error=${reason}`, config.APP_URL));
    res.cookies.delete(OAUTH_STATE_COOKIE); // state is single-use, even on failure
    return res;
  };

  if (params.get("error")) return fail("access_denied"); // merchant declined on Shopify

  const shop = params.get("shop") ?? "";
  const code = params.get("code");
  const state = params.get("state");

  // 1. Authenticity: request really came from Shopify for this app.
  if (!isValidShopDomain(shop)) return fail("invalid_shop");
  if (!verifyCallbackHmac(params, config.SHOPIFY_API_SECRET)) return fail("invalid_hmac");
  if (!isFreshTimestamp(params.get("timestamp"), Date.now())) return fail("expired_request");

  // 2. CSRF / replay: state must match the nonce we issued to THIS browser, for THIS shop.
  const stateCookie = request.cookies.get(OAUTH_STATE_COOKIE)?.value;
  const stateClaims = stateCookie ? await verifyOAuthState(stateCookie, config.SESSION_SECRET) : null;
  if (!stateClaims || !state || !safeEqual(stateClaims.nonce, state) || stateClaims.shop !== shop) {
    return fail("invalid_state");
  }
  if (!code) return fail("missing_code");

  try {
    // 3. Exchange code -> expiring offline token pair.
    const tokens = await exchangeCodeForToken({
      shop,
      code,
      apiKey: config.SHOPIFY_API_KEY,
      apiSecret: config.SHOPIFY_API_SECRET,
    });
    const missing = missingScopes(tokens.scopes, requiredScopes());
    if (missing.length) {
      logger.warn({ shop, missing }, "oauth granted insufficient scopes");
      return fail("insufficient_scopes");
    }

    // 4. Store metadata (currency + timezone drive every metric) and persistence.
    const info = await fetchShopInfo(shop, tokens.accessToken);
    const store = await upsertConnectedStore(shop, tokens, info);
    logger.info({ shop, storeId: store.id }, "store connected");

    // 5. Kick off the initial (or, on reconnect, incremental) sync after the redirect is sent.
    after(() => runSyncForStore(store.id, { trigger: "CONNECT" }));

    // 6. Session.
    const session = await signSession({ storeId: store.id, shop }, config.SESSION_SECRET);
    const res = NextResponse.redirect(new URL("/dashboard?connected=1", config.APP_URL));
    res.cookies.delete(OAUTH_STATE_COOKIE);
    res.cookies.set(SESSION_COOKIE, session, cookieOptions(SESSION_TTL_SECONDS, config.APP_URL.startsWith("https://")));
    return res;
  } catch (error) {
    const code = error instanceof AppError ? error.code : "INTERNAL_ERROR";
    logger.error({ shop, code, err: error }, "oauth callback failed");
    const reason =
      code === "SHOPIFY_ACCESS_DENIED" || code === "SHOPIFY_FORBIDDEN" ? "access_denied_api" : "connect_failed";
    return fail(reason);
  }
}
