# Video Transcript: Commerce Intelligence for Shopify (Architecture Explainer)

- File: `explainer/out/architecture-explainer.mp4`
- Length: 3:22 · 1920×1080 · 30 fps · English narration · subtitles burned in and as a soft track (`out/subtitles.srt`)
- Six scenes, 24 narration segments. Timestamps are taken from `timeline.js`, the file that drives the video.

For each segment:
- **Narration** is exactly what is spoken and subtitled.
- **On screen** is what the animation shows at that moment.
- **What it means** gives extra detail behind the narration.

---

## Scene 1: Project introduction (0:00–0:15)

### 0:01–0:07
**Narration:** "Commerce Intelligence for Shopify connects to a store and turns raw orders into sales numbers a merchant can trust."

**On screen:** The title "Commerce Intelligence for Shopify" with the tagline "Architecture walkthrough · built from the actual codebase". It slides up, and three boxes appear in a row:
- **Shopify store** (products · orders · refunds)
- **Commerce Intelligence** (sync · model · metrics)
- **Merchant dashboard** (numbers you can trust)

Data dots labelled *orders*, *refunds* and *products* flow from the store into the app, then on to the dashboard.

**What it means:** The app is a standalone web application. A merchant connects their Shopify store, the app copies the sales data into its own database, and shows reliable business numbers.

### 0:07–0:15
**Narration:** "It syncs products, orders and refunds, reports net sales by product, SKU and category, and proves the numbers match Shopify."

**On screen:** Three capability cards appear one after another:
- ✓ **Sync**: products, orders, refunds → PostgreSQL
- ✓ **Analyze**: gross & net sales by product, SKU, category
- ✓ **Reconcile**: recomputed and checked against Shopify

**What it means:** These are the three jobs of the system: copy the data reliably, calculate metrics correctly, and prove the metrics are right.

---

## Scene 2: High-level architecture (0:15–0:47)

### 0:16–0:22
**Narration:** "The system is one Next.js app with one PostgreSQL database. No queues, no separate workers."

**On screen:** A dashed frame appears, labelled "One Next.js 16 app · modular monolith · deployed as Vercel functions". On the right, the **PostgreSQL** box appears with its 8 tables: Store, Product, Order, OrderItem, Refund, RefundItem, SyncState, SyncLog. A badge reads "no queues · no workers".

**What it means:** Everything runs in one deployable application (a "modular monolith") backed by one database. Long-running work is handled inside the app itself, not by separate background servers.

### 0:22–0:30
**Narration:** "The browser talks to server-rendered pages and JSON route handlers. Both delegate to the services layer, which owns every use case."

**On screen:** Four boxes appear and are connected by arrows:
- **Browser** (merchant · React 19)
- **Server-rendered pages** (`src/app/(app)`: dashboard, products, reconciliation, sync)
- **Route handlers · JSON API** (`src/app/api`: auth, sync, dashboard, catalog, cron)
- **Services · use cases** (`src/services`: analytics, sync, store, reconciliation)

**What it means:** Pages and API endpoints are thin. They read the request and hand the real work to the services layer, so business logic lives in one place.

### 0:30–0:39
**Narration:** "The sync engine pulls from Shopify's GraphQL API, the transform layer maps it into the app's own model, and the metrics layer computes analytics in SQL."

**On screen:** A bottom row of four boxes appears:
- **Sync engine** (`src/lib/sync`)
- **Transform** (`src/lib/transform`, pure mappers)
- **Metrics** (`src/lib/metrics`, SQL + reconciliation)
- **Shopify client** (`src/lib/shopify`, OAuth · GraphQL)

Arrows connect Shopify client → **Shopify Admin API** (GraphQL 2026-10), labelled "GraphQL", and Sync engine and Metrics → PostgreSQL, labelled "SQL".

**What it means:** Only the Shopify client knows Shopify's format. The transform layer converts Shopify data into the app's own neutral model. The metrics layer only ever reads that model, never Shopify directly.

### 0:39–0:47
**Narration:** "Shared modules handle security, validation, config and logging. A scheduler calls a protected cron endpoint to keep data fresh."

**On screen:** A **Cross-cutting** strip appears (`src/lib/security · api · env · logger`: CSP nonce, signed sessions, Zod, AES-256-GCM tokens, pino). The **Scheduler** box appears (GitHub Actions every 15 minutes, Vercel Cron daily), with an arrow labelled "POST /api/cron/sync" into the route handlers.

