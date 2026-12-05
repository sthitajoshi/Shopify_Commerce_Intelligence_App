import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import type { DateRange } from "./range";

/**
 * Metric SQL over the canonical tables only (no Shopify structures).
 *
 * Attribution rules (docs/METRICS.md):
 *  - sales components (gross, discounts, units, orders) on the ORDER date (Order.orderDate);
 *  - returns on the REFUND date (RefundItem.refundDate);
 *  - both bucketed into store-local days: `ts AT TIME ZONE <store tz>`;
 *  - test orders are excluded everywhere (including refunds on test orders); cancelled orders are
 *    included, as in Shopify reports (their refunds appear as returns).
 *
 * All values are bound parameters. The only interpolated SQL fragments come from fixed whitelists.
 * Money leaves SQL as NUMERIC text (exact), counts as int.
 */
type Db = Pick<PrismaClient, "$queryRaw">;

export interface Scope {
  storeId: string;
  timezone: string;
}

/** `[start, end)` in UTC for an inclusive store-local date range, computed by Postgres. */
function bounds(range: DateRange, timezone: string) {
  return {
    start: Prisma.sql`((${range.from}::date)::timestamp AT TIME ZONE ${timezone})`,
    end: Prisma.sql`(((${range.to}::date) + 1)::timestamp AT TIME ZONE ${timezone})`,
  };
}

export interface KpiTotalsRow {
  grossSales: string;
  discounts: string;
  unitsSold: number;
  orders: number;
  returns: string;
  unitsReturned: number;
  refundTax: string;
  shippingRefunded: string;
  adjustments: string;
  totalRefunded: string;
  refundedOrders: number;
}

export async function queryKpiTotals(db: Db, scope: Scope, range: DateRange): Promise<KpiTotalsRow> {
  const { start, end } = bounds(range, scope.timezone);
  const rows = await db.$queryRaw<KpiTotalsRow[]>`
    WITH sales AS (
      SELECT COALESCE(SUM(oi."grossSales"), 0) AS gross,
             COALESCE(SUM(oi."discount"), 0)   AS discounts,
             COALESCE(SUM(oi."quantity"), 0)   AS units
      FROM "OrderItem" oi
      JOIN "Order" o ON o."id" = oi."orderId"
      WHERE o."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND o."orderDate" >= ${start} AND o."orderDate" < ${end}
    ),
    orders AS (
      SELECT COUNT(*) AS n
      FROM "Order" o
      WHERE o."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND o."orderDate" >= ${start} AND o."orderDate" < ${end}
    ),
    returns AS (
      SELECT COALESCE(SUM(ri."refundAmount"), 0)   AS returns,
             COALESCE(SUM(ri."refundQuantity"), 0) AS units,
             COALESCE(SUM(ri."refundTax"), 0)      AS tax
      FROM "RefundItem" ri
      JOIN "Order" o ON o."id" = ri."orderId"
      WHERE ri."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND ri."refundDate" >= ${start} AND ri."refundDate" < ${end}
    ),
    refund_headers AS (
      SELECT COALESCE(SUM(r."shippingRefunded"), 0)  AS shipping,
             COALESCE(SUM(r."adjustmentsAmount"), 0) AS adjustments,
             COALESCE(SUM(r."totalRefunded"), 0)     AS total,
             COUNT(DISTINCT r."orderId")             AS orders
      FROM "Refund" r
      JOIN "Order" o ON o."id" = r."orderId"
      WHERE r."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND r."refundDate" >= ${start} AND r."refundDate" < ${end}
    )
    SELECT sales.gross::text           AS "grossSales",
           sales.discounts::text       AS "discounts",
           sales.units::int            AS "unitsSold",
           orders.n::int               AS "orders",
           returns.returns::text       AS "returns",
           returns.units::int          AS "unitsReturned",
           returns.tax::text           AS "refundTax",
           refund_headers.shipping::text    AS "shippingRefunded",
           refund_headers.adjustments::text AS "adjustments",
           refund_headers.total::text       AS "totalRefunded",
           refund_headers.orders::int       AS "refundedOrders"
    FROM sales, orders, returns, refund_headers`;
  return rows[0];
}

export interface DailyRow {
  date: string;
  grossSales: string;
  discounts: string;
  returns: string;
  orders: number;
  unitsSold: number;
  unitsReturned: number;
}

