# Metric Definitions

Every number in the app comes from the canonical tables (`Order`, `OrderItem`, `Refund`, `RefundItem`,
`Product`). Nothing reads Shopify structures at query time.

- SQL: `src/lib/metrics/queries.ts`
- Formulas: `src/lib/metrics/calculations.ts`
- Use cases: `src/services/analytics.service.ts`

## Conventions

| Topic            | Rule                                                                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Currency         | One shop currency per store (`Store.currency`). All amounts are Shopify **shop money**, never presentment money. Stores are never aggregated together.                            |
| Precision        | Money is `NUMERIC(18,4)` in SQL and decimal.js in TypeScript. API values are strings with 4 decimals, such as `"29.8333"`. Percentages have 2 decimals. JS floats are never used. |
| Reporting day    | The store's IANA timezone (`Store.timezone`). A day runs from 00:00 to 24:00 store-local time. DST days are 23 or 25 hours long.                                                  |
| Date range       | `from` and `to` are inclusive store-local dates (`YYYY-MM-DD`). The default is the last 30 days including today. The maximum is 366 days, and `to` cannot be in the future.       |
| Test orders      | Excluded everywhere, including refunds of test orders.                                                                                                                            |
| Cancelled orders | Included, as in Shopify reports. Money given back appears as Returns on the refund date.                                                                                          |
| Missing values   | Ratios with a zero denominator are `null` (shown as "—"), never 0 and never an error.                                                                                             |

## Date attribution

| Component                                              | Attributed to                                          |
| ------------------------------------------------------ | ------------------------------------------------------ |
| Gross sales, discounts, units sold, orders             | Order date = `Order.orderDate` (Shopify `processedAt`) |
| Returns, units returned, refund tax, shipping refunded | **Refund date** = `Refund.processedAt`                 |

A refund issued today for an order placed last month lowers **today's** net sales and leaves last month unchanged.
That is how Shopify's sales reports behave, and it keeps past periods stable.

## Definitions

| Metric                                                     | Formula                                                     | Notes                                                                                                                                                                                                   |
| ---------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Gross sales**                                            | Σ `OrderItem.grossSales` = Σ `originalUnitPrice × quantity` | Before discounts, excluding tax and shipping. `quantity` is the originally ordered quantity.                                                                                                            |
| **Discounts**                                              | Σ `OrderItem.discount` = Σ line `discountAllocations`       | Includes each line's share of order-level codes. The order header `totalDiscounts` is **not** added again, so nothing is double counted. Shipping discounts are not product discounts and are excluded. |
| **Returns**                                                | Σ `RefundItem.refundAmount` (refund line `subtotalSet`)     | Merchandise value refunded, after discounts, excluding tax. Shipping refunds, tax refunds and order adjustments are excluded and reported separately.                                                   |
| **Net sales**                                              | Gross sales − Discounts − Returns                           |                                                                                                                                                                                                         |
| **Orders**                                                 | count of non-test orders in the range                       |                                                                                                                                                                                                         |
| **Units sold**                                             | Σ `OrderItem.quantity`                                      |                                                                                                                                                                                                         |
| **Units returned**                                         | Σ `RefundItem.refundQuantity`                               | Refund date. **Net units** = Units sold − Units returned.                                                                                                                                               |
| **AOV**                                                    | (Gross sales − Discounts) / Orders                          | `null` when Orders = 0.                                                                                                                                                                                 |
| **Refund rate**                                            | Returns / Gross sales × 100                                 | Value-based. `null` when Gross = 0. Because of refund-date attribution, it can exceed 100 % in a short range.                                                                                           |
| Refunded orders                                            | distinct orders with a refund dated in the range            | Context only.                                                                                                                                                                                           |
| Shipping refunded, Refund tax, Adjustments, Total refunded | Σ refund header and line fields                             | Context only. **Not** part of Returns.                                                                                                                                                                  |

### Period comparison

