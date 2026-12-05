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

| Metric      | App                 | Shopify report | Difference | Explanation |
| ----------- | ------------------- | -------------- | ---------- | ----------- |
| Gross sales | _pending live data_ |                |            |             |
| Discounts   |                     |                |            |             |
| Returns     |                     |                |            |             |
| Net sales   |                     |                |            |             |
| Orders      |                     |                |            |             |

> Status: the automated checks are implemented and tested against a fake Shopify endpoint.
> The live comparison is **pending**. It needs the dev store and app credentials (see `PROJECT_STATUS.md`, Blockers).
