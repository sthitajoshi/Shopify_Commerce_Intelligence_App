# Engineering Plan — Shopify Commerce Intelligence

Status: **approved baseline, Day 1** · Owner: project engineer · Last updated: 2026-12-04

This document is the output of the discovery phase. It is the reference for every later
implementation decision; where the implementation deviates, the deviation is recorded in
`PROJECT_STATUS.md` → _Architectural decisions_.

---

## 0. Discovery findings

### 0.1 Repository and environment

| Item       | Finding                                       | Consequence                                                                                |
| ---------- | --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Repository | Empty directory, not a git repo               | Greenfield; nothing to preserve. `git init` on Day 1.                                      |
| Node.js    | v22.14.0, npm 11.4.1 (pnpm 10.8 also present) | Use **npm** (lowest friction for reviewers).                                               |
| Docker     | 29.x available                                | Local PostgreSQL 16 via `docker compose` for dev + integration tests. Neon for production. |
| psql       | not installed                                 | Use Prisma Studio / `docker exec psql`.                                                    |
| OS         | Windows 11                                    | Scripts must be cross-platform (no bash-only npm scripts).                                 |

### 0.2 External facts verified on 2026-12-04 (these change often — re-verify before upgrading)

| Fact                                                                                                                                                                                                                                                                                                                                           | Source                                                                                                     | Impact on design                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Latest stable Admin API version is **2026-10** (supported until ≥ 2027-10-01)                                                                                                                                                                                                                                                                  | shopify.dev release notes                                                                                  | Pin `SHOPIFY_API_VERSION=2026-10` in config, never "latest".                                                                                                                                         |
| **New custom apps created on/after 2026-12-01 must use expiring offline access tokens** (`expiring=1`). Access token lives 1 h, refresh token 90 days, refresh rotates the refresh token.                                                                                                                                                      | shopify.dev changelog "Expiring offline access tokens required for new custom apps as of December 1, 2026" | Our app is new ⇒ we **must** implement token refresh, store both tokens encrypted, refresh single-flight, persist the rotated pair atomically. This is a significant scope item many tutorials miss. |
| Non-embedded custom-distribution apps use the **authorization code grant**                                                                                                                                                                                                                                                                     | shopify.dev "About app distribution", "Authenticate a standalone app"                                      | Standalone Next.js app with its own OAuth routes is the officially supported path.                                                                                                                   |
| Legacy admin-created custom apps are deprecated; apps are created in the **Dev Dashboard**                                                                                                                                                                                                                                                     | shopify.dev / community                                                                                    | Setup instructions target the Dev Dashboard.                                                                                                                                                         |
| Order is **protected customer data**; without access, order queries fail/return null. Custom distribution on a dev store generally grants Level 1 automatically; otherwise request it under Dev Dashboard → Access requests.                                                                                                                   | shopify.dev "Work with protected customer data" + forum                                                    | We request **no** customer PII fields at all (Level 0 data only); setup doc includes the access-request step as a fallback.                                                                          |
| `read_orders` returns the last 60 days only; older needs `read_all_orders`                                                                                                                                                                                                                                                                     | shopify.dev access scopes                                                                                  | 30-day requirement fits inside default scope. Don't request `read_all_orders`.                                                                                                                       |
| Shopify's reporting terms: Gross sales = price × qty before discounts; Discounts include allocated cart-level discounts; **"Returns" renamed "Sales reversals"** and includes cancellations, edits, and shipping/tax adjustments; Net sales = Gross − Discounts − Sales reversals (excl. shipping and tax); AOV = (Gross − Discounts) / Orders | help.shopify.com analytics field definitions                                                               | Our metric definitions mirror these; we document exactly where our "Returns" (refund-based) differs from Shopify's broader "Sales reversals".                                                        |
| Refund object exposes `refundLineItems`, `refundShippingLines`, `orderAdjustments` (connections). Shipping refunds are **not** order adjustments since 2024-10.                                                                                                                                                                                | shopify.dev GraphQL Refund object                                                                          | Separate tables/columns for merchandise refunds vs shipping/adjustment refunds.                                                                                                                      |
| Prisma npm `latest` tag currently points to **8.0.0-rc.40** (a release candidate)                                                                                                                                                                                                                                                              | `npm view prisma dist-tags`                                                                                | **Pin Prisma 7.10.1** (latest stable). Never ship an RC.                                                                                                                                             |
| Next.js 16.5.0, React 19.3, Zod 4.6, Vitest 5.1, Tailwind 4.3, Recharts 3.11                                                                                                                                                                                                                                                                   | npm                                                                                                        | Pin exact versions in `package.json`.                                                                                                                                                                |

---

## 1. Understanding of the assignment

A merchant connects a Shopify store → we pull products, orders, line items and refunds →
normalize them into **our** schema (Shopify-agnostic) → compute trustworthy commerce KPIs →
show them in a dashboard plus product/SKU/category analytics → keep data fresh via
incremental, idempotent, observable synchronization.