- The previous period has the same number of days and ends the day before `from`.
- Changes are `(current − previous) / |previous| × 100`, or `null` when previous = 0.
- Refund rate changes are reported in **percentage points**.
- The comparison is only computed when the previous period lies inside **completely synced history**: on or after the earliest window start of a successful INITIAL/FULL orders sync. Otherwise the API returns `comparisonUnavailableReason: "OUTSIDE_SYNCED_HISTORY"`. The initial sync covers 30 days, so comparing against days we never synced would otherwise show fake growth.
- Every response carries `coverage.complete`, which says whether the requested range itself is fully synced.

## Product, SKU and category analytics (`/api/catalog`)

| Grain      | Row =                | Key                                                                                         |
| ---------- | -------------------- | ------------------------------------------------------------------------------------------- |
| `sku`      | one sellable variant | catalog variant id. For lines whose variant is gone: Shopify variant id, else the line name |
| `product`  | one product          | catalog product id, else the line's product id, else the line name                          |
| `category` | one category         | `Product.category` (Shopify taxonomy name → `productType` → "Uncategorized")                |

- Sales lines use the order date and returned lines use the refund date, exactly as for the KPIs. Category totals therefore add up to the dashboard KPIs, which reconciliation checks.
- Current catalog attributes (name, SKU, category) are preferred over the snapshot on the order line. Lines without a catalog variant keep their snapshot name, and their category is "Uncategorized".
- Every catalog variant is listed, including those with **no sales** in the range (zeros).
- `orders` per row = distinct orders containing that row's items. Orders are not additive across rows.
- Row refund rate = row returns / row gross × 100.
- Search (`q`) matches name, variant, SKU, category and vendor, case-insensitively. Wildcards are taken literally.
- Sorting uses a whitelisted column with a stable secondary key, then pagination.

## Worked example

This is the fixture in `tests/integration/metrics.test.ts`. The store timezone is America/New_York, and the range is Dec 1–3:

|                                                              | Gross     | Discounts | Returns   | Orders | Units |
| ------------------------------------------------------------ | --------- | --------- | --------- | ------ | ----- |
| O1, Nov 30 23:30 local (04:30Z Dec 1). **Outside the range** | —         | —         | —         | —      | —     |
| O2, Dec 1: 2 × Tee 20.00, 1 × Mug 15.00                      | 55.00     | 5.50      |           | 1      | 3     |
| O3, Dec 2: Tee 20.00 + custom gift wrap 5.00                 | 25.00     |           |           | 1      | 2     |
| O4, Dec 2: **test order**                                    | excluded  |           |           |        |       |
| O5, Dec 3: **cancelled**, Mug 15.00                          | 15.00     |           |           | 1      | 1     |
| Refund of O1 on Dec 3: 1 Tee (+1.60 tax)                     |           |           | 20.00     |        |       |
| Refund of O2 on Dec 3, 22:00 local: 1 Tee + 5.00 shipping    |           |           | 18.00     |        |       |
| **Total**                                                    | **95.00** | **5.50**  | **38.00** | **3**  | **6** |

Net sales = 95.00 − 5.50 − 38.00 = **51.50**. AOV = 89.50 / 3 = **29.8333**. Refund rate = 38 / 95 = **40.00 %**.
The 5.00 shipping refund and the 1.60 tax are reported separately and are not part of Returns.

## Known differences from Shopify Analytics

These are quantified or flagged by reconciliation (`docs/RECONCILIATION.md`):

1. **Order edits that remove items without a refund.** Shopify reports a sales reversal. We keep the original quantity in gross and record no return, because there is no refund record.
2. **Cancelled unpaid orders with no refund record.** Shopify may show a reversal. We show nothing until a refund exists.
3. **Restocking fees and refunds that move no money.** Returns use line subtotals. `totalRefunded` (money actually moved) is reported separately.
4. **Shipping discounts.** These are excluded from Discounts, so an order's header `totalDiscounts` can be higher than its line allocations.
5. **Staff timezone vs store timezone.** We always use the store timezone, as Shopify reports do.
