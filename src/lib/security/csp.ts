/**
 * Content-Security-Policy for HTML responses, built per request with a fresh nonce (set by
 * src/proxy.ts). Next.js reads the nonce from the request's CSP header and applies it to its own
 * inline scripts, so no inline script without the nonce can run.
 *
 * Deliberate allowances:
 *  - style-src-attr 'unsafe-inline': chart and UI libraries render `style=""` attributes
 *    (positions, sizes). Attribute styles cannot execute script.
 *  - form-action includes Shopify's OAuth hosts: the connect form posts to our /api/auth/shopify,
 *    which redirects to Shopify, and browsers apply form-action to that redirect.
 *  - 'unsafe-eval' only in development (React's dev tooling); never in production.
 *  - upgrade-insecure-requests only when served over HTTPS (it would break plain-http localhost).
 */
export const SHOPIFY_OAUTH_HOSTS = [
  "https://*.myshopify.com",
  "https://admin.shopify.com",
  "https://accounts.shopify.com",
];

export function buildContentSecurityPolicy(nonce: string, opts: { dev: boolean; https: boolean }): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${opts.dev ? " 'unsafe-eval'" : ""}`,
    // Dev only: the Next.js dev-tools overlay injects <style> tags without a nonce. A nonce in the
    // list would make browsers ignore 'unsafe-inline', so dev uses 'unsafe-inline' alone.
    opts.dev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self' ${SHOPIFY_OAUTH_HOSTS.join(" ")}`,
    "frame-ancestors 'none'",
    ...(opts.https ? ["upgrade-insecure-requests"] : []),
  ];
  return directives.join("; ");
}

export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