**What it means:** Security and logging are shared by every layer. A timer outside the app calls a secret-protected endpoint so new orders are pulled in automatically.

---

## Scene 3: Technology stack (0:47–1:19)

### 0:48–0:54 · Platform (runtime)
**Narration:** "Next.js 16 and React 19 render pages on the server and host the API. Strict TypeScript catches mistakes early."

**On screen:**

| Card | Where | Why |
|---|---|---|
| **Next.js 16** | `src/app · src/proxy.ts` | Pages + API in one deployable; `after()` keeps sync running |
| **React 19** | `src/components` | Server components read data; client ones handle clicks |
| **TypeScript strict** | whole codebase | Type errors fail the build; DTOs ≠ domain types |

### 0:55–1:02 · Data (storage)
**Narration:** "PostgreSQL holds the canonical tables. Prisma owns schema and migrations; analytics use parameterized SQL."

**On screen:**

| Card | Where | Why |
|---|---|---|
| **PostgreSQL 16** | Docker locally · Neon in production | Canonical tables; unique keys stop duplicates |
| **Prisma 7** | `prisma/schema.prisma` | Schema, migrations, typed client (pg adapter) |
| **Parameterized SQL** | `lib/metrics · lib/sync/persist` | Time-zone aggregation; ON CONFLICT upserts |

### 1:02–1:09 · Correctness (exactness)
**Narration:** "Zod validates every request and every Shopify response. Money is exact decimals with decimal.js, never floating point."

**On screen:**

| Card | Where | Why |
|---|---|---|
| **Zod 4** | `lib/api/schemas · lib/shopify/queries` | Validates requests, env and Shopify responses |
| **decimal.js** | `lib/metrics/calculations.ts` | Exact money: AOV, refund rate, % change |
| **date-fns + tz** | `lib/metrics/range.ts` | Store-local days, DST-correct ranges |

### 1:10–1:19 · Interface (what users see) and Security & ops (trust)
**Narration:** "Tailwind, shadcn/ui, Recharts and TanStack Table build the UI. jose signs sessions; pino logs JSON with secrets redacted."

**On screen:**

| Card | Where | Why |
|---|---|---|
| **Tailwind 4 + shadcn/ui** | `src/components/ui` | Consistent, accessible components (Base UI) |
| **Recharts 3** | `dashboard/trend-charts.tsx` | Sales and orders charts with a table view |
| **TanStack Table 9** | `catalog/catalog-table.tsx` | Server-side sorting of products, SKUs, categories |
| **jose** | `lib/security/session.ts` | HS256-signed session and OAuth-state cookies |
| **pino** | `src/lib/logger.ts` | Structured JSON logs, tokens redacted |
| **Node crypto** | `lib/security/encryption.ts` | AES-256-GCM encryption of Shopify tokens |

---

## Scene 4: Inside a request, "Sync now" (1:19–2:28)

The architecture diagram returns, dimmed. A banner at the top shows the step number, a title, and check chips for each check performed. Only the parts involved in the current step light up.

### Step 1 / 8 · 1:20–1:26: Merchant clicks "Sync now"
**Narration:** "Let's follow a real action. The merchant clicks Sync now: POST /api/sync."

**On screen:** Chips "POST /api/sync" and "components/app/sync-indicator.tsx". A dot labelled **POST /api/sync** travels from the Browser to the Route handlers.

### Step 2 / 8 · 1:26–1:33: Route handler guards the request
**Narration:** "The route checks the origin, takes the store ID from the signed session cookie, never the request, and validates the body with Zod."

**On screen:** Chips "assertSameOrigin()", "requireSession() → storeId", "Zod .strict() body". Three badges pop up on the route box: **origin ✓**, **session ✓**, **zod ✓**.

**What it means:**
- Cross-site requests are rejected with 403.
- The store comes only from the signed cookie, so a user can never read another store's data.
- Invalid input is rejected with 400.

### Step 3 / 8 · 1:34–1:41: Answer fast, keep working
**Narration:** "A running sync means 409. Otherwise it replies 202 at once, and the sync continues after the response via after()."

**On screen:** Chips "409 if a sync is running", "202 Accepted", "after(() => runSyncForStore())". A **202 Accepted** dot returns to the browser. A label "after() → background" appears, and a dot moves into Services.

### Step 4 / 8 · 1:42–1:47: Take the lease lock
**Narration:** "The orchestrator takes a lease lock in SyncState, so two runs never touch the same store at once."

