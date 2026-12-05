# Architecture (as built)

A **modular monolith**: one Next.js 16 app deployed to Vercel, one PostgreSQL database (Neon). There is no queue and no
separate worker. Long-running work (sync) is time-budgeted and resumable, so it fits serverless functions.
The original design and its alternatives are in `docs/ENGINEERING_PLAN.md`. This document describes the code as it exists.

```mermaid
flowchart LR
  Browser -->|pages, server-rendered| AppRouter[src/app pages]
  Browser -->|fetch JSON| Routes[src/app/api route handlers]
  Scheduler[GitHub Actions 15 min / Vercel Cron daily] -->|Bearer CRON_SECRET| Routes
  AppRouter --> Services[src/services]
  Routes --> Services
  Services --> Metrics[src/lib/metrics + src/lib/reconciliation]
  Services --> Sync[src/lib/sync]
  Sync --> Transform[src/lib/transform]
  Sync --> Shopify[src/lib/shopify]
  Shopify -->|Admin GraphQL 2026-10| ShopifyAPI[(Shopify)]
  Metrics --> DB[(PostgreSQL)]
  Sync --> DB
  Services --> DB
```

## Layers and rules

| Layer               | Folder                                                                                        | Knows about                                                   | Must not                                                           |
| ------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------ |
| Pages and UI        | `src/app/(app)`, `src/components`                                                             | services (server components only), formatting helpers         | contain business logic; client components never import server code |
| HTTP adapters       | `src/app/api/**/route.ts`                                                                     | Zod schemas, `withApi`, `requireSession`, services            | query the database or call Shopify directly                        |
| Use cases           | `src/services`                                                                                | everything below; owns transactions                           | return Shopify DTOs to callers                                     |
| Metrics             | `src/lib/metrics`                                                                             | canonical tables only (SQL + decimal.js)                      | read Shopify structures                                            |
| Reconciliation      | `src/lib/reconciliation`                                                                      | metrics, raw canonical rows, an optional Shopify count client | change data                                                        |
| Sync engine         | `src/lib/sync`                                                                                | Shopify pagination, transform, persistence, locks             | decide _when_ to run (services and cron do)                        |
| Transform           | `src/lib/transform`                                                                           | Shopify DTO types, domain types                               | do I/O. It is pure                                                 |
| Shopify integration | `src/lib/shopify`                                                                             | OAuth, GraphQL transport, throttling, Zod DTOs                | know about our database                                            |
| Cross-cutting       | `src/lib/security`, `src/lib/api`, `src/lib/logger.ts`, `src/lib/env.ts`, `src/lib/errors.ts` | —                                                             | —                                                                  |

These rules are **enforced by tests**: `tests/unit/architecture.test.ts` reads every import in `src/` and fails if,
for example, a client component imports `@/lib/db`, a route handler runs raw SQL, or the metrics layer imports Shopify code.
It also fails if any `NEXT_PUBLIC_` variable appears, so no secret can be inlined into the browser bundle.

**Swap test.** Adding WooCommerce would mean a new `src/lib/woocommerce` (client + DTOs), new mappers in
`src/lib/transform`, and new `EntitySource`s for the orchestrator. The tables, metrics, reconciliation (apart from the
source count check), APIs and UI would not change. `channel` columns already exist for this.

## Request flows

### Connect (OAuth)

1. `/connect` form → `GET /api/auth/shopify?shop=` validates the domain, issues a single-use nonce in a signed
   HttpOnly cookie (10 min) and redirects to Shopify's consent screen.
2. `GET /api/auth/shopify/callback` checks, in order: shop domain → HMAC → timestamp freshness → state cookie matches
   nonce and shop → code present. Only then does it exchange the code for an **expiring offline token pair**, check the
   granted scopes, fetch shop currency and timezone, and upsert the `Store` with encrypted tokens.
3. It sets the session cookie (signed JWT, 7 days) and redirects to `/dashboard`. The initial sync starts in `after()`.

### Page render (dashboard, products, reconciliation, sync)

`src/app/(app)/layout.tsx` reads the session; with no session, or with an uninstalled store, it redirects to `/connect`.
Each page is a server component: it parses `searchParams` with the same Zod schema as the matching API, calls the
service directly and passes plain serializable props to components. The URL is the state (`from`, `to`, `grain`,
`sort`, `dir`, `q`, `page`). Client components exist only for interaction (range picker, sortable table, sync
indicator, chart tooltips).

### API request

`withApi` wraps every handler: it assigns a `requestId`, maps `ZodError` → 400, `AppError` → its status, and anything
else → a generic 500 (logged with detail). `requireSession` resolves the `storeId` **from the signed cookie only**.
State-changing routes call `assertSameOrigin` first.

### Sync

```
POST /api/sync ─┐                               ┌─ PRODUCTS: fetch page → map → validate → upsert ─┐
cron tick ──────┼─> services/sync.service ─> lib/sync/orchestrator                                 ├─ per-page tx + fenced checkpoint
OAuth connect ──┘    (who, when, budget)        └─ ORDERS:   fetch page → map → validate → upsert ─┘
```

- Per (store, entity) **lease lock** in `SyncState` (atomic acquire, heartbeat through fenced writes, expiry recovery).
- Each page commits in one transaction together with its checkpoint (`pageCursor`), guarded by `WHERE lockOwner = runId`.
- The success cursor (`lastSuccessfulCursor`) advances **only** after the whole window commits. Timeouts end as `PARTIAL`
  and resume from the checkpoint. Errors end as `FAILED` with `errorDetails`, and the cursor is unchanged.
- Initial window: whole catalog + orders processed in the last 30 store-local days. Incremental: `updated_at >= cursor − 5 min`.

### Analytics and reconciliation

`analytics.service` resolves the store-local range (`lib/metrics/range.ts`), runs SQL from `lib/metrics/queries.ts`,
and derives ratios with `lib/metrics/calculations.ts` (decimal.js). Previous-period comparison is returned only when
that period is fully synced. `reconciliation.service` runs `lib/reconciliation/reconcile.ts`, which recomputes the
same numbers through independent paths and optionally asks Shopify for `ordersCount`.

## Cross-cutting concerns

| Concern                  | Where                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Configuration            | `src/lib/env.ts`: Zod-validated, lazy, server-only. Fails fast with the variable name, never the value         |
| Errors                   | `src/lib/errors.ts`: typed `AppError` subclasses with HTTP status and stable `code`                            |
| Logging                  | `src/lib/logger.ts`: pino JSON, redaction of token/secret/HMAC paths, `requestId`/`storeId`/`syncLogId` fields |
| Security headers and CSP | `next.config.ts` (static headers), `src/proxy.ts` + `src/lib/security/csp.ts` (per-request nonce CSP)          |
| Money                    | `NUMERIC(18,4)` + decimal.js; values cross the API as strings                                                  |
| Time                     | `Timestamptz` in UTC; store-local days computed at the query edges                                             |

See also: `docs/DATA_MODEL.md`, `docs/API.md`, `docs/SECURITY.md`, `docs/METRICS.md`, `docs/RECONCILIATION.md`,
`docs/DATA_MAPPING.md`, `docs/DEPLOYMENT.md`.
