# Security

What the app protects, how, and where the code and tests are. Results of the Day 5 review are at the end.

## Assets and trust boundaries

| Asset                                                                                       | Threat                                         | Main control                                                           |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- |
| Shopify access and refresh tokens                                                           | Theft from DB, logs or browser                 | AES-256-GCM at rest, never returned by any API, redacted in logs       |
| A merchant's sales data                                                                     | Another merchant or anonymous user reading it  | `storeId` only from a signed session; every query store-scoped         |
| App secrets (`SHOPIFY_API_SECRET`, `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, `CRON_SECRET`) | Leak to Git or the browser                     | `.env` gitignored, server-only env module, no `NEXT_PUBLIC_` variables |
| Sync and data integrity                                                                     | Forged OAuth callback, CSRF, unauthorized cron | HMAC + state + timestamp checks, origin check, cron bearer secret      |

## Controls

### Shopify OAuth (`src/app/api/auth/shopify/*`, `src/lib/shopify/oauth.ts`)

- Shop domain must match `^[a-z0-9][a-z0-9-]*\.myshopify\.com$` before anything else happens.
- Callback HMAC verified with SHA-256 and a constant-time compare (tested against Shopify's published example).
- `state` is a 32-byte random nonce, bound to the browser and the shop through a signed HttpOnly cookie (10 minutes)
  and deleted after one use, even on failure.
- `timestamp` must be fresh (10 minutes). Granted scopes are checked; missing scopes abort the connection.
- Expiring offline tokens (1 h access, 90-day refresh). Refresh is single-flight per store (Postgres advisory lock).
  A rejected refresh marks the store `REAUTH_REQUIRED`, and the UI asks the merchant to reconnect.
- Least privilege: the analytics app has only `read_products,read_orders`. Seeding uses a separate write-scoped app.

### Token storage (`src/lib/security/encryption.ts`)

AES-256-GCM with a random 96-bit IV per value, stored as `v1:<iv>:<tag>:<ciphertext>`. The key
(`TOKEN_ENCRYPTION_KEY`, 32 bytes) is only in the environment. Tampered ciphertext fails authentication and throws.

### Sessions (`src/lib/security/session.ts`, `src/lib/api/handler.ts`)

- Session = HS256 JWT (jose, algorithm pinned) with `storeId` and `shop`, 7-day expiry.
- Cookie flags: `HttpOnly`, `SameSite=Lax`, `Secure` when `APP_URL` is https, `Path=/`.
- `requireSession` also checks that the store still exists and is not `UNINSTALLED`.
- The `storeId` is never read from the URL or body. Strict schemas reject an extra `storeId` parameter with 400.

### Request forgery

- State-changing routes (`POST /api/sync`, `POST /api/auth/logout`) call `assertSameOrigin`: a request with
  `Sec-Fetch-Site: cross-site`, or with an `Origin` different from `APP_URL`, gets 403 (`src/lib/security/origin.ts`).
  `SameSite=Lax` already blocks cross-site POSTs carrying the cookie; this is defense in depth.
- All read endpoints are side-effect free GETs.

### Scheduled sync (`src/lib/security/cron.ts`)

`Authorization: Bearer <CRON_SECRET>`, compared in constant time. `CRON_SECRET` is required (at least 16 characters) by env validation, and an empty header or secret never matches.

### Browser hardening (`next.config.ts`, `src/proxy.ts`, `src/lib/security/csp.ts`)

- Content Security Policy with a **per-request nonce** and `strict-dynamic`; no `unsafe-inline` scripts,
  `unsafe-eval` only in development. `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`,
  `form-action` limited to self and Shopify's OAuth hosts, `upgrade-insecure-requests` over https.
  `style-src-attr 'unsafe-inline'` is allowed because chart libraries set inline style attributes; this cannot run script.
- `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`, a restrictive `Permissions-Policy`, `poweredByHeader: false`.

### Input handling

- Every query string and body is parsed with a strict Zod schema; bounds on dates (≤ 366 days), page (≤ 10 000),
  page size (≤ 100) and search length (≤ 100).
- SQL uses parameters (`Prisma.sql`). The only interpolated SQL fragments are sort columns chosen from a whitelist.
  Search wildcards (`%`, `_`, `\`) are escaped, so input is matched literally.
- Every Shopify response is validated with Zod before use; unexpected shapes fail the sync page instead of storing bad data.

### Secrets and logging

- `src/lib/env.ts` is `server-only`; validation errors name the variable, never its value.
- pino redaction (`src/lib/logger.ts`) censors access and refresh tokens (plain and encrypted), `authorization`,
  `client_secret`, `hmac` and `x-shopify-access-token` at the top level and one level deep.
- `SyncLog.errorDetails` stores only `{code, message, retryable}`.
- Errors returned to clients are generic for 5xx; the detail is logged with a `requestId`.

### Privacy

No customer personal data is requested from Shopify or stored: no names, emails, addresses, phone numbers or
customer ids. Orders are still "protected customer data" in Shopify terms, so the app needs Level 1 access (README).

## Tests

| File                                                                                      | Covers                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/security.test.ts`                                                             | CSP content (nonce, no unsafe-inline scripts, dev vs prod), origin check matrix, log redaction, static headers                                                                                                                        |
| `tests/unit/oauth.test.ts`, `tests/unit/session.test.ts`, `tests/unit/encryption.test.ts` | HMAC (Shopify example), shop validation, timestamp, JWT tampering and expiry, AES-GCM tamper detection                                                                                                                                |
| `tests/integration/api.test.ts`                                                           | No session / forged session / uninstalled store → 401, store isolation, `storeId` injection → 400, validation, SQL-like input treated as data, no token in `/api/store`, cross-site POST → 403 with no side effect, 409 while syncing |
| `tests/integration/cron.test.ts`                                                          | Missing or wrong bearer → 401                                                                                                                                                                                                         |
| `tests/integration/token-refresh.test.ts`                                                 | Single-flight refresh, rejected refresh → `REAUTH_REQUIRED`                                                                                                                                                                           |
| `tests/unit/architecture.test.ts`                                                         | Client code cannot import server modules or secrets; no `NEXT_PUBLIC_` variables                                                                                                                                                      |

## Day 5 review: findings and fixes

| Finding                                                                           | Severity | Status                                            |
| --------------------------------------------------------------------------------- | -------- | ------------------------------------------------- |
| No Content Security Policy                                                        | Medium   | **Fixed**: nonce-based CSP through `src/proxy.ts` |
| State-changing POSTs relied on `SameSite=Lax` alone                               | Low      | **Fixed**: origin check                           |
| Malformed JSON body to `POST /api/sync` returned 500                              | Low      | **Fixed**: 400 `VALIDATION_ERROR`                 |
| Logger redaction missed nested `headers.authorization` and encrypted token fields | Low      | **Fixed** and tested                              |

## Known limitations (accepted for this scope)

- **No rate limiting.** Analytics endpoints are authenticated and bounded; add Vercel WAF rules or an edge rate limiter
  before opening the app to many merchants.
- **Sessions cannot be revoked server-side** before their 7-day expiry (stateless JWT). Signing out deletes the cookie.
  Rotating `SESSION_SECRET` invalidates all sessions.
- **No `app/uninstalled` or GDPR compliance webhooks.** Not required for a custom-distribution app with no customer
  data; required before public distribution. Until then an uninstalled store is detected when its token is rejected.
- **`npm audit`**: 3 high advisories in `effect`, used only by the Prisma CLI at build time; not reachable from requests.
- **Key rotation** for `TOKEN_ENCRYPTION_KEY` is not automated (the `v1:` prefix leaves room for it); changing the key
  today requires stores to reconnect.
