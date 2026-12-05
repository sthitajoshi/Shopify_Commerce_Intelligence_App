/**
 * CSRF defense-in-depth for cookie-authenticated, state-changing requests.
 * The session cookie is SameSite=Lax (browsers do not send it on cross-site POSTs); on top of that,
 * a browser request must come from our own origin:
 *  - `Sec-Fetch-Site: cross-site` is rejected;
 *  - an `Origin` header, when present, must equal APP_URL's origin.
 * Requests without either header (non-browser clients) carry no ambient cookie risk and pass.
 */
export function isSameOriginRequest(headers: Headers, appUrl: string): boolean {
  if (headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = headers.get("origin");
  if (origin === null) return true;
  try {
    return new URL(origin).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}