The evaluation weights **data correctness and sync reliability** above UI breadth. The demo must
show: connection, initial sync, dashboard numbers reconciling to Shopify, incremental pickup of a
new order and a refund, and duplicate prevention.

### 1.1 Requirements breakdown

**Functional**

- F1 Connect store via OAuth; show connection status.
- F2 Initial sync: products (all) + orders/line items/refunds (last 30 days, store timezone).
- F3 Incremental sync by `updated_at` with overlap window; scheduled + manual.
- F4 Sync status, history, errors visible in UI.
- F5 Canonical schema: products, orders, order items, refund items, sync log, sync state.
- F6 Dashboard: gross sales, net sales, orders, units, AOV, refund rate + daily trends.
- F7 Catalog intelligence: product / SKU / category grain; search, sort, date filter, pagination.

**Non-functional**

- N1 Correctness: decimal money, documented metric definitions, reconciliation report.
- N2 Reliability: idempotent writes, DB lock, bounded retries, resumable sync, cursor only advances on success.
- N3 Security: OAuth HMAC/state, encrypted tokens, signed session cookie, store isolation, secret cron.
- N4 Operability: structured logs, sync log table, health of last sync visible.
- N5 Maintainability: layered modules, strict TS, tests, docs.

**Acceptance criteria** — see §11 and `PROJECT_STATUS.md` Definition-of-Done checklist.

### 1.2 Module dependency graph (critical path in bold)

```mermaid
graph LR
  A[**Project foundation**] --> B[**Prisma schema**]
  A --> C[**Crypto + session**]
  B --> D[**OAuth + token refresh**]
  C --> D
  D --> E[**Shopify GraphQL client**]
  E --> F[**Mappers**]
  B --> F
  F --> G[**Sync engine: initial**]
  G --> H[**Incremental + lock + retry**]
  B --> I[Metrics SQL]
  H --> J[Manual/scheduled triggers]
  I --> K[Dashboard + Catalog APIs]
  K --> L[Frontend]
  J --> L
  I --> M[**Reconciliation**]
  G --> N[Seed script for dev store]
```

---

## 2. Final architecture

**Modular monolith** in a single Next.js deployment. One codebase, one database, strict internal
layering. Rejected: microservices / queues (Kafka, SQS, Kubernetes) — no requirement justifies the
operational cost for one merchant and hundreds of orders; they would make the project harder to
explain, not better.

```mermaid
flowchart TB
  subgraph Browser
    UI[React UI: Connect · Overview · Products · Sync · Settings]
  end
  subgraph Next["Next.js app (Vercel)"]
    direction TB
    RH[Route handlers /api/*<br/>Zod validation · session auth · error envelope]
    subgraph Domain["Domain services (src/services)"]
      SS[StoreService]
      SYS[SyncService / Orchestrator]
      AS[AnalyticsService]
      RS[ReconciliationService]
    end
    subgraph Integration["Integration layer (src/lib/shopify) — only place that knows Shopify"]
      OA[OAuth + token refresh]
      GQL[GraphQL client<br/>throttle-aware, retry]
      Q[Typed queries + Zod response schemas]
    end
    TR[Transform layer (src/lib/transform)<br/>Shopify DTO → domain model]
    MET[Metrics SQL (src/lib/metrics)]
    DBL[Prisma client (src/lib/db)]
  end
  PG[(PostgreSQL — Neon)]
  SH[(Shopify Admin GraphQL API 2026-10)]
  CRON[Scheduler: GitHub Actions / Vercel Cron]

  UI -->|fetch JSON| RH
  RH --> SS & SYS & AS
  SYS --> GQL --> SH
  OA --> SH
  SYS --> TR --> DBL
  AS --> MET --> DBL
  RS --> MET
  DBL --> PG
  CRON -->|POST /api/cron/sync + Bearer secret| RH
```

**Layering rules** (enforced by review, cheap to keep):

1. Route handlers: parse/validate input, authenticate, call one service, shape the response. No SQL, no Shopify calls.
2. Services: orchestrate use-cases, own transactions.
3. `lib/shopify`: HTTP, auth, pagination, throttle. Returns **Shopify DTOs** (`types.ts`) validated with Zod.
4. `lib/transform`: pure functions DTO → domain records. No I/O. 100 % unit-testable.
5. `lib/metrics`: SQL over canonical tables only. Never imports from `lib/shopify`.
6. React components: presentation only; data comes from internal APIs.

The **"swap Shopify for WooCommerce" test**: adding a channel = new `lib/<channel>` + new mappers.
Metrics, APIs and UI are unchanged because everything below the transform layer is channel-agnostic
(`channel` column on products/orders).

---

## 3. Technology choices

