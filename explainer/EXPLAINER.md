# Architecture Explainer: Commerce Intelligence for Shopify

Companion to the video `out/architecture-explainer.mp4` (1920×1080, 30 fps, about 3 min 22 s, English narration, subtitles
burned in and as a soft track, plus `out/subtitles.srt`). Everything shown is taken from the code in this repository.
Anything not yet built is labelled as planned.

![Architecture diagram](architecture-diagram.png)

## 1. What the project does

Commerce Intelligence connects to a Shopify store through OAuth and **synchronizes products, orders, line items and
refunds** into its own PostgreSQL model. From that model it computes **gross sales, discounts, returns, net sales,
orders, units, AOV and refund rate**, broken down by **product, SKU and category**, in the store's own time zone.
A **reconciliation** report recomputes those numbers through independent paths and compares them with Shopify's own
order count, so a merchant can see whether the numbers can be trusted.

## 2. Architecture diagram

```mermaid
flowchart LR
  subgraph Clients
    B[Browser<br/>React 19 client components]
    SCH[Scheduler<br/>GitHub Actions every 15 min<br/>Vercel Cron daily]
  end
  subgraph App[One Next.js 16 app on Vercel functions]
    P[Server-rendered pages<br/>src/app/app]
    R[Route handlers<br/>src/app/api]
    SV[Services<br/>src/services]
    SY[Sync engine<br/>src/lib/sync]
    TR[Transform<br/>src/lib/transform]
    M[Metrics + reconciliation<br/>src/lib/metrics, src/lib/reconciliation]
    SC[Shopify client<br/>src/lib/shopify]
    X[Cross-cutting<br/>security, api, env, logger]
  end
  SH[(Shopify Admin<br/>GraphQL 2026-10)]
  DB[(PostgreSQL<br/>Neon prod / Docker local)]

  B --> P
  B -->|JSON| R
  SCH -->|POST /api/cron/sync<br/>Bearer CRON_SECRET| R
  P --> SV
  R --> SV
  SV --> SY
  SV --> M
  SV --> DB
  SY --> TR
  SY --> SC
  SC -->|GraphQL| SH
  SY -->|upserts, locks, logs| DB
  M -->|SQL| DB
```

There are **no queues, no workers and no cache servers**. Long work (sync) runs inside the request function with
`after()`, is time-budgeted, and resumes from database checkpoints.

## 3. Major components and responsibilities

| Component             | Folder                                                                   | Responsible for                                                                                              | Talks to                                                                      |
| --------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Browser               | —                                                                        | Server-rendered pages, plus small client components (range picker, sortable table, sync indicator, charts)   | Pages (navigation), route handlers (`POST /api/sync`, `GET /api/sync/status`) |
| Proxy                 | `src/proxy.ts`                                                           | Per-request CSP nonce on every page                                                                          | Pages                                                                         |
| Server-rendered pages | `src/app/(app)`                                                          | `/dashboard`, `/products`, `/reconciliation`, `/sync`; parse URL params with Zod; call services directly     | Services                                                                      |
| Route handlers        | `src/app/api`                                                            | HTTP adapter: authenticate, check origin, validate, delegate, uniform JSON envelope                          | Services                                                                      |
| Services              | `src/services`                                                           | Use cases and transactions: `analytics`, `sync`, `store` (tokens, refresh), `reconciliation`                 | Sync engine, metrics, Shopify client, database                                |
| Sync engine           | `src/lib/sync`                                                           | Orchestrator, lease lock, per-page transactions, checkpoints, cursors, SyncLog                               | Shopify pagination, transform, database                                       |
| Transform             | `src/lib/transform`                                                      | Pure mapping of Shopify DTOs to domain rows (GIDs, SKUs, money, discounts, refunds)                          | Nothing (no I/O)                                                              |
| Shopify client        | `src/lib/shopify`                                                        | OAuth (HMAC, state, token exchange and refresh), GraphQL transport, cost-based throttling, retries, Zod DTOs | Shopify Admin API                                                             |
| Metrics               | `src/lib/metrics`                                                        | Store-time-zone SQL for KPIs, daily series and the catalog; decimal formulas                                 | Database                                                                      |
| Reconciliation        | `src/lib/reconciliation`                                                 | Independent recomputations, exact comparison, Shopify `ordersCount` check                                    | Database, Shopify client                                                      |
| Cross-cutting         | `src/lib/security`, `src/lib/api`, `src/lib/env.ts`, `src/lib/logger.ts` | Sessions (jose), AES-256-GCM token encryption, origin and cron checks, CSP, env validation, pino logging     | Used by all layers                                                            |
| PostgreSQL            | `prisma/schema.prisma`                                                   | `Store`, `Product`, `Order`, `OrderItem`, `Refund`, `RefundItem`, `SyncState`, `SyncLog`                     | —                                                                             |
| Scheduler             | `.github/workflows/scheduled-sync.yml`, `vercel.json`                    | Calls `/api/cron/sync` every 15 minutes, with a daily Vercel Cron backstop                                   | Route handlers                                                                |

