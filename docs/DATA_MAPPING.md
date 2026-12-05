# Source-to-Target Data Mapping

Shopify Admin GraphQL API **2026-10** → canonical PostgreSQL model.
Implementation: `src/lib/transform/*.mapper.ts` (pure functions, unit-tested in `tests/unit/mappers.test.ts`).

**Conventions**

- **IDs.** Shopify GIDs (`gid://shopify/Order/123`) are stored as the numeric part in `external*Id` (TEXT). The GID is reconstructible from type + id, so it is not stored twice. Internal primary keys are UUIDs.
- **Money.** Every amount comes from `*Set.shopMoney.amount` (store currency), never presentment money. It is stored as `NUMERIC(18,4)` and computed with decimal.js, never with JS floats. If a `shopMoney.currencyCode` differs from the order currency, the mapping is rejected (`CURRENCY_MISMATCH`).
- **Timestamps.** ISO-8601 strings are stored as `TIMESTAMPTZ` UTC instants. Reporting days are computed later in the store's IANA timezone.
- **Validation.** Mapped records pass a Zod domain schema (`src/lib/transform/validate.ts`) before any database write. One example of what it rejects: a refund line pointing to a line item that is not on the order.
- **Store isolation.** Every row carries `storeId`. All natural keys are unique per store.

## Store ← `shop` + OAuth

| Target column                                 | Source                                      | Notes                                            |
| --------------------------------------------- | ------------------------------------------- | ------------------------------------------------ |
| shopDomain                                    | OAuth `shop` param                          | Validated `^[a-z0-9][a-z0-9-]*\.myshopify\.com$` |
| shopName                                      | `shop.name`                                 |                                                  |
| currency                                      | `shop.currencyCode`                         | Currency of every stored amount                  |
| timezone                                      | `shop.ianaTimezone`                         | Reporting-day boundaries                         |
| encryptedAccessToken / accessTokenExpiresAt   | token response `access_token`, `expires_in` | AES-256-GCM; 1 h expiring offline token          |
| encryptedRefreshToken / refreshTokenExpiresAt | `refresh_token`, `refresh_token_expires_in` | Rotated on every refresh                         |
| scopes                                        | `scope`                                     | Checked against required scopes                  |

## Product (one row per variant) ← `products` / `ProductVariant`

| Target column     | Source                                                              | Transformation                       |
| ----------------- | ------------------------------------------------------------------- | ------------------------------------ |
| externalProductId | `Product.id`                                                        | GID → id                             |
| externalVariantId | `ProductVariant.id`                                                 | GID → id. **Unique per store**       |
| sku               | `ProductVariant.sku`                                                | Trimmed. Empty → NULL                |
| productName       | `Product.title`                                                     |                                      |
| variantTitle      | `ProductVariant.title`                                              | `"Default Title"` → NULL             |
| category          | `Product.category.name` → `Product.productType` → `"Uncategorized"` | First non-empty value                |
| vendor (brand)    | `Product.vendor`                                                    | Empty → NULL                         |
| price             | `ProductVariant.price`                                              | Decimal                              |
| productStatus     | `Product.status`                                                    | ACTIVE / DRAFT / ARCHIVED / UNLISTED |
| sourceUpdatedAt   | `Product.updatedAt`                                                 | Guards no-op updates                 |
| channel           | constant `shopify`                                                  | Channel-agnostic model               |

## Order ← `orders`

| Target column   | Source                         | Transformation                                                                                                       |
| --------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| externalOrderId | `Order.id`                     | GID → id. **Unique per store**                                                                                       |
| orderNumber     | `Order.name`                   | e.g. `#1001`                                                                                                         |
| orderDate       | `Order.processedAt`            | The date Shopify reports use. Equals createdAt for normal online orders and differs for imported or backdated orders |
| currency        | `Order.currencyCode`           | Shop currency                                                                                                        |
| financialStatus | `Order.displayFinancialStatus` |                                                                                                                      |
| cancelledAt     | `Order.cancelledAt`            |                                                                                                                      |
| isTest          | `Order.test`                   | Test orders are excluded from metrics                                                                                |
| subtotal        | `subtotalPriceSet`             | Null → 0                                                                                                             |
| totalDiscount   | `totalDiscountsSet`            | Header only. Metrics use the line allocations                                                                        |
| totalTax        | `totalTaxSet`                  |                                                                                                                      |
| shipping        | `totalShippingPriceSet`        |                                                                                                                      |
| sourceUpdatedAt | `Order.updatedAt`              | Incremental cursor field. Guards no-op updates                                                                       |