| Concern          | Choice                                                                                    | Why                                                                                                                                                                                                                                                                                    | Rejected alternative                                                                                                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App framework    | Next.js 16 App Router, React 19, TS strict                                                | One deployable for UI + API; mandated                                                                                                                                                                                                                                                  | Separate Express API — two deploys, no benefit                                                                                                                                                             |
| DB               | PostgreSQL 16 (Docker locally, Neon prod)                                                 | Relational integrity, `ON CONFLICT`, `AT TIME ZONE`, NUMERIC                                                                                                                                                                                                                           | SQLite (no prod host), Mongo (weak for aggregation + uniqueness across relations)                                                                                                                          |
| ORM              | **Prisma 7.10.1** + `@prisma/adapter-pg`                                                  | Schema-as-code, migrations; raw SQL (`$queryRaw`) for analytics                                                                                                                                                                                                                        | Prisma 8 RC (unstable); Drizzle (fine, but mandated Prisma)                                                                                                                                                |
| Shopify HTTP     | **Thin in-house client over `fetch`** (≈150 LOC)                                          | We need precise control of: expiring-token refresh, cost-based throttling via `extensions.cost.throttleStatus`, typed DTO validation, and custom retry. Standalone (non-embedded) apps get little from `@shopify/shopify-api`, whose session-storage model duplicates our Store table. | `@shopify/shopify-api` — documented deviation from "use Shopify libraries where appropriate": we judge it not appropriate for a standalone app with our own persistence. Re-evaluate if we embed in Admin. |
| Validation       | Zod 4                                                                                     | API inputs + Shopify response shapes + mapped records                                                                                                                                                                                                                                  | io-ts / manual checks                                                                                                                                                                                      |
| Money            | Postgres `NUMERIC(18,4)`; aggregation in SQL; `Prisma.Decimal` in TS                      | No float error; 4 dp covers 3-dp currencies                                                                                                                                                                                                                                            | JS number — forbidden                                                                                                                                                                                      |
| Dates/TZ         | Store IANA tz; bucketing in SQL `AT TIME ZONE`; `@date-fns/tz` in TS for range boundaries | Single source of truth for day boundaries                                                                                                                                                                                                                                              | UTC bucketing — mis-reconciles                                                                                                                                                                             |
| Session          | HttpOnly, Secure, SameSite=Lax cookie with a **JWT (HS256, `jose`)** containing `storeId` | Stateless, edge-compatible, small                                                                                                                                                                                                                                                      | NextAuth — overkill with no user accounts                                                                                                                                                                  |
| Token encryption | AES-256-GCM (Node `crypto`), key from env, per-record random IV, key version prefix       | Authenticated encryption, rotation-ready                                                                                                                                                                                                                                               | pgcrypto (key would sit in SQL), plaintext                                                                                                                                                                 |
| Logging          | `pino` JSON logs with redaction of `token`, `authorization`, `code`, `hmac`               | Structured, Vercel-friendly                                                                                                                                                                                                                                                            | `console.log`                                                                                                                                                                                              |
| UI               | Tailwind 4, shadcn/ui, Recharts 3, TanStack Table, Lucide                                 | Mandated; professional baseline fast                                                                                                                                                                                                                                                   | —                                                                                                                                                                                                          |
| Tests            | Vitest (unit + integration), real Postgres via Docker                                     | Fast, TS-native; integration tests hit a real DB for constraint/UPSERT behaviour                                                                                                                                                                                                       | Mocked Prisma — would not prove duplicate prevention                                                                                                                                                       |
| Hosting          | Vercel (app) + Neon (DB)                                                                  | Free, URL out of the box                                                                                                                                                                                                                                                               | Render/Railway — viable fallback if function limits bite                                                                                                                                                   |

---

## 4. Database schema

