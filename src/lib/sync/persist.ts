import { ShopifyApiError } from "@/lib/errors";
import type { Prisma } from "@/generated/prisma/client";
import type { OrderBundle, ProductRecord, UpsertCounts } from "@/types/domain";

/**
 * Idempotent persistence of canonical records.
 *
 * Every write is `INSERT ... ON CONFLICT (<natural key>) DO UPDATE`:
 *  - the natural keys (storeId + external id) are UNIQUE constraints, so duplicates are impossible
 *    even under concurrent writers;
 *  - `RETURNING (xmax = 0)` tells us whether Postgres inserted (xmax = 0) or updated the row, which
 *    gives exact inserted/updated counts for the sync log;
 *  - the parent UPDATE is guarded by `sourceUpdatedAt`: replaying an unchanged record touches
 *    nothing and is counted as "unchanged". `force` bypasses the guard (full re-sync after a
 *    mapping change).
 *
 * Raw SQL is used deliberately: Prisma's `upsert` cannot express conditional updates or report
 * insert-vs-update.
 */
type Tx = Prisma.TransactionClient;
type Row = { id: string; inserted: boolean };

export interface ProductPersistResult {
  variants: UpsertCounts;
}

export async function persistProducts(
  tx: Tx,
  storeId: string,
  records: ProductRecord[],
  force: boolean,
): Promise<ProductPersistResult> {
  const counts = zero();
  for (const r of records) {
    const rows = await tx.$queryRaw<Row[]>`
      INSERT INTO "Product" ("id", "storeId", "externalProductId", "externalVariantId", "sku", "productName",
        "variantTitle", "category", "vendor", "price", "productStatus", "sourceUpdatedAt", "updatedAt")
      VALUES (gen_random_uuid(), ${storeId}::uuid, ${r.externalProductId}, ${r.externalVariantId}, ${r.sku},
        ${r.productName}, ${r.variantTitle}, ${r.category}, ${r.vendor}, ${r.price}::numeric, ${r.productStatus},
        ${r.sourceUpdatedAt}, now())
      ON CONFLICT ("storeId", "externalVariantId") DO UPDATE SET
        "externalProductId" = EXCLUDED."externalProductId",
        "sku" = EXCLUDED."sku",
        "productName" = EXCLUDED."productName",
        "variantTitle" = EXCLUDED."variantTitle",
        "category" = EXCLUDED."category",
        "vendor" = EXCLUDED."vendor",
        "price" = EXCLUDED."price",
        "productStatus" = EXCLUDED."productStatus",
        "sourceUpdatedAt" = EXCLUDED."sourceUpdatedAt",
        "updatedAt" = now()
      WHERE ${force} OR "Product"."sourceUpdatedAt" < EXCLUDED."sourceUpdatedAt"
      RETURNING "id", (xmax = 0) AS "inserted"`;
    tally(counts, rows);
  }
  return { variants: counts };
}

/**
 * Links order items sold before their variant was synced (or synced in an earlier run) to the
 * catalog. Runs after every product sync; cheap because it only touches NULL links.
 */
export async function linkOrderItemsToProducts(tx: Tx, storeId: string): Promise<number> {
  return tx.$executeRaw`
    UPDATE "OrderItem" oi SET "productId" = p."id", "updatedAt" = now()
    FROM "Product" p
    WHERE oi."storeId" = ${storeId}::uuid AND oi."productId" IS NULL
      AND p."storeId" = oi."storeId" AND p."externalVariantId" = oi."externalVariantId"`;
}

export interface OrderPersistResult {
  orders: UpsertCounts;
  orderItems: UpsertCounts;
  refunds: UpsertCounts;
  refundItems: UpsertCounts;
}