## OrderItem ← `Order.lineItems`

| Target column                         | Source                                                  | Transformation                                                                                   |
| ------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| externalLineItemId                    | `LineItem.id`                                           | GID → id. **Unique per store**                                                                   |
| orderId                               | parent order                                            | FK                                                                                               |
| productId                             | variant lookup on `Product(storeId, externalVariantId)` | NULL for custom or deleted variants. Back-filled after each product sync                         |
| externalVariantId / externalProductId | `LineItem.variant.id` / `LineItem.product.id`           | Nullable                                                                                         |
| sku                                   | `LineItem.sku`                                          | Normalized                                                                                       |
| productName                           | `LineItem.name`                                         | Snapshot at time of sale                                                                         |
| quantity                              | `LineItem.quantity`                                     | Original quantity, including later refunded or removed units (gross basis)                       |
| currentQuantity                       | `LineItem.currentQuantity`                              | After edits and refunds                                                                          |
| unitPrice                             | `originalUnitPriceSet`                                  | Before discounts                                                                                 |
| grossSales                            | `unitPrice × quantity`                                  | Exact decimal                                                                                    |
| discount                              | Σ `discountAllocations[].allocatedAmountSet`            | Includes the line's share of cart-level discounts. Never add the order `totalDiscountsSet` again |
| tax                                   | Σ `taxLines[].priceSet`                                 |                                                                                                  |

## Refund (header) ← `Order.refunds`

| Target column     | Source                                      | Transformation                                                                       |
| ----------------- | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| externalRefundId  | `Refund.id`                                 | GID → id. **Unique per store**                                                       |
| refundDate        | `Refund.processedAt`                        | Non-null in 2026-10 (createdAt is nullable). **Returns are attributed to this date** |
| totalRefunded     | `totalRefundedSet`                          | Money returned to the customer, all components. 0 when no money moved                |
| shippingRefunded  | Σ `refundShippingLines[].subtotalAmountSet` | Kept out of merchandise returns                                                      |
| adjustmentsAmount | Σ `orderAdjustments[].amountSet`            | Kept out of merchandise returns                                                      |

## RefundItem ← `Refund.refundLineItems`

| Target column        | Source                                               | Transformation                                                                                                         |
| -------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| externalRefundLineId | `RefundLineItem.id`                                  | Nullable in 2026-10. When null: stable key `<refundId>:<lineItemId>[:n]` (refunds are immutable). **Unique per store** |
| orderItemId          | `RefundLineItem.lineItem.id` → OrderItem             | FK. A missing link is rejected                                                                                         |
| refundDate           | parent `Refund.processedAt`                          | Denormalized for date-range scans                                                                                      |
| sku                  | `lineItem.sku`, falling back to the order line's SKU |                                                                                                                        |
| refundQuantity       | `quantity`                                           |                                                                                                                        |
| refundAmount         | `subtotalSet`                                        | Merchandise value after discounts, excluding tax ("Returns")                                                           |
| refundTax            | `totalTaxSet`                                        | Kept separate                                                                                                          |
| restockType          | `restockType`                                        | NO_RESTOCK / CANCEL / RETURN                                                                                           |

## Sync bookkeeping (no Shopify source)

| Table     | Purpose                                                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SyncState | Per (store, entity): success cursor (`lastSuccessfulCursor` = window end of the last fully committed run), resume checkpoint (`activeSyncLogId`, `windowStart/End`, `pageCursor`), lease lock (`lockOwner`, `lockUntil`) |
| SyncLog   | One row per entity per run: type (INITIAL / INCREMENTAL / FULL), trigger (CONNECT / MANUAL / SCHEDULED / WEBHOOK), status, window, inserted / updated / unchanged counts, child stats, error details                     |

## Incremental selection

| Entity                    | Initial / full                                       | Incremental                                                                                                                             |
| ------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Products                  | Whole catalog                                        | `updated_at:>='<cursor − 5 min>'`                                                                                                       |
| Orders (+ items, refunds) | `processed_at:>='<start of store day, 29 days ago>'` | `updated_at:>='<cursor − 5 min>'`. A new refund, cancellation or edit bumps `Order.updatedAt`, so changes to older orders are picked up |

Both sort by `UPDATED_AT`. The 5-minute overlap absorbs clock skew. Re-reading records is harmless because writes are idempotent upserts, and unchanged rows are skipped by the `sourceUpdatedAt` guard.