```mermaid
erDiagram
  Store ||--o{ Product : has
  Store ||--o{ Order : has
  Store ||--o{ OrderItem : has
  Store ||--o{ Refund : has
  Store ||--o{ RefundItem : has
  Store ||--o{ SyncLog : has
  Store ||--o{ SyncState : has
  Order ||--o{ OrderItem : contains
  Order ||--o{ Refund : has
  Refund ||--o{ RefundItem : contains
  OrderItem ||--o{ RefundItem : "refunded by"
  Product |o--o{ OrderItem : "variant sold (nullable: deleted variants)"

  Store {
    uuid id PK
    text shopDomain UK
    text shopName
    bytes encryptedAccessToken
    timestamptz accessTokenExpiresAt
    bytes encryptedRefreshToken
    timestamptz refreshTokenExpiresAt
    text scopes
    char3 currency
    text timezone
    enum status
  }
  Product {
    uuid id PK
    uuid storeId FK
    text channel
    text externalProductId
    text externalVariantId
    text sku "nullable, normalized"
    text productName
    text variantTitle
    text category
    text vendor
    numeric price
    text productStatus
    timestamptz sourceUpdatedAt
  }
  Order {
    uuid id PK
    uuid storeId FK
    text externalOrderId
    text orderNumber
    timestamptz orderDate "processedAt"
    char3 currency
    text financialStatus
    timestamptz cancelledAt
    bool isTest
    numeric subtotal
    numeric totalDiscount
    numeric totalTax
    numeric shipping
    timestamptz sourceUpdatedAt
  }
  OrderItem {
    uuid id PK
    uuid storeId FK
    uuid orderId FK
    uuid productId FK "nullable"
    text externalLineItemId
    text externalVariantId
    text externalProductId
    text sku
    text productName
    int quantity
    int currentQuantity
    numeric unitPrice
    numeric grossSales
    numeric discount
    numeric tax
  }
  Refund {
    uuid id PK
    uuid storeId FK
    uuid orderId FK
    text externalRefundId
    timestamptz refundDate
    numeric totalRefunded
    numeric shippingRefunded
    numeric adjustmentsAmount
  }
  RefundItem {
    uuid id PK
    uuid storeId FK
    uuid refundId FK
    uuid orderId FK
    uuid orderItemId FK
    text externalRefundLineId
    timestamptz refundDate
    text sku
    int refundQuantity
    numeric refundAmount "merchandise, excl. tax"
    numeric refundTax
    text restockType
  }
  SyncLog {
    uuid id PK
    uuid storeId FK
    enum entity
    enum syncType
    enum status
    int recordsProcessed
    int recordsInserted
    int recordsUpdated
    jsonb errorDetails
  }
  SyncState {
    uuid id PK
    uuid storeId FK
    enum entity
    timestamptz lastSuccessfulCursor
    text pageCursor "resume point"
    timestamptz lockUntil
    text lockOwner
  }
```

**Why a `Refund` header in addition to `RefundItem`:** the brief warns not to assume refunds have
line items. A shipping-only or adjustment-only refund has _zero_ refund lines; without a header row it
would be invisible and reconciliation of "total refunded" would silently break. Header carries
shipping and adjustment amounts; lines carry merchandise.

**Uniqueness (idempotency keys):** `Store(shopDomain)`, `Product(storeId, externalVariantId)`,
`Order(storeId, externalOrderId)`, `OrderItem(storeId, externalLineItemId)`,
`Refund(storeId, externalRefundId)`, `RefundItem(storeId, externalRefundLineId)`,
`SyncState(storeId, entity)`.

**Indexes for read paths:** `Order(storeId, orderDate)`, `OrderItem(storeId, orderId)`,
`OrderItem(storeId, sku)`, `OrderItem(storeId, productId)`, `RefundItem(storeId, refundDate)`,
`Refund(storeId, refundDate)`, `SyncLog(storeId, startedAt desc)`.

**IDs:** internal UUID PKs; Shopify numeric ID extracted from the GID stored as `external*Id`
(text — numeric IDs can exceed JS safe integers; text keeps us channel-agnostic). Full GID is
reconstructible from type + id, so we don't store it twice.

**Missing SKU:** stored as `NULL` (normalized: trimmed, empty → NULL). SKU-level analytics group
NULL SKUs under "(no SKU) · {variant id}" so they're not merged into one fake SKU.

**Deleted variants/products:** line items keep `externalVariantId`/`productName` snapshot; `productId`
FK is nullable. Sales of deleted products still count.

---

## 5. API design

All responses use one envelope:
`{ "data": ... }` on success, `{ "error": { "code": "SYNC_IN_PROGRESS", "message": "...", "requestId": "..." } }` on failure.
Every `/api/*` handler (except OAuth start/callback and cron) requires the session cookie; `storeId`
comes **only** from the verified session, never from query params ⇒ store isolation by construction.