export async function persistOrderBundles(
  tx: Tx,
  storeId: string,
  bundles: OrderBundle[],
  force: boolean,
): Promise<OrderPersistResult> {
  const result: OrderPersistResult = { orders: zero(), orderItems: zero(), refunds: zero(), refundItems: zero() };

  for (const { order: o, items, refunds } of bundles) {
    const orderRows = await tx.$queryRaw<Row[]>`
      INSERT INTO "Order" ("id", "storeId", "externalOrderId", "orderNumber", "orderDate", "currency",
        "financialStatus", "cancelledAt", "isTest", "subtotal", "totalDiscount", "totalTax", "shipping",
        "sourceUpdatedAt", "updatedAt")
      VALUES (gen_random_uuid(), ${storeId}::uuid, ${o.externalOrderId}, ${o.orderNumber}, ${o.orderDate},
        ${o.currency}, ${o.financialStatus}, ${o.cancelledAt}, ${o.isTest}, ${o.subtotal}::numeric,
        ${o.totalDiscount}::numeric, ${o.totalTax}::numeric, ${o.shipping}::numeric, ${o.sourceUpdatedAt}, now())
      ON CONFLICT ("storeId", "externalOrderId") DO UPDATE SET
        "orderNumber" = EXCLUDED."orderNumber",
        "orderDate" = EXCLUDED."orderDate",
        "currency" = EXCLUDED."currency",
        "financialStatus" = EXCLUDED."financialStatus",
        "cancelledAt" = EXCLUDED."cancelledAt",
        "isTest" = EXCLUDED."isTest",
        "subtotal" = EXCLUDED."subtotal",
        "totalDiscount" = EXCLUDED."totalDiscount",
        "totalTax" = EXCLUDED."totalTax",
        "shipping" = EXCLUDED."shipping",
        "sourceUpdatedAt" = EXCLUDED."sourceUpdatedAt",
        "updatedAt" = now()
      WHERE ${force} OR "Order"."sourceUpdatedAt" < EXCLUDED."sourceUpdatedAt"
      RETURNING "id", (xmax = 0) AS "inserted"`;

    if (orderRows.length === 0) {
      // Unchanged since last sync: its line items and refunds are unchanged too (any change to
      // them bumps the order's updatedAt), so skip the whole bundle.
      result.orders.unchanged++;
      continue;
    }
    tally(result.orders, orderRows);
    const orderId = orderRows[0].id;

    const itemIdByExternal = new Map<string, string>();
    for (const i of items) {
      const rows = await tx.$queryRaw<Row[]>`
        INSERT INTO "OrderItem" ("id", "storeId", "orderId", "productId", "externalLineItemId", "externalProductId",
          "externalVariantId", "sku", "productName", "quantity", "currentQuantity", "unitPrice", "grossSales",
          "discount", "tax", "currency", "updatedAt")
        VALUES (gen_random_uuid(), ${storeId}::uuid, ${orderId}::uuid,
          (SELECT p."id" FROM "Product" p WHERE p."storeId" = ${storeId}::uuid AND p."externalVariantId" = ${i.externalVariantId}),
          ${i.externalLineItemId}, ${i.externalProductId}, ${i.externalVariantId}, ${i.sku}, ${i.productName},
          ${i.quantity}, ${i.currentQuantity}, ${i.unitPrice}::numeric, ${i.grossSales}::numeric,
          ${i.discount}::numeric, ${i.tax}::numeric, ${i.currency}, now())
        ON CONFLICT ("storeId", "externalLineItemId") DO UPDATE SET
          "orderId" = EXCLUDED."orderId",
          "productId" = COALESCE(EXCLUDED."productId", "OrderItem"."productId"),
          "externalProductId" = EXCLUDED."externalProductId",
          "externalVariantId" = EXCLUDED."externalVariantId",
          "sku" = EXCLUDED."sku",
          "productName" = EXCLUDED."productName",
          "quantity" = EXCLUDED."quantity",
          "currentQuantity" = EXCLUDED."currentQuantity",
          "unitPrice" = EXCLUDED."unitPrice",
          "grossSales" = EXCLUDED."grossSales",
          "discount" = EXCLUDED."discount",
          "tax" = EXCLUDED."tax",
          "currency" = EXCLUDED."currency",
          "updatedAt" = now()
        RETURNING "id", (xmax = 0) AS "inserted"`;
      tally(result.orderItems, rows);
      itemIdByExternal.set(i.externalLineItemId, rows[0].id);
    }

    for (const r of refunds) {
      const refundRows = await tx.$queryRaw<Row[]>`
        INSERT INTO "Refund" ("id", "storeId", "orderId", "externalRefundId", "refundDate", "totalRefunded",
          "shippingRefunded", "adjustmentsAmount", "currency", "updatedAt")
        VALUES (gen_random_uuid(), ${storeId}::uuid, ${orderId}::uuid, ${r.externalRefundId}, ${r.refundDate},
          ${r.totalRefunded}::numeric, ${r.shippingRefunded}::numeric, ${r.adjustmentsAmount}::numeric,
          ${r.currency}, now())
        ON CONFLICT ("storeId", "externalRefundId") DO UPDATE SET
          "orderId" = EXCLUDED."orderId",
          "refundDate" = EXCLUDED."refundDate",
          "totalRefunded" = EXCLUDED."totalRefunded",
          "shippingRefunded" = EXCLUDED."shippingRefunded",
          "adjustmentsAmount" = EXCLUDED."adjustmentsAmount",
          "currency" = EXCLUDED."currency",
          "updatedAt" = now()
        RETURNING "id", (xmax = 0) AS "inserted"`;
      tally(result.refunds, refundRows);
      const refundId = refundRows[0].id;

      for (const ri of r.items) {
        const orderItemId = itemIdByExternal.get(ri.externalLineItemId);
        if (!orderItemId) {
          // Guarded by mapping validation; kept as a hard stop so a refund can never be orphaned.
          throw new ShopifyApiError("MAPPING_VALIDATION_ERROR", `Refund line references unknown line item`);
        }
        const rows = await tx.$queryRaw<Row[]>`
          INSERT INTO "RefundItem" ("id", "storeId", "refundId", "orderId", "orderItemId", "externalRefundLineId",
            "refundDate", "sku", "refundQuantity", "refundAmount", "refundTax", "restockType", "currency", "updatedAt")
          VALUES (gen_random_uuid(), ${storeId}::uuid, ${refundId}::uuid, ${orderId}::uuid, ${orderItemId}::uuid,
            ${ri.externalRefundLineId}, ${ri.refundDate}, ${ri.sku}, ${ri.refundQuantity},
            ${ri.refundAmount}::numeric, ${ri.refundTax}::numeric, ${ri.restockType}, ${ri.currency}, now())
          ON CONFLICT ("storeId", "externalRefundLineId") DO UPDATE SET
            "refundId" = EXCLUDED."refundId",
            "orderId" = EXCLUDED."orderId",
            "orderItemId" = EXCLUDED."orderItemId",
            "refundDate" = EXCLUDED."refundDate",
            "sku" = EXCLUDED."sku",
            "refundQuantity" = EXCLUDED."refundQuantity",
            "refundAmount" = EXCLUDED."refundAmount",
            "refundTax" = EXCLUDED."refundTax",
            "restockType" = EXCLUDED."restockType",
            "currency" = EXCLUDED."currency",
            "updatedAt" = now()
          RETURNING "id", (xmax = 0) AS "inserted"`;
        tally(result.refundItems, rows);
      }
    }
  }
  return result;
}

function zero(): UpsertCounts {
  return { inserted: 0, updated: 0, unchanged: 0 };
}

function tally(counts: UpsertCounts, rows: Row[]): void {
  if (rows.length === 0) counts.unchanged++;
  else if (rows[0].inserted) counts.inserted++;
  else counts.updated++;
}
