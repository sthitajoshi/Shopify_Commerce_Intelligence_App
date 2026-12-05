# HTTP API

All endpoints are Next.js route handlers under `src/app/api`. The UI pages do not call them (they call services
directly); they exist for integrations, scripts and the sync indicator.

## Conventions

- **Authentication:** the `sci_session` HttpOnly cookie set after OAuth. The store is always taken from the cookie,
  never from a parameter. Unknown query parameters are rejected (`.strict()` schemas), so `?storeId=` returns 400.
- **Success:** `{ "data": … }`.
- **Error:** `{ "error": { "code", "message", "requestId", "issues"? } }`. `issues` appears only for validation errors.
  Unexpected errors return a generic message; the detail is in the server log under the same `requestId`.
- **Money:** strings with 4 decimals (`"29.8333"`). Percentages: strings with 2 decimals. Ratios with a zero
  denominator are `null`.
- **Dates:** `from` / `to` are inclusive store-local `YYYY-MM-DD`. Default: last 30 days including today. Maximum 366
  days; `to` cannot be in the future; `from` must not be after `to`.
- **State-changing requests** (`POST /api/sync`, `POST /api/auth/logout`) must be same-origin: a `Sec-Fetch-Site:
cross-site` request or an `Origin` different from `APP_URL` gets 403 `CROSS_SITE_REQUEST`.

| Status | Code(s)                                                                                           | When                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR`                                                                                | Bad query or body (including malformed JSON), invalid range                                   |
| 401    | `UNAUTHORIZED`                                                                                    | No, expired or forged session; store uninstalled; bad cron credentials                        |
| 401    | `STORE_REAUTH_REQUIRED`, `TOKEN_REJECTED`, `SHOPIFY_UNAUTHORIZED`                                 | Shopify rejected the token and the refresh failed (store becomes `REAUTH_REQUIRED`)           |
| 403    | `CROSS_SITE_REQUEST`                                                                              | Origin check failed                                                                           |
| 409    | `SYNC_IN_PROGRESS`                                                                                | A sync is already running for this store                                                      |
| 502    | `SHOPIFY_SERVER_ERROR`, `SHOPIFY_NETWORK_ERROR`, `SHOPIFY_THROTTLED`, `SHOPIFY_CONTRACT_ERROR`, … | Shopify unavailable, throttled past the retry budget, or returned data that failed validation |
| 500    | `INTERNAL_ERROR`                                                                                  | Anything unexpected                                                                           |

## Endpoints

### Auth

| Method and path                  | Input                                                  | Result                                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/auth/shopify`          | `shop` (`name` or `name.myshopify.com`)                | 302 to Shopify consent; sets the signed OAuth state cookie. Invalid shop → 302 `/connect?error=invalid_shop`                                                                                   |
| `GET /api/auth/shopify/callback` | Shopify's `code`, `shop`, `state`, `timestamp`, `hmac` | 302 `/dashboard` with session cookie; starts the initial sync. Any failed check → 302 `/connect?error=<reason>` (`invalid_hmac`, `invalid_state`, `expired_request`, `insufficient_scopes`, …) |
| `POST /api/auth/logout`          | —                                                      | 204, session cookie expired                                                                                                                                                                    |

### Store and sync

| Method and path                | Input                                                  | Result                                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/store`               | —                                                      | `id, shopDomain, shopName, currency, timezone, status, scopes[], installedAt, lastSyncedAt, syncing`. Never tokens                                                  |
| `POST /api/sync`               | JSON body `{}` or `{ "full": true }` (no other fields) | 202 `{status:"started"}`; the run continues after the response. 409 if one is running                                                                               |
| `GET /api/sync/status`         | —                                                      | `running`, `lastSuccessfulSyncAt` (oldest of the entities), `needsContinuation`, and `entities[]` `{entity, running, hasCheckpoint, lastSuccessfulSyncAt, lastRun}` |
| `GET /api/sync/history`        | `page` ≥ 1, `pageSize` 1–100 (default 20)              | `{total, page, pageSize, items[]}`: `SyncLog` rows newest first with type, trigger, status, window, duration, exact counts and error details                        |
| `GET` or `POST /api/cron/sync` | Header `Authorization: Bearer <CRON_SECRET>`           | 200 `{stores:[{storeId, shopDomain, status}]}`, status per store = `SUCCESS`, `PARTIAL`, `FAILED`, `LOCKED`, `CRASHED` or `DEFERRED`. 401 without a valid secret    |

### Analytics

| Method and path             | Input                                                                                                                                                                                                                                                                                               | Result                                                                                                                                                                                                                                                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/dashboard`        | `from`, `to`                                                                                                                                                                                                                                                                                        | `range`, `previousRange`, `kpis` (gross, discounts, returns, net sales, orders, units sold/returned, net units, AOV, refund rate, refund context), `previous` + `changes` (or `comparisonUnavailableReason: "OUTSIDE_SYNCED_HISTORY"`), `currency`, `timezone`, `coverage {ordersFrom, complete}`, `lastSyncedAt` |
| `GET /api/dashboard/trends` | `from`, `to`                                                                                                                                                                                                                                                                                        | `days[]`: one row per store-local day (zero-filled) with gross, discounts, returns, net sales, orders, units                                                                                                                                                                                                      |
| `GET /api/catalog`          | `from`, `to`, `grain` = `product`\|`sku`\|`category` (default `product`), `q` (≤ 100 chars, literal), `sort` = `netSales`\|`grossSales`\|`discounts`\|`returns`\|`unitsSold`\|`unitsReturned`\|`orders`\|`refundRate`\|`name`, `dir` = `asc`\|`desc`, `page` 1–10000, `pageSize` 1–100 (default 25) | `items[]` with the row's metrics and attributes, `total`, `page`, `pageSize`                                                                                                                                                                                                                                      |
| `GET /api/reconciliation`   | `from`, `to`, `source` = `1` (default, ask Shopify) or `0` (local checks only)                                                                                                                                                                                                                      | `range`, `timezone`, overall `status` (PASS/WARN/FAIL) and `checks[]` `{id, title, status, expected?, actual?, details?}`. See `docs/RECONCILIATION.md`                                                                                                                                                           |

## Examples

```bash
curl -s -b "sci_session=…" "https://<app>/api/dashboard?from=2026-11-01&to=2026-11-30"
curl -s -b "sci_session=…" "https://<app>/api/catalog?grain=sku&sort=returns&dir=desc&q=tee"
curl -s -X POST -H "Authorization: Bearer $CRON_SECRET" "https://<app>/api/cron/sync"
```

Tests covering this contract: `tests/integration/api.test.ts` (auth, isolation, validation, origin, 409, token
leakage), `tests/integration/metrics.test.ts`, `tests/integration/cron.test.ts`.