## 4. Technology stack

| Technology                              | Where                                                                    | What it does                                             | Why it is here                                                       | Interacts with         |
| --------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------- |
| Next.js 16 (App Router, Turbopack)      | `src/app`, `src/proxy.ts`, `next.config.ts`                              | Server rendering, route handlers, `after()`              | One deployable for UI and API; work can continue after the response  | React, Vercel          |
| React 19                                | `src/app`, `src/components`                                              | UI; server components fetch through services             | No client data layer to keep in sync                                 | Next.js, Tailwind      |
| TypeScript (strict)                     | everywhere                                                               | Static typing                                            | Type errors fail the build; Shopify DTOs and domain types kept apart | All code               |
| PostgreSQL 16                           | Docker (`docker-compose.yml`), Neon in production                        | Canonical store                                          | Unique keys stop duplicates; `NUMERIC(18,4)` money; time-zone SQL    | Prisma, raw SQL        |
| Prisma 7 (+ `@prisma/adapter-pg`, `pg`) | `prisma/`, `src/lib/db/client.ts`                                        | Schema, migrations, typed client                         | Migrations run on every production build                             | PostgreSQL             |
| Parameterized SQL (`Prisma.sql`)        | `src/lib/metrics/queries.ts`, `src/lib/sync/persist.ts`                  | Aggregations, `ON CONFLICT` upserts                      | Exact insert/update counts; fast indexed range scans                 | PostgreSQL             |
| Zod 4                                   | `src/lib/api/schemas.ts`, `src/lib/shopify/queries.ts`, `src/lib/env.ts` | Runtime validation                                       | Bad input becomes a 400; bad Shopify data never gets stored          | Routes, Shopify client |
| decimal.js                              | `src/lib/metrics/calculations.ts`                                        | Exact decimal arithmetic                                 | Money never touches floating point                                   | Metrics                |
| date-fns + @date-fns/tz                 | `src/lib/metrics/range.ts`, `src/lib/utils/dates.ts`                     | Store-local dates                                        | DST-correct reporting days                                           | Metrics                |
| Tailwind CSS 4 + shadcn/ui (Base UI)    | `src/components/ui`                                                      | Styling and accessible primitives                        | Consistent UI without a custom design system                         | React                  |
| Recharts 3                              | `src/components/dashboard/trend-charts.tsx`                              | Charts                                                   | Sales and orders trends with a table view                            | React                  |
| TanStack Table 9                        | `src/components/catalog/catalog-table.tsx`                               | Table state                                              | Server-side sorting driven by the URL                                | React                  |
| Lucide                                  | components                                                               | Icons                                                    | —                                                                    | React                  |
| jose                                    | `src/lib/security/session.ts`                                            | HS256 JWTs                                               | Signed session and OAuth-state cookies                               | Route handlers         |
| Node `crypto`                           | `src/lib/security/encryption.ts`, `compare.ts`                           | AES-256-GCM, constant-time compare                       | Tokens encrypted at rest; timing-safe secret checks                  | Store service          |
| pino                                    | `src/lib/logger.ts`                                                      | Structured JSON logs                                     | Searchable logs with tokens redacted                                 | All layers             |
| Vitest                                  | `tests/`                                                                 | Unit and integration tests                               | 129 tests, integration on real Postgres                              | Docker Postgres        |
| Docker Compose                          | `docker-compose.yml`                                                     | Local `postgres:16-alpine` with `sci_dev` and `sci_test` | Reproducible local and test databases                                | Prisma, Vitest         |
| Vercel                                  | `vercel.json`, `vercel-build` script                                     | Hosting, build, daily cron                               | Serverless Next.js; migrations before build                          | Neon, GitHub           |
| Neon                                    | env `DATABASE_URL` / `DIRECT_URL`                                        | Managed PostgreSQL                                       | Pooled connection for functions, direct for migrations               | Vercel                 |
| GitHub Actions                          | `.github/workflows/scheduled-sync.yml`                                   | 15-minute scheduler                                      | Vercel Hobby cron only runs daily                                    | Cron route             |

