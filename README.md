# Commerce Intelligence for Shopify

Connects to a Shopify store, synchronizes products, orders, line items and refunds into a
standardized PostgreSQL model, and turns them into reconciled business metrics (gross/net sales,
orders, units, AOV, refund rate) with product, SKU and category analytics.

**Live app:** https://shopify-commerce-intelligence-app.vercel.app (Vercel + Neon PostgreSQL)

> Status: **complete and deployed.** Connect any Shopify store that has the app installed by entering its
> `*.myshopify.com` domain. The demo uses the development store `sci-demo.myshopify.com`.
> Progress and decisions: [`PROJECT_STATUS.md`](PROJECT_STATUS.md).

## Live results (dev store `sci-demo`, last 30 days)

The dashboard was checked against an independent recomputation straight from the Shopify Admin API. **Every metric matches
exactly**. Full method, row counts and notes: [`docs/RECONCILIATION.md`](docs/RECONCILIATION.md).

| Net sales | Gross sales | Discounts | Returns | Orders | Units sold | AOV     | Refund rate |
| --------- | ----------- | --------- | ------- | ------ | ---------- | ------- | ----------- |
| ₹4,379.60 | ₹4,824.00   | ₹163.00   | ₹281.40 | 39     | 148        | ₹119.51 | 5.83%       |

40 orders in Shopify → 40 rows in the database (1 test order excluded from the metrics), 8 refunds → 8 refund rows, no duplicates.

![Dashboard: KPI cards and daily sales trend for the dev store sci-demo](docs/screenshots/dashboard-kpis.png)

![Dashboard: sales over time, orders per day, refund breakdown and top products](docs/screenshots/dashboard-charts.png)

## Documentation

| Doc                                            | Contents                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------- |
| [`ARCHITECTURE`](docs/ARCHITECTURE.md)         | Layers, rules (enforced by tests), request, sync and analytics flows |
| [`DATA_MODEL`](docs/DATA_MODEL.md)             | Tables, keys, indexes and why                                        |
| [`DATA_MAPPING`](docs/DATA_MAPPING.md)         | Shopify field → canonical column                                     |
| [`METRICS`](docs/METRICS.md)                   | Metric definitions, date attribution, worked example                 |
| [`RECONCILIATION`](docs/RECONCILIATION.md)     | Automated checks and the manual comparison with Shopify reports      |
| [`API`](docs/API.md)                           | Every endpoint, inputs, outputs, error codes                         |
| [`SECURITY`](docs/SECURITY.md)                 | Controls, tests, review findings, known limitations                  |
| [`DEPLOYMENT`](docs/DEPLOYMENT.md)             | Neon, Vercel, Shopify, GitHub Actions, verification checklist        |
| [`DEMO`](docs/DEMO.md)                         | Demo script and likely questions                                     |
| [`ENGINEERING_PLAN`](docs/ENGINEERING_PLAN.md) | Original design and alternatives considered                          |

## Screens

| Page              | What it shows                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `/dashboard`      | 8 KPIs with a previous-period comparison, daily sales (gross, net, returns) and orders charts with a table view, refund breakdown, top products |
| `/products`       | Product, SKU or category performance. Server-side sort, search and pagination. Products with no sales are listed                                |
| `/reconciliation` | Independent recomputations plus Shopify's own order count, each PASS/WARN/FAIL                                                                  |
| `/sync`           | Live state per entity, "Sync now", and paginated run history with exact counts and errors                                                       |

The date range is kept in the URL (`?from&to`, store-local), so views can be shared and are kept when moving between pages.

## Tech stack

Next.js 16 (App Router) · React 19 · TypeScript (strict) · PostgreSQL 16 · Prisma 7 · Zod · jose · pino ·
Vitest · Tailwind CSS 4 · shadcn/ui (Base UI) · Recharts · TanStack Table v9 · Lucide · Shopify Admin GraphQL API `2026-10`.

## Architecture in one paragraph

A modular monolith. `src/lib/shopify` is the only code that knows Shopify (OAuth, GraphQL transport,
throttling, typed DTOs). `src/lib/transform` maps DTOs to our channel-agnostic domain model.
`src/services` orchestrate use cases and own transactions. `src/lib/metrics` computes analytics with SQL
over canonical tables only. Route handlers validate, authenticate and delegate. The layering is enforced by
`tests/unit/architecture.test.ts`. Details and diagrams: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Prerequisites

- Node.js 22+, npm 11+
- Docker Desktop (local PostgreSQL)
- A Shopify Partner account with a development store

## Local setup

```bash
npm install                 # also runs `prisma generate`
cp .env.example .env        # then fill in values (see below)
npm run db:up               # starts Postgres on localhost:5433 (dev DB + test DB)
npm run db:deploy           # applies migrations
npm run dev                 # http://localhost:3000
```

Generate each secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Shopify app setup

Shopify moves this UI around often, so check the labels against the current Dev Dashboard.

1. **Development store**: in the Shopify Dev Dashboard (dev.shopify.com), create a development store.
2. **Create the app**: Dev Dashboard → _Apps_ → _Create app_ → start from the Dev Dashboard. Name it e.g. `Commerce Intelligence (dev)`.
3. **Configure a version** (then release it):
   - App URL: your `APP_URL` (e.g. `http://localhost:3000`)
   - Embed app in Shopify admin: **off** (this is a standalone app)
   - Access scopes: `read_products,read_orders`
   - Redirect URLs: `${APP_URL}/api/auth/shopify/callback`