/** One row per store-local day in the range, including days without activity (zeros). */
export async function queryDailySeries(db: Db, scope: Scope, range: DateRange): Promise<DailyRow[]> {
  const { start, end } = bounds(range, scope.timezone);
  const tz = scope.timezone;
  return db.$queryRaw<DailyRow[]>`
    WITH days AS (
      SELECT d::date AS day
      FROM generate_series(${range.from}::date, ${range.to}::date, interval '1 day') AS d
    ),
    sales AS (
      SELECT (o."orderDate" AT TIME ZONE ${tz})::date AS day,
             SUM(oi."grossSales") AS gross, SUM(oi."discount") AS discounts, SUM(oi."quantity") AS units
      FROM "OrderItem" oi
      JOIN "Order" o ON o."id" = oi."orderId"
      WHERE o."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND o."orderDate" >= ${start} AND o."orderDate" < ${end}
      GROUP BY 1
    ),
    orders AS (
      SELECT (o."orderDate" AT TIME ZONE ${tz})::date AS day, COUNT(*) AS n
      FROM "Order" o
      WHERE o."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND o."orderDate" >= ${start} AND o."orderDate" < ${end}
      GROUP BY 1
    ),
    returns AS (
      SELECT (ri."refundDate" AT TIME ZONE ${tz})::date AS day,
             SUM(ri."refundAmount") AS returns, SUM(ri."refundQuantity") AS units
      FROM "RefundItem" ri
      JOIN "Order" o ON o."id" = ri."orderId"
      WHERE ri."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND ri."refundDate" >= ${start} AND ri."refundDate" < ${end}
      GROUP BY 1
    )
    SELECT to_char(days.day, 'YYYY-MM-DD')           AS "date",
           COALESCE(sales.gross, 0)::text           AS "grossSales",
           COALESCE(sales.discounts, 0)::text       AS "discounts",
           COALESCE(returns.returns, 0)::text       AS "returns",
           COALESCE(orders.n, 0)::int               AS "orders",
           COALESCE(sales.units, 0)::int            AS "unitsSold",
           COALESCE(returns.units, 0)::int          AS "unitsReturned"
    FROM days
    LEFT JOIN sales   ON sales.day = days.day
    LEFT JOIN orders  ON orders.day = days.day
    LEFT JOIN returns ON returns.day = days.day
    ORDER BY days.day`;
}

export const CATALOG_GRAINS = ["product", "sku", "category"] as const;
export type CatalogGrain = (typeof CATALOG_GRAINS)[number];

export const CATALOG_SORTS = [
  "netSales",
  "grossSales",
  "discounts",
  "returns",
  "unitsSold",
  "unitsReturned",
  "orders",
  "refundRate",
  "name",
] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];

/** Whitelisted SQL for each grain key and sort column: user input never reaches SQL text. */
const GRAIN_KEY: Record<CatalogGrain, Prisma.Sql> = {
  sku: Prisma.raw("variant_key"),
  product: Prisma.raw("product_key"),
  category: Prisma.raw("category"),
};
// Qualified with the `r.` alias on purpose: an unqualified ORDER BY name would bind to the SELECT
// output column of the same name, which is the TEXT rendering (lexicographic, not numeric, order).
const SORT_SQL: Record<CatalogSort, Prisma.Sql> = {
  netSales: Prisma.raw("r.net_sales"),
  grossSales: Prisma.raw("r.gross"),
  discounts: Prisma.raw("r.discounts"),
  returns: Prisma.raw("r.returns"),
  unitsSold: Prisma.raw("r.units"),
  unitsReturned: Prisma.raw("r.units_returned"),
  orders: Prisma.raw("r.orders"),
  refundRate: Prisma.raw("r.refund_rate"),
  name: Prisma.raw("lower(r.label)"),
};

export interface CatalogQuery {
  grain: CatalogGrain;
  search?: string;
  sort: CatalogSort;
  direction: "asc" | "desc";
  page: number;
  pageSize: number;
}

export interface CatalogRow {
  key: string;
  label: string;
  productName: string | null;
  variantTitle: string | null;
  sku: string | null;
  category: string;
  vendor: string | null;
  variantCount: number;
  grossSales: string;
  discounts: string;
  returns: string;
  netSales: string;
  unitsSold: number;
  unitsReturned: number;
  orders: number;
  refundRate: string | null;
  total: number;
}

/** Escapes LIKE wildcards so a search for "50%" matches literally. */
function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Product / SKU (variant) / category performance.
 *
 * Builds "events": sold lines (order date), returned lines (refund date) and one zero event per
 * catalog variant, so products without sales in the period are listed too. Lines whose variant is
 * not (or no longer) in the catalog are kept under the line's own identifiers and the snapshot
 * name, so totals always add up to the dashboard KPIs. Current catalog attributes (name, SKU,
 * category) are preferred over the snapshot on the order line.
 */