## 5. Request lifecycle: "Sync now"

| #   | What happens                                                                                                                                                                                                                                                                       | Code                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | The merchant clicks **Sync now**. The sync indicator sends `POST /api/sync`                                                                                                                                                                                                        | `src/components/app/sync-indicator.tsx`                                                      |
| 2   | The route checks the origin (`Sec-Fetch-Site` / `Origin` vs `APP_URL`) → 403 if cross-site. `requireSession()` verifies the signed cookie and takes `storeId` from it, never from the request. The body is parsed with a strict Zod schema (malformed JSON → 400)                  | `src/app/api/sync/route.ts`, `src/lib/api/handler.ts`, `src/lib/security/origin.ts`          |
| 3   | `assertNoSyncRunning()` → **409** if a run holds the lock. Otherwise the route returns **202** immediately and schedules `runSyncForStore()` with `after()`                                                                                                                        | `src/services/sync.service.ts`                                                               |
| 4   | The orchestrator acquires a **lease lock** per (store, entity) in `SyncState` (atomic, with heartbeat and expiry)                                                                                                                                                                  | `src/lib/sync/lock.ts`, `orchestrator.ts`                                                    |
| 5   | `getValidAccessToken()` decrypts the token (AES-256-GCM) and refreshes it under an advisory lock if it is about to expire. The GraphQL client waits when Shopify's cost budget is low and retries transient errors                                                                 | `src/services/store.service.ts`, `src/lib/shopify/client.ts`                                 |
| 6   | Each page of products or orders is validated with Zod, mapped by pure functions, and written in **one transaction** with its checkpoint, using `INSERT … ON CONFLICT DO UPDATE` (no duplicates; exact inserted, updated and unchanged counts). Writes are fenced by `lockOwner`    | `src/lib/shopify/pagination.ts`, `src/lib/transform/*`, `src/lib/sync/persist.ts`            |
| 7   | After the whole window commits, `lastSuccessfulCursor` advances and the `SyncLog` row becomes SUCCESS. On a timeout it is PARTIAL; on an error it is FAILED and the cursor does not move. The next run resumes from the checkpoint                                                 | `src/lib/sync/orchestrator.ts`                                                               |
| 8   | The indicator polls `GET /api/sync/status` every 2 s while running, then calls `router.refresh()`. The dashboard server component calls `getDashboard()`, which runs SQL with store-time-zone day boundaries and derives ratios with decimal.js. The merchant sees the new numbers | `src/app/(app)/dashboard/page.tsx`, `src/services/analytics.service.ts`, `src/lib/metrics/*` |