4. **Distribution**: choose **custom distribution** for your development store.
5. **Protected customer data**: orders are protected data. Under _Access requests → Protected customer data_,
   request Level 1 access with the reason "store sales analytics". We query **no** customer personal fields.
   Without this step, order queries return `ACCESS_DENIED` and the app shows a clear error.
6. **Credentials**: copy _Client ID_ → `SHOPIFY_API_KEY` and _Client secret_ → `SHOPIFY_API_SECRET` in `.env`.
7. Open `http://localhost:3000`, enter `your-store.myshopify.com`, approve. You land on `/dashboard`
   showing the store's name, currency and timezone.

If the Dev Dashboard rejects an `http://localhost` redirect URL, expose the dev server over HTTPS
(`cloudflared tunnel --url http://localhost:3000`) and use the tunnel URL as `APP_URL` and in the app
configuration, or use the deployed Vercel URL.

> Apps created on or after 2026-12-01 receive **expiring** offline access tokens (1 h) with a 90-day
> refresh token. The app refreshes automatically (single-flight per store) and asks the merchant to
> reconnect if the refresh token is rejected.

## Seeding the development store with real orders

A new dev store has no orders. `scripts/seed-dev-store.ts` creates them **through the real Admin API**:
6 products (multi-variant, one variant without a SKU), about 40 orders backdated across the last 28 days,
10% discount codes, shipping, partial refunds, shipping-only refunds and one test order. Our app then
syncs this data like any merchant's data.

The seeder uses a **separate seed app**, so the analytics app keeps read-only scopes:

1. Dev Dashboard → create a second app, `Commerce Intelligence Seeder`, with scopes `write_products,write_orders`,
   then install it on the dev store. It must be in the same organization as the store, because it uses the client credentials grant.
2. Put `SEED_SHOP`, `SEED_CLIENT_ID` and `SEED_CLIENT_SECRET` in `.env`.
3. Run `npm run seed:dev-store -- --confirm` (add `--orders 20` for a quicker run).
   Dev stores accept 5 new orders per minute, so 40 orders take about 8 minutes.
   The script refuses to run against anything that is not a development store.

## Synchronization

- Connecting a store starts the **initial sync** automatically: the whole catalog, plus orders placed in the last 30 store-local days.
- `POST /api/sync` runs an incremental sync (`{"full": true}` re-reads the initial window). `GET /api/sync/status` and `GET /api/sync/history` report progress.
- **Scheduled sync**: `POST /api/cron/sync` with `Authorization: Bearer $CRON_SECRET` runs an incremental sync for every
  ACTIVE store, least recently synced first, within a 4-minute budget. Stores it does not reach are reported as `DEFERRED`.
  - Every 15 minutes: `.github/workflows/scheduled-sync.yml`. Set the repository secret `CRON_SECRET` and the variable `APP_URL`.
  - Daily backstop: Vercel Cron (`vercel.json`). It sends a GET with the same header.
  - Try it locally:
    ```bash
    curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/sync
    ```
- Design: [`docs/ENGINEERING_PLAN.md` §7](docs/ENGINEERING_PLAN.md). Mapping: [`docs/DATA_MAPPING.md`](docs/DATA_MAPPING.md).

## Analytics API

All analytics endpoints use the session cookie. Dates are inclusive store-local `YYYY-MM-DD`, and the default range is the last 30 days.

| Endpoint                                                                         | Returns                                                                                                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/dashboard?from&to`                                                     | Gross, discounts, returns, net sales, orders, units, AOV, refund rate, plus a previous-period comparison (when that period is fully synced) |
| `GET /api/dashboard/trends?from&to`                                              | One row per store-local day. Returns are counted on the refund date                                                                         |
| `GET /api/catalog?grain=product\|sku\|category&q&sort&dir&page&pageSize&from&to` | Performance table, including products with no sales                                                                                         |
| `GET /api/reconciliation?from&to&source=1`                                       | Independent recomputations and Shopify's own order count, each with PASS/WARN/FAIL                                                          |

Definitions: [`docs/METRICS.md`](docs/METRICS.md). Full reference: [`docs/API.md`](docs/API.md).

## Commands

| Command                               | Purpose                                                             |
| ------------------------------------- | ------------------------------------------------------------------- |
| `npm run dev`                         | Development server                                                  |
| `npm run build` / `npm start`         | Production build / serve                                            |
| `npm run typecheck`                   | `tsc --noEmit`                                                      |
| `npm run lint` / `npm run format`     | ESLint / Prettier                                                   |
| `npm test`                            | Unit tests                                                          |
| `npm run test:integration`            | Integration tests (needs `npm run db:up`; uses `DATABASE_URL_TEST`) |
| `npm run test:all`                    | Everything                                                          |
| `npm run db:migrate`                  | Create + apply a migration in development                           |
| `npm run db:studio`                   | Browse the database                                                 |
| `npm run seed:dev-store -- --confirm` | Create test orders in the Shopify dev store (see above)             |

## Security notes

- Shopify tokens are encrypted at rest (AES-256-GCM) and never sent to the browser or logged.
- OAuth callback verifies HMAC, single-use `state` bound to an HttpOnly cookie, timestamp freshness and shop domain.
- Every API reads the store id from a signed session cookie only, so a merchant can only access their own store.
- `.env` is gitignored; only `.env.example` with placeholders is committed.
- Nonce-based Content Security Policy, HSTS and frame denial; same-origin check on state-changing requests.
- No customer personal data is requested or stored. Details and known limitations: [`docs/SECURITY.md`](docs/SECURITY.md).

## Deployment

Vercel and Neon. Step-by-step instructions are in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md). Vercel runs `npm run vercel-build`, which applies migrations before building.