| Method · Path                                                                    | Input (Zod)                                                  | Output                                        | Notes                                                                                                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/auth/shopify?shop=`                                                    | `shop` matches `^[a-z0-9][a-z0-9-]*\.myshopify\.com$`        | 302 to Shopify                                | sets signed `oauth_state` cookie (nonce, 10 min)                                                                                     |
| `GET /api/auth/shopify/callback`                                                 | `code, hmac, shop, state, timestamp, host?`                  | 302 → `/dashboard`                            | verify HMAC, state, timestamp ≤ 10 min, shop; exchange code (`expiring=1`); encrypt; upsert Store; set session; enqueue initial sync |
| `POST /api/auth/logout`                                                          | —                                                            | 204                                           | clears session                                                                                                                       |
| `GET /api/store`                                                                 | —                                                            | store profile + connection status + last sync | no tokens ever                                                                                                                       |
| `GET /api/dashboard?from&to`                                                     | ISO dates (store-local), max 366 days                        | KPIs + previous-period comparison             |                                                                                                                                      |
| `GET /api/dashboard/trends?from&to`                                              | same                                                         | daily series                                  | refunds on refund date                                                                                                               |
| `GET /api/catalog?grain=product\|sku\|category&from&to&q&sort&dir&page&pageSize` | enum-validated sort column (no SQL injection via ORDER BY)   | rows + total                                  |                                                                                                                                      |
| `POST /api/sync`                                                                 | `{ type?: "incremental" \| "full" }`                         | `202 { syncRunId }` or `409 SYNC_IN_PROGRESS` | runs via `after()`                                                                                                                   |
| `GET /api/sync/status`                                                           | —                                                            | current run per entity + progress             | polled by UI every 2 s while running                                                                                                 |
| `GET /api/sync/history?page`                                                     | —                                                            | SyncLog rows                                  |                                                                                                                                      |
| `POST /api/cron/sync`                                                            | `Authorization: Bearer $CRON_SECRET` (constant-time compare) | per-store results                             | iterates active stores                                                                                                               |
| `GET /api/reconciliation?from&to`                                                | —                                                            | our metrics + raw-source recomputation        | supports RECONCILIATION.md                                                                                                           |
| `POST /api/webhooks/shopify` _(stretch)_                                         | HMAC header                                                  | 200                                           | triggers incremental sync                                                                                                            |

---

## 6. Shopify integration strategy

**App:** created in Shopify Dev Dashboard, custom distribution to our dev store, non-embedded.
Scopes: `read_products,read_orders` only. Redirect URL `${APP_URL}/api/auth/shopify/callback`.

### 6.1 OAuth (authorization code grant + expiring offline token)

```mermaid
sequenceDiagram
  autonumber
  actor M as Merchant
  participant App as Next.js
  participant S as Shopify
  participant DB as Postgres
  M->>App: enter shop domain, click Connect
  App->>App: validate domain, nonce = random(32B)
  App-->>M: Set-Cookie oauth_state(nonce, signed, HttpOnly, 10m)<br/>302 /admin/oauth/authorize?client_id&scope&redirect_uri&state=nonce
  M->>S: approve scopes
  S-->>M: 302 callback?code&hmac&shop&state&timestamp
  M->>App: GET callback
  App->>App: verify HMAC (SHA256, sorted params, timingSafeEqual)<br/>verify state == cookie nonce, timestamp fresh, shop valid
  App->>S: POST /admin/oauth/access_token {client_id, client_secret, code, expiring:1}
  S-->>App: access_token (1h), refresh_token (90d), scope
  App->>App: verify granted scopes ⊇ required
  App->>S: query shop { name currencyCode ianaTimezone }
  App->>DB: upsert Store (tokens AES-256-GCM encrypted)
  App-->>M: clear oauth_state, Set-Cookie session(JWT storeId, 7d)<br/>302 /dashboard (initial sync auto-starts)
```

Replay/CSRF protection: single-use nonce bound to the browser cookie (state mismatch ⇒ reject),
timestamp freshness window, HMAC proves the redirect came from Shopify, code is single-use at Shopify.

**Token refresh:** `getValidAccessToken(storeId)` returns the cached token if it expires in > 5 min;
otherwise refreshes inside a Postgres advisory lock keyed on the store (single-flight across
concurrent serverless invocations), persists the rotated pair in one transaction, and returns it.
Refresh-token expiry or `invalid_grant` ⇒ Store.status = `REAUTH_REQUIRED`, UI prompts reconnect.

### 6.2 GraphQL client

- `POST https://{shop}/admin/api/2026-10/graphql.json`, header `X-Shopify-Access-Token`.
- Retry policy: network errors, 5xx, 429, and GraphQL `THROTTLED` ⇒ exponential backoff with full jitter, base 500 ms, cap 15 s, max 5 attempts. 401 ⇒ one forced token refresh then retry once. 403/`ACCESS_DENIED` ⇒ non-retryable `ShopifyPermissionError` (surfaced with a fix hint: protected-data access). Other GraphQL `errors` ⇒ non-retryable.
- Throttle awareness: read `extensions.cost.throttleStatus`; if `currentlyAvailable` < next query's `requestedQueryCost`, sleep `(deficit / restoreRate)` before the next call.
- Every response validated by a Zod schema ⇒ API drift surfaces as a clear `ShopifyContractError`, not `undefined` deep in a mapper.

### 6.3 Queries (fields chosen for metrics, **no customer PII requested**)