Other flows use the same layers. **OAuth connect** (`/api/auth/shopify` → callback: HMAC, state, timestamp, scopes →
encrypted tokens → session cookie → initial sync). **Scheduled sync** (`/api/cron/sync`: Bearer check, then ACTIVE
stores, least recently synced first, within a 4-minute budget). **Reconciliation** (`/reconciliation` →
`reconciliation.service` → `lib/reconciliation/reconcile.ts`).

## 6. Deployment and operations

- **Local:** `docker compose up -d` (Postgres 16 on :5433, `sci_dev` + `sci_test`), `prisma migrate deploy`, `next dev`, `vitest run`.
- **Production (configured, not yet deployed):** GitHub → Vercel. `vercel-build` = `prisma generate && prisma migrate deploy && next build`, so a failed migration fails the release.
  Neon provides `DATABASE_URL` (pooled, runtime) and `DIRECT_URL` (direct, migrations).
- **Configuration:** environment variables only, validated by Zod at startup (`src/lib/env.ts`); `.env` is gitignored.
- **Scheduling:** GitHub Actions every 15 minutes, Vercel Cron daily, both calling `/api/cron/sync` with `CRON_SECRET`.
- **Observability:** pino JSON logs (to Vercel's log stream) with a `requestId` per API call; `SyncLog` rows on `/sync`.
- **Not used:** Kubernetes, message queues, separate workers, Redis. There is no Dockerfile for the app; Docker is used only for the local database.
- **Planned, not built:** rate limiting, `app/uninstalled` and GDPR webhooks, product-deletion detection.

## 7. Storyboard and narration

| Scene               | Time      | Visual                                                                                                                                                         | Narration (subtitles) |
| ------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| 1 Introduction      | 0:00–0:15 | Title; Shopify store → Commerce Intelligence → dashboard with packets labelled orders, refunds, products; Sync / Analyze / Reconcile cards                     | b01–b02               |
| 2 Architecture      | 0:15–0:47 | The diagram builds up layer by layer: app frame and database; browser, pages, routes, services; sync, transform, metrics, Shopify; cross-cutting and scheduler | b03–b06               |
| 3 Stack             | 0:47–1:19 | Five rows of technology cards (where, why) highlighted in turn                                                                                                 | b07–b10               |
| 4 Request lifecycle | 1:19–2:28 | Same diagram; a step banner (1–8) with check chips; packets travel the real path; DB tables glow when written                                                  | b11–b18               |
| 5 Deployment        | 2:28–3:03 | Laptop (next dev, Docker Compose, Vitest) → GitHub → Vercel build steps → Vercel functions ↔ Neon; env vars; schedulers; "configured, not deployed yet"        | b19–b22               |
| 6 Recap             | 3:03–3:22 | Full diagram, packets looping through the whole lifecycle; built vs planned; closing title                                                                     | b23–b24               |

The full narration with exact wording is in `narration.json` (`text` = subtitles, `say` = spoken form with
pronunciations such as "Next J S"). Timings are generated from the voice clips in `timeline.js`.

## 8. Rebuilding the video

```powershell
cd explainer
npm install
npm run build
```

`npm run build` runs three steps:

1. `voice`: Windows speech engine (System.Speech, offline) → one WAV per beat.
2. `timeline`: measures clips → `timeline.js`, `out/narration.wav`, `out/subtitles.srt`.
3. `render`: headless Chromium renders each frame with `renderAt(t)`; ffmpeg encodes H.264 + AAC + subtitle track.

Requirements: Node 22+, ffmpeg on PATH, a Playwright Chromium in `%LOCALAPPDATA%\ms-playwright` (or set `CHROMIUM_PATH`).
Open `index.html` in a browser to play it live with the narration. To use a better voice, record `out/narration.wav`
yourself and rerun only `npm run render`; the timeline still controls the visuals.
