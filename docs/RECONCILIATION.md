# Reconciliation

Reconciliation answers one question: can the dashboard numbers be trusted?
It recomputes them through **independent paths** and compares them **exactly** (decimal equality, no tolerance).

- Code: `src/lib/reconciliation/reconcile.ts`
- API: `GET /api/reconciliation?from&to&source=0|1`
- Tests: `tests/integration/metrics.test.ts` (PASS, FAIL on a missing order, WARN when Shopify is unreachable)

## Automated checks

| Id                      | What is compared                                                                                                                        | Why it is independent                                                                                                   | Result                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `kpi-vs-raw-rows`       | Dashboard KPIs (SQL) vs a TypeScript recomputation from raw rows                                                                        | Different day-boundary code (date-fns-tz vs Postgres `AT TIME ZONE`) and different arithmetic (decimal.js vs SQL `SUM`) | PASS / FAIL                                                                                                    |
| `kpi-vs-daily-trend`    | KPIs vs Σ daily trend rows                                                                                                              | Different grouping query                                                                                                | PASS / FAIL                                                                                                    |
| `kpi-vs-catalog`        | KPIs vs Σ category rows (orders excluded, because they are not additive across categories)                                              | Catalog events query, including unlinked lines                                                                          | PASS / FAIL                                                                                                    |
| `source-order-count`    | Orders we store for the period (including test orders) vs Shopify `ordersCount(query: "processed_at:>=… processed_at:<…", limit: null)` | Shopify's own count over the same UTC instants. Proves sync completeness                                                | PASS / FAIL. WARN if Shopify is unreachable. SKIPPED beyond the 60-day `read_orders` window or with `source=0` |
| `order-discount-header` | Order header `totalDiscount` vs Σ line allocations                                                                                      | Explains differences with Shopify's order-level discount (shipping discounts)                                           | PASS / WARN, with sample order numbers                                                                         |
| `refund-composition`    | `totalRefunded` vs merchandise + tax + shipping + adjustments                                                                           | Flags refunds where money moved differs from the components (restocking fees, item-only returns)                        | INFO                                                                                                           |
| `unlinked-order-items`  | Order lines without a catalog variant                                                                                                   | Custom or deleted items. They are still counted, under "Uncategorized"                                                  | PASS / INFO                                                                                                    |

Overall status is `FAIL` if any check fails, otherwise `WARN` if any check warns, otherwise `PASS`.

## Manual check against Shopify Admin (run for the demo)

Run this once the dev store is seeded and synced:

1. Shopify Admin → **Analytics → Reports → Sales over time**. Set the same date range as the app, choose day granularity, and turn off comparison.
2. Compare the columns in the table below. Record the values in this file.
3. Shopify includes **shipping and taxes** in its "Total sales" column. Compare **Gross sales, Discounts, Returns, Net sales and Orders**, not Total sales.
4. Shopify's "Discounts" and "Returns" columns are negative numbers. Compare their absolute values.
5. Any difference must be explained by one of the documented differences in `docs/METRICS.md` ("Known differences"). An unexplained difference is a bug.

## Live results: dev store `sci-demo`, run on 2026-12-09

**Setup.** `sci-demo.myshopify.com` is a Shopify development store (INR, Asia/Kolkata). `scripts/seed-dev-store.ts`
created its data through the real Admin API: 6 products (9 variants) and 40 orders dated Nov 13 to Dec 8, 2026. The orders
include 14 discounted orders, 8 partial refunds and 1 test order. The live app (`https://shopify-commerce-intelligence-app.vercel.app`)
was connected through OAuth and ran its initial sync.

**Range.** Last 30 days, store-local: Nov 10, 2026 to Dec 9, 2026 (Asia/Kolkata).

**Method.** The "Shopify source" column is computed by a separate read-only script that calls the Shopify Admin GraphQL API
directly. It shares no code with the app, and uses integer paise to avoid float errors. It applies the definitions in
`docs/METRICS.md`: order date = `processedAt`, test orders excluded, returns = refund line `subtotalSet` on the refund date.

| Metric              | App dashboard | Shopify source (Admin API) | Difference | Explanation                                   |
| ------------------- | ------------- | -------------------------- | ---------- | --------------------------------------------- |
| Gross sales         | ₹4,824.00     | ₹4,824.00                  | 0          |                                               |
| Discounts           | ₹163.00       | ₹163.00                    | 0          | Line allocations, including order-level codes |
| Returns             | ₹281.40       | ₹281.40                    | 0          | Merchandise only                              |
| Net sales           | ₹4,379.60     | ₹4,379.60                  | 0          | Gross − Discounts − Returns                   |
| Orders              | 39            | 39                         | 0          | 40 in the store; 1 test order excluded        |
| Units sold          | 148           | 148                        | 0          |                                               |
| Average order value | ₹119.51       | ₹119.51                    | 0          | (Gross − Discounts) / Orders                  |
| Refund rate         | 5.83%         | 5.83%                      | 0          | Returns / Gross                               |
| Orders with refunds | 8             | 8                          | 0          |                                               |
| Money refunded      | ₹0.00         | ₹0.00                      | 0          | See note 1                                    |

**Result: all 10 values match exactly.**

**Stored data (Neon, production database) after the initial sync:**

| Table            | Rows | Check                                                                                     |
| ---------------- | ---- | ----------------------------------------------------------------------------------------- |
| Order            | 40   | 40 distinct `externalOrderId` values, matching the 40 orders in Shopify, so no duplicates |
| OrderItem        | 74   | Unique on (store, line item id)                                                           |
| Refund           | 8    | Matches the 8 refunds in Shopify                                                          |
| RefundItem       | 8    | Unique on (store, refund line id)                                                         |
| Product variants | 9    | 6 products × their variants                                                               |

Sync log: `PRODUCTS INITIAL SUCCESS` (6 products, 9 variants inserted) and `ORDERS INITIAL SUCCESS` (40 processed, 40 inserted).

**Notes**

1. The seed script records its refunds as returns **without moving money** (no refund transaction). So Returns is ₹281.40
   while money refunded is ₹0.00. This is known difference 3 in `docs/METRICS.md`, and the dashboard's Refund breakdown shows
   both values separately.
2. **Duplicate prevention.** Clicking **Sync now** again should leave all row counts unchanged and record the records as
   `unchanged` in the sync log. This is part of the live demo (`docs/DEMO.md`).
3. **Shopify Analytics report.** For an extra cross-check, compare with Shopify Admin → Analytics → Reports → Sales over time for the
   same dates. Compare Gross sales, Discounts, Returns, Net sales and Orders; Shopify's "Total sales" includes shipping and tax.