- **Shop:** `name, myshopifyDomain, currencyCode, ianaTimezone`.
- **Products:** `products(first:50, after, query:"updated_at:>='…'", sortKey:UPDATED_AT)` → `id, title, productType, category{name}, vendor, status, updatedAt, variants(first:100){ id, sku, title, price }` (nested pagination when `variants.pageInfo.hasNextPage`).
- **Orders:** `orders(first:50, after, query:"updated_at:>='…' ", sortKey:UPDATED_AT)` → `id, name, processedAt, createdAt, updatedAt, cancelledAt, test, displayFinancialStatus, currencyCode, subtotalPriceSet, totalDiscountsSet, totalTaxSet, totalShippingPriceSet, lineItems(first:100){ id, sku, name, quantity, currentQuantity, variant{id}, product{id}, originalUnitPriceSet, discountAllocations{allocatedAmountSet}, taxLines{priceSet} }, refunds{ id, createdAt, totalRefundedSet, refundLineItems(first:100){ id, quantity, restockType, subtotalSet, totalTaxSet, lineItem{id} }, refundShippingLines(first:10){ subtotalAmountSet }, orderAdjustments(first:10){ amountSet, reason } }`.
- Initial window: orders with `created_at >= now − 30d (store tz start of day)`. Incremental: `updated_at >= cursor − 5 min`. A refund on an old order bumps its `updated_at` ⇒ picked up incrementally; we accept it even if the order is older than 30 days (the order header is then also stored so the FK holds).
- All amounts read from `shopMoney` (shop currency) — never presentment money.

---

## 7. Synchronization design

### 7.1 Model

- A **sync run** = one `SyncLog` row per entity (`PRODUCTS`, `ORDERS`) per trigger. Orders entity covers orders + line items + refunds because they arrive in one payload and must commit together.
- `SyncState(storeId, entity)` holds: `lastSuccessfulCursor` (max `updatedAt` fully committed), `pageCursor` + `windowStart/End` (resume point of an in-flight run), `lockUntil/lockOwner`.

### 7.2 Lock (atomic, expiring, recoverable)

```sql
UPDATE "SyncState"
   SET "lockOwner" = $runId, "lockUntil" = now() + interval '5 minutes'
 WHERE "storeId" = $store AND entity = $entity
   AND ("lockUntil" IS NULL OR "lockUntil" < now())
RETURNING *;
```

0 rows ⇒ another run holds it ⇒ `409 SYNC_IN_PROGRESS`. Long runs **heartbeat** (extend `lockUntil`) after each page. Crash ⇒ lock expires ⇒ next run recovers and **resumes from `pageCursor`**. Release in `finally` only if `lockOwner = $runId`.

### 7.3 Per-page processing (idempotent, transactional)

```mermaid
flowchart TD
  S([trigger: connect / Sync Now / cron]) --> L{acquire lock}
  L -- busy --> X[409 / skip]
  L -- ok --> W[determine window<br/>initial: now-30d → now<br/>incremental: cursor-5min → now<br/>resume: saved pageCursor]
  W --> P[fetch page via GraphQL<br/>retry + throttle]
  P -->|fatal error| F[SyncLog FAILED + errorDetails<br/>cursor NOT advanced<br/>keep pageCursor for resume]
  P --> V[Zod-validate DTOs]
  V --> T[map → domain records]
  T --> TX[[single DB transaction:<br/>upsert orders → items → refunds → refund items<br/>save pageCursor + counters]]
  TX --> H[heartbeat lock]
  H --> M{hasNextPage and<br/>time budget left?}
  M -- next page --> P
  M -- budget exhausted --> R[status PARTIAL, release lock<br/>auto-continue on next poll/cron]
  M -- done --> D[set lastSuccessfulCursor = windowEnd<br/>clear pageCursor, SyncLog SUCCESS, release lock]
```

- **Cursor only advances when the entire window commits.** Overlap window (5 min) + UPSERT makes re-reading harmless.
- **Inserted vs updated counts:** `INSERT … ON CONFLICT … DO UPDATE … RETURNING (xmax = 0) AS inserted` — Postgres-accurate counts for the UI and the duplicate-prevention demo.
- **Skip no-op updates:** `ON CONFLICT DO UPDATE … WHERE excluded."sourceUpdatedAt" > t."sourceUpdatedAt"` so replays don't churn rows; reported as "unchanged".
- **Line items removed in an order edit:** within the order's transaction, delete `OrderItem`s for that order whose external IDs are no longer present (only possible if Shopify drops them; normally edits set `currentQuantity` to 0, which we store).
- **Time budget (serverless fit):** each invocation processes pages for ≤ 45 s, then checkpoints. Vercel functions run up to 300 s, so we stay well inside; the design also survives 10-s limits. No separate worker is needed for a dev store (hundreds of orders). Documented scale path: Shopify Bulk Operations + a queue worker for large merchants.

### 7.4 Triggers

- **On connect:** OAuth callback schedules initial sync via `after()`.
- **Manual:** `POST /api/sync` → 202 + run id; work continues in `after()`; UI polls `/api/sync/status`.
- **Scheduled:** `POST /api/cron/sync` protected by `CRON_SECRET`. Vercel Hobby cron is limited to daily, so a **GitHub Actions schedule (every 15 min)** calls it; Vercel Cron daily is a backstop. Stretch: `orders/updated` + `refunds/create` webhooks for near-real-time.

### 7.5 Failure matrix

