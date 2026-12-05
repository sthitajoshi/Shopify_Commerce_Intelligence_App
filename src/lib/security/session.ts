import { jwtVerify, SignJWT } from "jose";

/**
 * Signed, stateless tokens used for two cookies:
 *  - session cookie: proves this browser completed OAuth for `storeId` (7 days)
 *  - oauth state cookie: binds the OAuth `state` nonce to this browser (10 minutes, single use)
 *
 * HS256 with SESSION_SECRET. Pure functions over (secret, payload) so they are unit-testable.
 */
export const SESSION_COOKIE = "sci_session";
export const OAUTH_STATE_COOKIE = "sci_oauth_state";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
export const OAUTH_STATE_TTL_SECONDS = 60 * 10;

const ISSUER = "commerce-intelligence";

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export interface SessionClaims {
  storeId: string;
  shop: string;
}

export async function signSession(claims: SessionClaims, secret: string): Promise<string> {
  return new SignJWT({ shop: claims.shop })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.storeId)
    .setIssuer(ISSUER)
    .setAudience("session")
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(key(secret));
}

export async function verifySession(token: string, secret: string): Promise<SessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      issuer: ISSUER,
      audience: "session",
      algorithms: ["HS256"],
    });
    if (typeof payload.sub !== "string" || typeof payload.shop !== "string") return null;
    return { storeId: payload.sub, shop: payload.shop };
  } catch {
    return null;
  }
}

export interface OAuthStateClaims {
  nonce: string;
  shop: string;
}

export async function signOAuthState(claims: OAuthStateClaims, secret: string): Promise<string> {
  return new SignJWT({ nonce: claims.nonce, shop: claims.shop })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience("oauth-state")
    .setIssuedAt()
    .setExpirationTime(`${OAUTH_STATE_TTL_SECONDS}s`)
    .sign(key(secret));
}

export async function verifyOAuthState(token: string, secret: string): Promise<OAuthStateClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      issuer: ISSUER,
      audience: "oauth-state",
      algorithms: ["HS256"],
    });
    if (typeof payload.nonce !== "string" || typeof payload.shop !== "string") return null;
    return { nonce: payload.nonce, shop: payload.shop };
  } catch {
    return null;
  }
}

export function cookieOptions(maxAgeSeconds: number, secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: "lax" as const, // Lax: cookie is sent on the top-level GET redirect back from Shopify
    path: "/",
    maxAge: maxAgeSeconds,
  };
}
