# Data Model

Source of truth: `prisma/schema.prisma` and `prisma/migrations/`. Field-level mapping from Shopify is in `docs/DATA_MAPPING.md`.

## Principles

- **Channel-agnostic.** Only the `external*Id` columns hold Shopify identifiers (numeric part of the GID). Every row has
  a `channel` (default `shopify`).
- **Store-scoped.** Every business table has `storeId`, and every unique key starts with `storeId`. All queries filter
  by it. Deleting a store cascades to all its data.
- **Idempotent.** Each table has a natural unique key on the source identity. Sync writes are
  `INSERT … ON CONFLICT DO UPDATE … WHERE` the source changed, so re-running a sync never creates duplicates.
- **Exact money.** All amounts are `NUMERIC(18,4)` in the store's shop currency, stored with a `currency` column.
- **UTC instants.** All timestamps are `timestamptz(3)`. Reporting days are derived from `Store.timezone` at query time.
- **No customer PII.** No names, emails, addresses or phone numbers are stored or requested.

## Entity relationships

```mermaid
erDiagram
  Store ||--o{ Product : has
  Store ||--o{ Order : has
  Store ||--o{ SyncLog : records
  Store ||--o{ SyncState : tracks
  Order ||--o{ OrderItem : contains
  Product |o--o{ OrderItem : "sold as (nullable)"
  Order ||--o{ Refund : has
  Refund ||--o{ RefundItem : contains
  OrderItem ||--o{ RefundItem : "returned as"
```

## Tables

| Table        | Grain                       | Natural key                       | Main indexes                                                   | Notes                                                                                                                                                                                                                                    |
| ------------ | --------------------------- | --------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Store`      | one connected shop          | `shopDomain`                      | —                                                              | Encrypted access and refresh tokens with expiry; `currency`, IANA `timezone`; `status` ACTIVE / REAUTH_REQUIRED / UNINSTALLED                                                                                                            |
| `Product`    | one **variant** (SKU grain) | `(storeId, externalVariantId)`    | `(storeId, externalProductId)`, `(storeId, sku)`               | Product attributes (name, category, vendor, status) are denormalized per variant, because analytics always group at variant, SKU or product level. `sku` is trimmed; empty → NULL                                                        |
| `Order`      | one order                   | `(storeId, externalOrderId)`      | `(storeId, orderDate)`                                         | `orderDate` = Shopify `processedAt`. `isTest` and `cancelledAt` kept so metrics can apply the documented rules. Header totals kept for diagnostics only                                                                                  |
| `OrderItem`  | one order line              | `(storeId, externalLineItemId)`   | `(storeId, orderId)`, `(storeId, productId)`, `(storeId, sku)` | `quantity` is the originally ordered quantity, `currentQuantity` after edits. `grossSales = unitPrice × quantity`; `discount` = Σ allocations. `productId` NULL for custom or deleted variants. Name and SKU are a snapshot at sale time |
| `Refund`     | one refund                  | `(storeId, externalRefundId)`     | `(storeId, refundDate)`, `(storeId, orderId)`                  | Exists even with no lines (shipping-only or adjustment-only refunds). `totalRefunded` = money moved; `shippingRefunded`, `adjustmentsAmount` kept separately                                                                             |
| `RefundItem` | one refunded line           | `(storeId, externalRefundLineId)` | `(storeId, refundDate)`, `(storeId, orderItemId)`              | `refundAmount` = merchandise value excl. tax ("Returns"); `refundTax` separate. `refundDate` denormalized from the header so range scans need no join. Key falls back to `<refundId>:<lineItemId>` because Shopify's id is nullable      |
| `SyncLog`    | one entity run              | `id`                              | `(storeId, startedAt desc)`, `(storeId, entity, status)`       | Type (INITIAL/INCREMENTAL/FULL), trigger, status (RUNNING/PARTIAL/SUCCESS/FAILED), window, exact counts, child stats (JSON), `errorDetails` `{code, message, retryable}`                                                                 |
| `SyncState`  | one (store, entity)         | `(storeId, entity)`               | —                                                              | Success cursor, in-flight checkpoint (`activeSyncLogId`, window, `pageCursor`) and lease lock (`lockOwner`, `lockUntil`)                                                                                                                 |

## Why these choices

| Choice                                                           | Reason                                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Variant as the product grain                                     | SKU is the smallest sellable unit; product and category roll up from it without a second table          |
| Refund header **and** refund lines                               | Shipping-only and adjustment-only refunds have no lines but still move money; reconciliation needs both |
| `storeId` duplicated on child tables (`OrderItem`, `RefundItem`) | Every query and unique key can be store-scoped without joins; isolation is enforced by the key itself   |
| `refundDate` on `RefundItem`                                     | Returns are attributed to the refund date; indexed range scans without joining `Refund`                 |
| `sourceUpdatedAt` on products and orders                         | Upserts skip rows whose source has not changed, so counts of inserted/updated/unchanged are exact       |
| `OrderItem.productId` nullable, `ON DELETE SET NULL`             | Sales history must survive a product being deleted in Shopify                                           |
| No rollup tables                                                 | At this data size, indexed SQL over the canonical tables is fast and has one source of truth (AD-17)    |

## Migrations

| Migration                               | Content                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------ |
| `20261204175504_init`                   | All tables, enums, keys and indexes                                      |
| `20261204234234_sync_trigger_and_stats` | `SyncLog.trigger`, `SyncLog.stats`, `recordsUnchanged`, `pagesProcessed` |

Migrations are additive and run in `vercel-build` (`prisma migrate deploy`) before every production build.