| Failure                            | Behaviour                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| Network blip / 5xx / throttle      | bounded retry with jitter; page re-attempted                                    |
| Token expired                      | refresh once, retry                                                             |
| Refresh token invalid              | store → `REAUTH_REQUIRED`; sync FAILED with actionable message                  |
| Permission / protected-data denied | non-retryable; FAILED with fix hint                                             |
| Shopify schema drift               | Zod `ShopifyContractError`, FAILED, raw path logged (no PII)                    |
| DB error mid-page                  | transaction rolls back that page; FAILED; resume later from last committed page |
| Process killed                     | lock expires; next run resumes from `pageCursor`                                |
| Concurrent manual + cron           | second one gets 409 / skips                                                     |

---

## 8. Metrics calculation strategy

Definitions (full version goes to `docs/METRICS.md`):

| Metric                                       | Formula                                                                                                                         | Date attribution               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Gross sales                                  | Σ `originalUnitPrice × quantity` over order items                                                                               | order `processedAt` (store tz) |
| Discounts                                    | Σ line `discountAllocations` (includes allocated cart-level discounts; never also add order `totalDiscounts` ⇒ no double count) | order date                     |
| Returns                                      | Σ `RefundItem.refundAmount` (merchandise subtotal, excl. tax)                                                                   | **refund date**                |
| Net sales                                    | Gross − Discounts − Returns                                                                                                     | mixed (as Shopify)             |
| Orders                                       | count of orders with `isTest = false` (cancelled included, like Shopify)                                                        | order date                     |
| Units sold                                   | Σ `quantity`; also _net units_ = units − Σ refundQuantity                                                                       | order date / refund date       |
| AOV                                          | (Gross − Discounts) / Orders; null when Orders = 0                                                                              | order date                     |
| Refund rate (value)                          | Returns / Gross × 100                                                                                                           | —                              |
| Orders with refunds %                        | distinct refunded orders / orders × 100 (secondary, labelled separately)                                                        | —                              |
| Shipping refunded, tax refunded, adjustments | reported separately, **excluded** from Returns                                                                                  | refund date                    |

Implementation: a single SQL CTE that produces **sales events** (`order line` at order date,
`refund line` at refund date), bucketed by `(ts AT TIME ZONE store.timezone)::date`, filtered on the
store-local date range, aggregated per day / product / sku / category. Pure TS helpers
(`calculations.ts`) compute derived ratios with `Decimal` and are unit-tested.

Known, documented differences vs Shopify "Sales reversals": unpaid cancellations without a refund
record, order edits that reduce quantity without a refund, and restocking fees. Reconciliation
quantifies them.

Currency: one store = one shop currency; all amounts use `shopMoney`. Multiple stores are never
aggregated together (every query is scoped to one store).

---

## 9. Security approach

- OAuth: domain regex, nonce/state cookie, HMAC (timing-safe), timestamp window, scope check.
- Secrets only in env; `src/lib/env.ts` Zod-validates server env at boot; `server-only` import guard on every server module so secrets can't be bundled to the client.
- Tokens: AES-256-GCM, 12-byte random IV, auth tag, versioned key (`v1:`) for rotation.
- Session: JWT HS256 in HttpOnly/Secure/SameSite=Lax cookie, 7-day expiry, `storeId` claim; every query filtered by session `storeId`.
- Cron: Bearer secret, constant-time comparison.
- Logs: pino redaction paths; no tokens, codes, HMACs or PII.
- Errors: generic messages + `requestId` to client; details only in logs/SyncLog.
- Basic rate limiting on `POST /api/sync` (lock already bounds it) and OAuth start (per-IP token bucket in memory — documented as best-effort on serverless).
- Security headers via `next.config` (CSP-lite, `X-Frame-Options: DENY`, `Referrer-Policy`).

---

## 10. Testing strategy

| Layer          | Tooling                                                                                      | What                                                                                                                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit           | Vitest                                                                                       | GID parsing, SKU normalization, money helpers, mappers (products w/ variants, missing SKU, discounts, multi-line refunds, shipping-only refund), metric calculations, tz day boundaries, HMAC verify, encryption round-trip/tamper, state validation |
| Integration    | Vitest + Docker Postgres (`DATABASE_URL_TEST`)                                               | migrations apply, UPSERT idempotency (run twice ⇒ same counts, `inserted=0`), unique constraints, store isolation, lock contention, cursor not advanced on failure, resume from pageCursor, metrics SQL on a known fixture                           |
| Sync scenarios | Vitest with a **fake Shopify transport** (recorded fixtures, clearly under `tests/fixtures`) | first sync, repeat sync, new order, updated order, new refund on old order, product update, 5xx then success, THROTTLED, interruption mid-run, concurrent runs                                                                                       |
| Acceptance     | Manual script against the real dev store (documented checklist + screenshots)                | connect, initial sync, reconcile, new order + refund incremental, dup prevention                                                                                                                                                                     |