**On screen:** Chips "SyncState.lockOwner / lockUntil" and "one run per store + entity". Services → Sync engine → PostgreSQL ("acquire lock"). The **SyncState** table glows.

### Step 5 / 8 · 1:48–1:56: Fetch a page from Shopify
**Narration:** "It decrypts the access token, refreshes it if expired, and fetches a page of orders from GraphQL, pausing when Shopify's cost budget runs low."

**On screen:** Chips "decrypt token (AES-256-GCM)", "refresh if expired", "wait for cost budget". The **Store** table glows (that's where the encrypted token lives). A dot labelled **orders(first:, after:)** travels Sync engine → Shopify client → Shopify Admin API, and **page of orders** comes back.

### Step 6 / 8 · 1:56–2:07: Validate, map, persist
**Narration:** "Responses are validated and mapped to Order, OrderItem, Refund and RefundItem rows. Each page commits in one transaction with a checkpoint, using upserts, so nothing duplicates."

**On screen:** Chips "Zod DTO check", "transform → domain rows", "1 page = 1 transaction + checkpoint", "ON CONFLICT upsert". Dots go Sync → Transform (**DTO**) and back (**rows**), then **BEGIN … upsert … COMMIT** goes to PostgreSQL. The **Order, OrderItem, Refund and RefundItem** tables glow.

### Step 7 / 8 · 2:07–2:16: Commit the window
**Narration:** "The cursor advances only after the whole window commits, and SyncLog records exact counts. On failure the cursor stays, and the next run resumes."

**On screen:** Chips "cursor moves only on success", "SyncLog: exact counts", "failure → resume from checkpoint". Dots labelled **advance cursor** and **SyncLog SUCCESS** reach the database. The **SyncState** and **SyncLog** tables glow.

**What it means:** A failed or interrupted sync never pretends to be complete. Progress is saved, and the next run continues from the checkpoint.

### Step 8 / 8 · 2:16–2:28: Merchant sees new numbers
**Narration:** "The browser polls /api/sync/status. When the run ends, the page refreshes: the dashboard calls the analytics service, which runs SQL in the store's time zone."

**On screen:** Chips "GET /api/sync/status (poll)", "router.refresh()", "analytics.service → SQL in store time zone". The path then runs:
1. Polling dots go Browser → Route handlers.
2. A **refresh** goes Browser → Pages → Services → Metrics → PostgreSQL (**SQL**).
3. A **new numbers** dot travels back to the Browser.

---

## Scene 5: Infrastructure and deployment (2:28–3:03)

### 2:29–2:36: Local development
**Narration:** "Locally, Docker Compose runs PostgreSQL 16 with dev and test databases, and Vitest runs unit and integration tests against it."

**On screen:** A **Developer laptop** group with three boxes:
- **next dev** (`npm run dev · :3000`)
- **Docker Compose** (`postgres:16-alpine · :5433`, sci_dev + sci_test databases)
- **Vitest** (`npm run test:all`, unit + integration on real Postgres)

### 2:37–2:45: From GitHub to production
**Narration:** "Production is configured for Vercel: GitHub to a build that runs prisma migrate deploy before next build, so a bad migration stops the release."

**On screen:**
1. A **git push** arrow → **GitHub** (private repository, .github/workflows).
2. **Vercel build** (`npm run vercel-build`). Three steps tick ✓ in order: `prisma generate`, `prisma migrate deploy`, `next build`.
3. **deploy** → **Vercel functions** (production, Next.js app, maxDuration 300 s).

A tag reads **"configured · not deployed yet"**.

### 2:45–2:54: Database and configuration
**Narration:** "Neon hosts PostgreSQL: pooled connection for the app, direct for migrations. Secrets live in environment variables, validated at startup."

**On screen:**
- **Neon PostgreSQL** with "DATABASE_URL · pooled" and "DIRECT_URL · migrations". An arrow labelled "app queries" comes from the functions, and a dashed "migrations" line comes from the build.
- An **Environment variables** panel, "validated by Zod at startup · src/lib/env.ts", with chips: APP_URL, DATABASE_URL, DIRECT_URL, SHOPIFY_API_KEY, SHOPIFY_API_SECRET, SHOPIFY_SCOPES, TOKEN_ENCRYPTION_KEY, SESSION_SECRET, CRON_SECRET, LOG_LEVEL.

### 2:54–3:03: Scheduling, security and logs
**Narration:** "GitHub Actions triggers sync every 15 minutes, Vercel Cron daily. Pages get a nonce-based security policy; logs are JSON."

**On screen:**
- A **Scheduled sync** box (GitHub Actions every 15 min, Vercel Cron daily 04:00 UTC backstop), with dots travelling along "POST /api/cron/sync · Bearer CRON_SECRET" to the Vercel functions.
- Pills "CSP nonce · HSTS" and "pino JSON → Vercel logs".

---

## Scene 6: The whole system (3:03–3:22)

### 3:04–3:12
**Narration:** "Together: Shopify data flows through a validated, resumable sync into one clean model, and the metrics are cross-checked by reconciliation."

**On screen:** The complete architecture diagram at full brightness, every connection visible. Data dots loop through the full request lifecycle: Browser → API → Services → Sync → Shopify → back → Database → Metrics → Pages → Browser.

### 3:12–3:19
**Narration:** "Rate limiting and webhooks are planned, not built. What is built: one app, one database, every step tested."

**On screen:** Two pills appear: **"planned: rate limiting · webhooks"** and **"built & tested: 129 unit + integration tests"**.

### 3:19–3:22: Closing card
**On screen:** The diagram fades. The closing title reads **"Commerce Intelligence for Shopify · One app · one database · reconciled metrics"**.

---

## Full narration (continuous script)

> Commerce Intelligence for Shopify connects to a store and turns raw orders into sales numbers a merchant can trust. It syncs products, orders and refunds, reports net sales by product, SKU and category, and proves the numbers match Shopify.
>
> The system is one Next.js app with one PostgreSQL database. No queues, no separate workers. The browser talks to server-rendered pages and JSON route handlers. Both delegate to the services layer, which owns every use case. The sync engine pulls from Shopify's GraphQL API, the transform layer maps it into the app's own model, and the metrics layer computes analytics in SQL. Shared modules handle security, validation, config and logging. A scheduler calls a protected cron endpoint to keep data fresh.
>
> Next.js 16 and React 19 render pages on the server and host the API. Strict TypeScript catches mistakes early. PostgreSQL holds the canonical tables. Prisma owns schema and migrations; analytics use parameterized SQL. Zod validates every request and every Shopify response. Money is exact decimals with decimal.js, never floating point. Tailwind, shadcn/ui, Recharts and TanStack Table build the UI. jose signs sessions; pino logs JSON with secrets redacted.
>
> Let's follow a real action. The merchant clicks Sync now: POST /api/sync. The route checks the origin, takes the store ID from the signed session cookie, never the request, and validates the body with Zod. A running sync means 409. Otherwise it replies 202 at once, and the sync continues after the response via after(). The orchestrator takes a lease lock in SyncState, so two runs never touch the same store at once. It decrypts the access token, refreshes it if expired, and fetches a page of orders from GraphQL, pausing when Shopify's cost budget runs low. Responses are validated and mapped to Order, OrderItem, Refund and RefundItem rows. Each page commits in one transaction with a checkpoint, using upserts, so nothing duplicates. The cursor advances only after the whole window commits, and SyncLog records exact counts. On failure the cursor stays, and the next run resumes. The browser polls /api/sync/status. When the run ends, the page refreshes: the dashboard calls the analytics service, which runs SQL in the store's time zone.
>
> Locally, Docker Compose runs PostgreSQL 16 with dev and test databases, and Vitest runs unit and integration tests against it. Production is configured for Vercel: GitHub to a build that runs prisma migrate deploy before next build, so a bad migration stops the release. Neon hosts PostgreSQL: pooled connection for the app, direct for migrations. Secrets live in environment variables, validated at startup. GitHub Actions triggers sync every 15 minutes, Vercel Cron daily. Pages get a nonce-based security policy; logs are JSON.
>
> Together: Shopify data flows through a validated, resumable sync into one clean model, and the metrics are cross-checked by reconciliation. Rate limiting and webhooks are planned, not built. What is built: one app, one database, every step tested.

Note: the spoken audio uses pronunciation spellings ("Next J S", "Graph Q L", "S Q L") so the speech engine reads them correctly. In a few places the spoken wording differs slightly from the subtitles: for example, step 8 adds "and the merchant sees new numbers", and step 3 doesn't say "via after()" aloud. The exact spoken wording is the `say` field in `narration.json`.
