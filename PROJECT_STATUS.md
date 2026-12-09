# Project Status

_Last updated: 2026-12-05 · end of Day 5 (code complete; live verification and deployment wait on account access)_

## Completed (verified by automated tests unless noted)

### Day 1: foundation and auth

- [x] Engineering plan: `docs/ENGINEERING_PLAN.md`
- [x] Next.js 16.5 / TypeScript strict / ESLint / Prettier / security headers. Docker Postgres 16 (dev and test databases)
- [x] Prisma 7.10.1 schema with all canonical entities and 2 migrations
- [x] Env validation, AES-256-GCM token encryption, signed session and OAuth-state cookies
- [x] OAuth with HMAC (checked against Shopify's published example), state, timestamp, scope check, **expiring offline tokens**
- [x] Single-flight token refresh (advisory lock). Terminal rejection → `REAUTH_REQUIRED`
- [x] Throttle-aware GraphQL client with classified retries

### Day 2: data integration and sync engine

- [x] GraphQL operations for products/variants and orders/line items/discount allocations/tax lines/refunds/refund lines/refund shipping/order adjustments (2026-10 field names checked against shopify.dev). No customer PII requested
- [x] Cursor pagination, plus **nested overflow pagination** through `node(id:)` for variants, line items, refund lines, refund shipping lines and adjustments. Page sizes keep query cost < 1,000
- [x] Zod validation of every Shopify response (DTOs) and of every mapped domain record
- [x] Pure mappers (`src/lib/transform`): GID parsing, SKU normalization, category fallback, gross sales, allocated discounts (no double counting), taxes, refunds dated by `processedAt`, shipping/adjustment refunds kept separate, stable key when `RefundLineItem.id` is null
- [x] Idempotent persistence: `INSERT … ON CONFLICT DO UPDATE … RETURNING (xmax = 0)` gives exact inserted/updated counts. `sourceUpdatedAt` guard skips unchanged records
- [x] Sync orchestrator: INITIAL (catalog + 30 store-local days) / INCREMENTAL (`updated_at` − 5 min overlap) / FULL. Per-page transactions with **fenced checkpoints**, resume after failure or timeout, success cursor advances only after the whole window commits, time budget for serverless
- [x] Database lease lock per (store, entity): atomic acquire, heartbeat through fenced writes, expiry recovery, owner-only release
- [x] SyncLog per entity and run: type, trigger, window, counts, child stats, duration, error details
- [x] APIs: `POST /api/sync` (202 + `after()`, 409 while running), `GET /api/sync/status`, `GET /api/sync/history`. Initial sync starts automatically after OAuth connect
- [x] Integration tests against real Postgres with a test-only fake Shopify endpoint: initial sync, unchanged re-sync (no duplicates), full re-sync (0 inserts), new order, updated/cancelled order, **refund on a 40-day-old order**, product price change, 503 mid-run → FAILED + resume from checkpoint, throttling, time-budget pause → resume, concurrent runs (one LOCKED), lock semantics, store isolation
- [x] Dev-store seed script (`scripts/seed-dev-store.ts`) through the real Admin API, using a separate write-scoped app and the client credentials grant, with a development-store guard. **Not yet run against a real store**
- [x] `docs/DATA_MAPPING.md` (source-to-target mapping)
- [x] 64 tests passing. `tsc`, `eslint` and `next build` clean

### Day 3: scheduled sync, metrics, reconciliation

- [x] `POST|GET /api/cron/sync`: Bearer `CRON_SECRET`, constant-time compare. ACTIVE stores only, least recently synced first, shared 4-minute budget, `DEFERRED` reporting. GitHub Actions every 15 min (`.github/workflows/scheduled-sync.yml`), Vercel Cron daily backstop (`vercel.json`)
- [x] Metrics SQL (`src/lib/metrics/queries.ts`): KPI totals, zero-filled daily series and product/SKU/category catalog. Store-timezone days, returns on refund date, test orders excluded, unsold products listed, unlinked lines kept, whitelisted sort, literal search
- [x] Shared decimal formulas (`calculations.ts`): net, AOV, refund rate, % change, percentage points
- [x] Store-local date ranges (`range.ts`): default last 30 days, max 366, DST-correct
- [x] Period comparison **only when the previous period is fully synced** (`OUTSIDE_SYNCED_HISTORY` otherwise). `coverage` flag on every response
- [x] APIs: `GET /api/dashboard`, `/api/dashboard/trends`, `/api/catalog`, `/api/reconciliation`. Zod-validated query strings
- [x] Reconciliation v1: KPI vs raw-row recomputation, vs daily sum, vs category sum, vs Shopify `ordersCount`, plus discount, refund and unlinked-line diagnostics
- [x] `docs/METRICS.md` (with a worked example), `docs/RECONCILIATION.md` (manual Shopify report procedure)
- [x] A test found and fixed a bug: the catalog `ORDER BY` bound to the text output column, so sorting was alphabetical
- [x] 90 tests passing. `tsc`, `eslint`, `prettier` and `next build` clean

### Day 4: UI and deployment preparation

- [x] **Fixed a Day 1 defect:** the Tailwind Turbopack loader was missing from `next.config.ts`, so no utility CSS was generated. This was the "CSS warning". Found while checking the UI in a real browser
- [x] shadcn/ui (Base UI), Lucide, Recharts 3, TanStack Table v9. All versions pinned
- [x] App shell: authenticated layout, nav that keeps the date range, live sync indicator (polls, "Sync now", refreshes the page when a run ends), reauth banner, sign out
- [x] Dashboard: 8 KPI cards with definitions and comparison (direction shown by icon and sign, not color alone), "comparison unavailable" note, sales and orders charts (validated palette, legend, dash patterns, tooltip, table view), refund breakdown, top products
- [x] Products: product/SKU/category grain, server-side sorting through TanStack Table (manual mode), debounced literal search, pagination, unsold products listed
- [x] Reconciliation and Sync history pages. Loading skeleton, error boundary, invalid-range message
- [x] Connect page restyled. `?shop=` prefill used by the reconnect banner
- [x] Checked in the browser (desktop 1280 px and mobile 375 px) against synthetic test data in the isolated `sci_test` database, removed afterwards. No console errors
- [x] Deployment prepared: `DIRECT_URL` for Neon migrations, `vercel-build` runs `prisma migrate deploy`, `docs/DEPLOYMENT.md` (Neon, GitHub, Vercel, Shopify, Actions, verification checklist, rollback)

### Day 5: security review, test hardening, documentation

- [x] Security review (`docs/SECURITY.md`). Fixed: no CSP → **nonce-based CSP** with `strict-dynamic` via `src/proxy.ts`; state-changing POSTs now pass a **same-origin check** (403 otherwise); malformed JSON to `POST /api/sync` returned 500 → 400; logger redaction extended to nested `headers.authorization` and encrypted token fields
- [x] API integration tests (`tests/integration/api.test.ts`, 20): missing/forged session, uninstalled store, store isolation and `storeId` injection, validation errors, SQL-like search as data, no token leakage, cross-site POST rejected with no side effect, 409 while syncing, logout
- [x] Security unit tests (CSP, origin matrix, redaction, headers) and **architecture fitness tests** that enforce the layering from imports (client code never imports server modules; no data access in `src/app`; metrics never import Shopify; no `NEXT_PUBLIC_` variables)
- [x] Reconciliation moved to `src/lib/reconciliation` (it is not a metric)
- [x] Docs: `ARCHITECTURE`, `DATA_MODEL`, `API`, `SECURITY`, `DEMO`; README documentation index
- [x] 129 tests passing (14 files). `tsc`, `eslint`, `prettier` and `next build` clean
- [x] Production build checked in the browser with CSP active: charts render, no CSP violations, sign-out works under the origin check

## Live (2026-12-09)

- [x] Dev store `sci-demo.myshopify.com` created (development store, INR, Asia/Kolkata). The seed script ran through the real Admin API with a client-credentials token: 6 products, 40 orders, 14 discounted, 8 refunds, 1 test order
- [x] Deployed: https://shopify-commerce-intelligence-app.vercel.app (Vercel + Neon). Migrations applied to Neon
- [x] Shopify analytics app points at the production URL. OAuth connect of `sci-demo` works, and both initial syncs succeeded (40 orders, 9 variants)
- [x] Live reconciliation: all 10 dashboard values equal an independent Admin API recomputation (`docs/RECONCILIATION.md`)

## Pending

1. Demo rehearsal (`docs/DEMO.md`): a new order and a refund picked up by incremental sync, and a repeat sync proving no duplicates
2. GitHub Actions 15-minute schedule: add the `CRON_SECRET` secret and `APP_URL` variable to the repository (`docs/DEPLOYMENT.md` §5). The daily Vercel Cron backstop is already active
3. Optional cross-check against Shopify's "Sales over time" report

## Known issues and risks to verify live

- The seed script uses input shapes that were partly unverifiable from the docs: `discountCode.itemPercentageDiscountCode {code, percentage}`, `shippingLines {title, priceSet}`, `inventoryItem.sku`. It prints Shopify `userErrors` verbatim, so any mismatch is a one-line fix.
- Confirmed live: `orderCreate` accepts the client-credentials token. The seeder app must be installed on the store first (otherwise `app_not_installed`).
- The seed run reported `shippingRefunds: 0`: its shipping-only refund was not created, so "Shipping refunded" is ₹0.00 in the live data.
- Product deletions are not detected by `updated_at` queries; deleted products keep their historical rows. Stretch: `products/delete` webhook.
- Line items removed by order edits are not deleted. Shopify sets `currentQuantity` to 0 instead, which we store.
- The initial sync covers 30 days, so the default 30-day dashboard has no previous-period comparison until 60 days of history exist. This is shown explicitly (`OUTSIDE_SYNCED_HISTORY`) rather than as fake growth. Option: an initial window of 60 days.
- `ordersCount` (reconciliation) is documented on shopify.dev but not yet exercised live.
- The catalog `total` is 0 when `page` is past the last page (window count over an empty page).
- `npm audit` reports 3 high-severity advisories in `effect`, a dependency of the **Prisma CLI config loader** (dev and build time only, ReDoS in schema template literals; not reachable from user input). The only "fix" offered downgrades Prisma to 6.x. Tracking an upstream Prisma release.
- The UI has been checked against the live dev store (dashboard, products, sync state).
- No rate limiting; sessions are stateless JWTs that can't be revoked server-side before expiry; no `app/uninstalled` or GDPR webhooks (not required for custom distribution with no customer data). See `docs/SECURITY.md`

## Architectural decisions log

| #     | Decision                                                                                       | Why                                                                                                           | Alternatives rejected                                        |
| ----- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| AD-1  | Modular monolith in one Next.js app                                                            | One deployable, simplest to operate and explain                                                               | Microservices/queues                                         |
| AD-2  | Standalone app, authorization code grant                                                       | Official path for non-embedded custom apps                                                                    | Embedded + token exchange                                    |
| AD-3  | Expiring offline tokens + refresh                                                              | Mandatory for custom apps created ≥ 2026-12-01                                                                | —                                                            |
| AD-4  | Thin in-house GraphQL client                                                                   | Control of refresh, cost throttling, Zod validation                                                           | `@shopify/shopify-api` (documented deviation)                |
| AD-5  | Prisma pinned to 7.10.1                                                                        | npm `latest` tag is an 8.0 RC                                                                                 | Prisma 8 RC                                                  |
| AD-6  | `Refund` header + `RefundItem`                                                                 | Shipping-only / adjustment-only refunds have no lines                                                         | Lines only                                                   |
| AD-7  | Money as NUMERIC(18,4) + decimal.js                                                            | No float error                                                                                                | JS numbers                                                   |
| AD-8  | storeId only from the signed session                                                           | Store isolation by construction                                                                               | User accounts (out of scope)                                 |
| AD-9  | Time-budgeted resumable sync via `after()`, external 15-min scheduler                          | Fits serverless. Vercel Hobby cron is daily                                                                   | Dedicated worker/queue                                       |
| AD-10 | Integration tests on real Postgres                                                             | Proves constraints, upserts, locks                                                                            | Mocked Prisma                                                |
| AD-11 | Raw SQL upserts (`ON CONFLICT … WHERE … RETURNING xmax = 0`)                                   | Conditional no-op updates + exact insert/update counts; Prisma `upsert` can't express either                  | Prisma `upsert`                                              |
| AD-12 | ORDERS entity = order + items + refunds in one transaction per page                            | They arrive in one payload; partial commits would break referential integrity of refunds                      | Separate refund sync                                         |
| AD-13 | Fenced checkpoints (`WHERE lockOwner = runId` inside the page tx)                              | A worker that lost its lease can never commit over the new owner                                              | Lock check only at start                                     |
| AD-14 | Initial orders window by `processed_at`, incremental by `updated_at`                           | Initial = what was sold in the window; incremental = anything that changed, including refunds on older orders | `created_at` everywhere                                      |
| AD-15 | Refund line key fallback `<refundId>:<lineItemId>`                                             | `RefundLineItem.id` is nullable in 2026-10; refunds are immutable, so the key is stable                       | Positional index alone                                       |
| AD-16 | Seeding via a separate write-scoped app + client credentials grant                             | Analytics app stays least-privilege                                                                           | Adding write scopes to the analytics app                     |
| AD-17 | Metrics as SQL over canonical tables; ratios in TS with decimal.js                             | Aggregation stays in Postgres (scales); one tested formula module shared by every screen                      | Materialized daily rollups (premature at this size)          |
| AD-18 | Range boundaries converted at the edges (`date::timestamp AT TIME ZONE tz`)                    | Index-friendly range scans on `orderDate`/`refundDate`; DST-correct                                           | Bucketing every row then filtering                           |
| AD-19 | No previous-period comparison outside synced history                                           | A 30-day initial sync would make "vs previous 30 days" show fake growth                                       | Silently comparing against zeros                             |
| AD-20 | Cron runs synchronously and returns per-store results                                          | Observable in GitHub Actions logs; DB locks make overlapping ticks harmless                                   | Fire-and-forget `after()`                                    |
| AD-21 | Exact-equality reconciliation through independent code paths + Shopify `ordersCount`           | Catches bucketing, aggregation and sync-completeness bugs                                                     | Tolerance-based comparison                                   |
| AD-22 | Pages are server components calling services directly; client components only for interaction  | No client-side data layer, no duplicate fetch logic; business logic stays in services                         | Client fetch of the JSON APIs (APIs remain for integrations) |
| AD-23 | URL is the state for range/grain/sort/search/page                                              | Shareable, back-button friendly, server-rendered                                                              | Client state store                                           |
| AD-24 | Migrations run in `vercel-build`                                                               | A schema change can never ship without its migration; a failed migration fails the deploy                     | Manual migrate step                                          |
| AD-25 | CSP nonce generated per request in `src/proxy.ts`                                              | Blocks injected scripts without `unsafe-inline`; works with Next's streamed scripts                           | Static CSP with hashes (Next inline scripts vary per build)  |
| AD-26 | Same-origin check (`Sec-Fetch-Site` / `Origin`) on state-changing POSTs instead of CSRF tokens | No token plumbing for two endpoints; complements `SameSite=Lax`                                               | Double-submit CSRF tokens                                    |
| AD-27 | Layering enforced by import-scanning tests                                                     | Architecture rules fail CI instead of depending on review                                                     | ESLint boundary plugin (another dependency)                  |