Mock data lives only in `tests/fixtures/` and is never loadable by the app runtime.

---

## 11. Five-day roadmap

| Day   | Milestone                                                                                         | Exit criteria                                                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | Foundation, schema, crypto/session, OAuth + token refresh, Shopify app configured, store connects | Real dev store connects; Store row has encrypted tokens; `/api/store` returns shop name/currency/tz; unit tests for HMAC/crypto green |
| **2** | GraphQL client, queries, mappers, initial sync, seed script populating the dev store              | Products/orders/items/refunds for 30 days in Postgres; SyncLog rows; mapper tests green                                               |
| **3** | Incremental sync, lock, retry, resume, manual + cron triggers, metrics SQL, reconciliation v1     | Repeat sync inserts 0 rows; new order/refund picked up; metrics match fixture expectations                                            |
| **4** | Frontend (connect, overview, products, sync, settings), deploy Vercel + Neon                      | Deployed URL works end-to-end with real data                                                                                          |
| **5** | Test hardening, security review, docs, reconciliation table vs Shopify reports, demo rehearsal    | DoD checklist verified                                                                                                                |

Buffer strategy: Webhooks and previous-period comparison are the first things cut if Day 3 slips.

---

## 12. Risk register

| #   | Risk                                                | Likelihood      | Impact   | Mitigation                                                                                                                                                  |
| --- | --------------------------------------------------- | --------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Protected customer data blocks order queries        | Med             | **High** | Request no PII fields; set custom distribution early (Day 1); fallback: Dev Dashboard access request; detect `ACCESS_DENIED` and show fix hint              |
| R2  | Expiring-token refresh bugs (rotation race)         | Med             | High     | Advisory-lock single-flight; atomic persist; integration test of refresh path                                                                               |
| R3  | Empty dev store ⇒ nothing to analyse                | High            | High     | Seed script (separate _seed-only_ credentials with write scopes, never used by the app) creating backdated orders, discounts, partial/full/shipping refunds |
| R4  | Metric mismatch vs Shopify Analytics                | High            | High     | Event-date attribution, shopMoney, store tz; reconciliation report explaining each delta                                                                    |
| R5  | Discount double counting                            | Med             | High     | Use only line `discountAllocations`; unit test: cart discount + line discount                                                                               |
| R6  | Refunds without line items missed                   | Med             | Med      | Refund header table; shipping/adjustment columns; fixture test                                                                                              |
| R7  | Timezone day-boundary errors                        | Med             | Med      | SQL `AT TIME ZONE`; tests around midnight and DST                                                                                                           |
| R8  | Serverless time limits on sync                      | Low (dev store) | Med      | Time-budgeted, resumable sync; `after()`; documented worker path                                                                                            |
| R9  | Vercel Hobby cron only daily                        | High            | Low      | GitHub Actions 15-min schedule + manual sync                                                                                                                |
| R10 | Nested pagination (>100 line items / variants)      | Low             | Med      | Detect `hasNextPage` on nested connections and fetch remainder per node                                                                                     |
| R11 | GraphQL query cost exceeding bucket                 | Low             | Med      | page size 50; cost-aware sleep                                                                                                                              |
| R12 | Prisma 7 driver-adapter/config changes vs tutorials | Med             | Low      | Pinned versions; follow Prisma 7 docs; verify with migration on Day 1                                                                                       |
| R13 | Concurrent sync corruption                          | Low             | High     | DB lock + per-page transactions + idempotent upserts                                                                                                        |

---

## 13. Assumptions (defaults chosen — flag if you disagree)

1. **No user accounts**: whoever completes Shopify OAuth for a store owns that session. (A merchant-staff login system is out of scope; documented as future work.)
2. **Orders count includes cancelled orders, excludes test orders** (mirrors Shopify). Toggle-able in SQL; documented.
3. **Order date = `processedAt`** (Shopify reports use it; equals `createdAt` for normal online orders, differs for imported/backdated orders — which our seed uses).
4. **Category = Shopify standard product category name, falling back to `productType`, then "Uncategorized".** Brand = `vendor`.
5. **"Last 30 days" = 30 full store-local days including today.**
6. **Returns are merchandise-only** (refund line subtotal excl. tax); shipping/tax refunds shown separately.
7. **Single shop currency per store**; presentment (multi-currency checkout) amounts ignored in favour of shop money.
8. **Products sync = entire catalog** (not just 30 days) — catalog view should show zero-sale products too.
9. Product deletions are not detected by incremental `updated_at` queries; we keep historical rows (sales remain attributable). Stretch: `products/delete` webhook.

## 14. What only you can do (blocking actions)

See `PROJECT_STATUS.md → Blockers`. Summary: create Shopify Partner account + dev store, create the app in
the Dev Dashboard and paste credentials into `.env.local`, create a Neon database (Day 4 at the
latest), create a GitHub repo, link Vercel.