export async function queryCatalog(db: Db, scope: Scope, range: DateRange, q: CatalogQuery): Promise<CatalogRow[]> {
  const { start, end } = bounds(range, scope.timezone);
  const key = GRAIN_KEY[q.grain];
  const label =
    q.grain === "category"
      ? Prisma.raw("category")
      : q.grain === "product"
        ? Prisma.raw("MAX(product_name)")
        : Prisma.raw("MAX(concat_ws(' / ', product_name, variant_title))");
  const search = q.search?.trim() ? likePattern(q.search.trim()) : null;
  const direction = q.direction === "asc" ? Prisma.raw("ASC") : Prisma.raw("DESC");

  return db.$queryRaw<CatalogRow[]>`
    WITH sold AS (
      SELECT COALESCE(oi."productId"::text, 'variant:' || oi."externalVariantId", 'line:' || oi."productName") AS variant_key,
             COALESCE(p."externalProductId", oi."externalProductId", 'name:' || oi."productName")       AS product_key,
             COALESCE(p."productName", oi."productName") AS product_name,
             p."variantTitle"                            AS variant_title,
             COALESCE(p."sku", oi."sku")                 AS sku,
             COALESCE(p."category", 'Uncategorized')     AS category,
             p."vendor"                                  AS vendor,
             oi."grossSales" AS gross, oi."discount" AS discounts, 0::numeric AS returns,
             oi."quantity" AS units, 0 AS units_returned, oi."orderId" AS order_id
      FROM "OrderItem" oi
      JOIN "Order" o ON o."id" = oi."orderId"
      LEFT JOIN "Product" p ON p."id" = oi."productId"
      WHERE o."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND o."orderDate" >= ${start} AND o."orderDate" < ${end}
    ),
    returned AS (
      SELECT COALESCE(oi."productId"::text, 'variant:' || oi."externalVariantId", 'line:' || oi."productName"),
             COALESCE(p."externalProductId", oi."externalProductId", 'name:' || oi."productName"),
             COALESCE(p."productName", oi."productName"),
             p."variantTitle",
             COALESCE(p."sku", oi."sku"),
             COALESCE(p."category", 'Uncategorized'),
             p."vendor",
             0::numeric, 0::numeric, ri."refundAmount",
             0, ri."refundQuantity", NULL::uuid
      FROM "RefundItem" ri
      JOIN "OrderItem" oi ON oi."id" = ri."orderItemId"
      JOIN "Order" o ON o."id" = ri."orderId"
      LEFT JOIN "Product" p ON p."id" = oi."productId"
      WHERE ri."storeId" = ${scope.storeId}::uuid AND NOT o."isTest"
        AND ri."refundDate" >= ${start} AND ri."refundDate" < ${end}
    ),
    catalog AS (
      SELECT p."id"::text, p."externalProductId", p."productName", p."variantTitle", p."sku", p."category", p."vendor",
             0::numeric, 0::numeric, 0::numeric, 0, 0, NULL::uuid
      FROM "Product" p
      WHERE p."storeId" = ${scope.storeId}::uuid
    ),
    events AS (
      SELECT * FROM sold UNION ALL SELECT * FROM returned UNION ALL SELECT * FROM catalog
    ),
    grouped AS (
      SELECT ${key} AS key,
             ${label} AS label,
             MAX(product_name)  AS product_name,
             MAX(variant_title) AS variant_title,
             MAX(sku)           AS sku,
             MAX(category)      AS category,
             MAX(vendor)        AS vendor,
             COUNT(DISTINCT variant_key) AS variant_count,
             SUM(gross) AS gross, SUM(discounts) AS discounts, SUM(returns) AS returns,
             SUM(units) AS units, SUM(units_returned) AS units_returned,
             COUNT(DISTINCT order_id) AS orders,
             string_agg(DISTINCT concat_ws(' ', product_name, variant_title, sku, category, vendor), ' ') AS search_text
      FROM events
      GROUP BY 1
    ),
    ranked AS (
      SELECT *,
             gross - discounts - returns AS net_sales,
             CASE WHEN gross > 0 THEN returns / gross * 100 END AS refund_rate
      FROM grouped
      WHERE ${search}::text IS NULL OR search_text ILIKE ${search}::text
    )
    SELECT r.key, r.label,
           r.product_name AS "productName", r.variant_title AS "variantTitle", r.sku, r.category, r.vendor,
           r.variant_count::int AS "variantCount",
           r.gross::text AS "grossSales", r.discounts::text AS "discounts", r.returns::text AS "returns",
           r.net_sales::text AS "netSales",
           r.units::int AS "unitsSold", r.units_returned::int AS "unitsReturned", r.orders::int AS "orders",
           round(r.refund_rate, 2)::text AS "refundRate",
           (COUNT(*) OVER ())::int AS total
    FROM ranked r
    ORDER BY ${SORT_SQL[q.sort]} ${direction} NULLS LAST, r.key ASC
    LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`;
}

/** Earliest instant covered by a completed full-window orders sync (INITIAL/FULL), if any. */
export async function queryOrdersCoverageStart(db: Db, storeId: string): Promise<Date | null> {
  const rows = await db.$queryRaw<{ start: Date | null }[]>`
    SELECT MIN("windowStart") AS start
    FROM "SyncLog"
    WHERE "storeId" = ${storeId}::uuid AND "entity" = 'ORDERS'
      AND "syncType" IN ('INITIAL', 'FULL') AND "status" = 'SUCCESS'`;
  return rows[0]?.start ?? null;
}
