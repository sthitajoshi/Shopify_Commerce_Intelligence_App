import type { PrismaClient } from "@/generated/prisma/client";
import type { ShopifyGraphQLClient } from "@/lib/shopify/client";
import { ORDERS_COUNT_QUERY, OrdersCountSchema } from "@/lib/shopify/queries";
import { toErrorDetails } from "@/lib/errors";
import { money, sumMoney, toDecimalString } from "@/lib/utils/money";
import { shopifySearchTimestamp } from "@/lib/utils/dates";
import { netSales } from "@/lib/metrics/calculations";
import { queryCatalog, queryDailySeries, queryKpiTotals, type KpiTotalsRow, type Scope } from "@/lib/metrics/queries";
import { localDayStartUtc, addDays, type DateRange } from "@/lib/metrics/range";

/**
 * Reconciliation: proves that the numbers on the dashboard are what the data says, by computing
 * them a second time through independent paths and comparing EXACTLY (decimals, no tolerance):
 *
 *  1. KPI SQL  vs  a TypeScript recomputation from raw rows (different date-bucketing code:
 *     date-fns-tz instead of Postgres `AT TIME ZONE`, decimal.js instead of SQL SUM).
 *  2. KPI SQL  vs  Σ daily trend rows.
 *  3. KPI SQL  vs  Σ catalog rows (category grain).
 *  4. Our order count  vs  Shopify's own `ordersCount` for the same instants (sync completeness).
 *  5. Data-quality observations that explain expected differences with Shopify reports.
 */
type Db = Pick<PrismaClient, "$queryRaw" | "orderItem" | "order" | "refundItem" | "refund">;

export type CheckStatus = "PASS" | "FAIL" | "WARN" | "INFO" | "SKIPPED";

export interface Check {
  id: string;
  title: string;
  status: CheckStatus;
  expected?: Record<string, string | number>;
  actual?: Record<string, string | number>;
  details?: string;
  samples?: string[];
}

/** Shopify's read_orders scope only exposes the last 60 days of orders. */
export const SOURCE_HISTORY_DAYS = 60;
const SAMPLE_LIMIT = 10;
const COMPARED = ["grossSales", "discounts", "returns", "orders", "unitsSold", "unitsReturned"] as const;
type Compared = Record<(typeof COMPARED)[number], string | number>;

function normalize(t: Compared): Compared {
  return {
    grossSales: toDecimalString(money(t.grossSales)),
    discounts: toDecimalString(money(t.discounts)),
    returns: toDecimalString(money(t.returns)),
    orders: Number(t.orders),
    unitsSold: Number(t.unitsSold),
    unitsReturned: Number(t.unitsReturned),
  };
}

function compareCheck(id: string, title: string, expected: Compared, actual: Compared): Check {
  const e = normalize(expected);
  const a = normalize(actual);
  const diffs = COMPARED.filter((k) => e[k] !== a[k]);
  return {
    id,
    title,
    status: diffs.length === 0 ? "PASS" : "FAIL",
    expected: e,
    actual: a,
    details: diffs.length === 0 ? undefined : `Mismatch in: ${diffs.join(", ")}`,
  };
}

/** UTC instants for an inclusive store-local range, computed in TypeScript (independent of SQL). */
export function utcBounds(range: DateRange, timezone: string) {
  return { start: localDayStartUtc(range.from, timezone), end: localDayStartUtc(addDays(range.to, 1), timezone) };
}

async function recomputeFromRawRows(db: Db, scope: Scope, range: DateRange): Promise<Compared> {
  const { start, end } = utcBounds(range, scope.timezone);
  const orderWhere = { storeId: scope.storeId, isTest: false, orderDate: { gte: start, lt: end } };
  const [items, orders, refundItems] = await Promise.all([
    db.orderItem.findMany({
      where: { storeId: scope.storeId, order: orderWhere },
      select: { grossSales: true, discount: true, quantity: true },
    }),
    db.order.count({ where: orderWhere }),
    db.refundItem.findMany({
      where: { storeId: scope.storeId, refundDate: { gte: start, lt: end }, order: { isTest: false } },
      select: { refundAmount: true, refundQuantity: true },
    }),
  ]);
  return {
    grossSales: toDecimalString(sumMoney(items.map((i) => i.grossSales.toString()))),
    discounts: toDecimalString(sumMoney(items.map((i) => i.discount.toString()))),
    returns: toDecimalString(sumMoney(refundItems.map((r) => r.refundAmount.toString()))),
    orders,
    unitsSold: items.reduce((n, i) => n + i.quantity, 0),
    unitsReturned: refundItems.reduce((n, r) => n + r.refundQuantity, 0),
  };
}

function sumRows(rows: Compared[]): Compared {
  return {
    grossSales: toDecimalString(sumMoney(rows.map((r) => String(r.grossSales)))),
    discounts: toDecimalString(sumMoney(rows.map((r) => String(r.discounts)))),
    returns: toDecimalString(sumMoney(rows.map((r) => String(r.returns)))),
    orders: rows.reduce((n, r) => n + Number(r.orders), 0),
    unitsSold: rows.reduce((n, r) => n + Number(r.unitsSold), 0),
    unitsReturned: rows.reduce((n, r) => n + Number(r.unitsReturned), 0),
  };
}

async function discountHeaderCheck(db: Db, scope: Scope, range: DateRange): Promise<Check> {
  const { start, end } = utcBounds(range, scope.timezone);
  const orders = await db.order.findMany({
    where: { storeId: scope.storeId, isTest: false, orderDate: { gte: start, lt: end } },
    select: { orderNumber: true, totalDiscount: true, items: { select: { discount: true } } },
  });
  const mismatched = orders.filter(
    (o) => !money(o.totalDiscount.toString()).equals(sumMoney(o.items.map((i) => i.discount.toString()))),
  );
  return {
    id: "order-discount-header",
    title: "Order discount header equals the sum of line discount allocations",
    status: mismatched.length === 0 ? "PASS" : "WARN",
    actual: { ordersChecked: orders.length, mismatched: mismatched.length },
    details:
      mismatched.length === 0
        ? undefined
        : "Header totals also include shipping discounts; metrics use line allocations only, so these orders " +
          "differ from Shopify's order-level discount by their shipping discount.",
    samples: mismatched.slice(0, SAMPLE_LIMIT).map((o) => o.orderNumber),
  };
}

async function refundCompositionCheck(db: Db, scope: Scope, range: DateRange): Promise<Check> {
  const { start, end } = utcBounds(range, scope.timezone);
  const refunds = await db.refund.findMany({
    where: { storeId: scope.storeId, refundDate: { gte: start, lt: end }, order: { isTest: false } },
    select: {
      externalRefundId: true,
      totalRefunded: true,
      shippingRefunded: true,
      adjustmentsAmount: true,
      items: { select: { refundAmount: true, refundTax: true } },
    },
  });
  const differing = refunds.filter((r) => {
    const components = sumMoney(r.items.flatMap((i) => [i.refundAmount.toString(), i.refundTax.toString()]))
      .plus(money(r.shippingRefunded.toString()))
      .plus(money(r.adjustmentsAmount.toString()));
    return !components.equals(money(r.totalRefunded.toString()));
  });
  return {
    id: "refund-composition",
    title: "Money refunded equals merchandise + tax + shipping + adjustments",
    status: "INFO",
    actual: { refundsChecked: refunds.length, differing: differing.length },
    details:
      "Differences are expected for refunds that returned items without moving money, restocking fees and " +
      "shipping-tax refunds. They do not affect Returns, which uses refund line subtotals.",
    samples: differing.slice(0, SAMPLE_LIMIT).map((r) => `Refund ${r.externalRefundId}`),
  };
}

async function unlinkedItemsCheck(db: Db, scope: Scope, range: DateRange): Promise<Check> {
  const { start, end } = utcBounds(range, scope.timezone);
  const unlinked = await db.orderItem.count({
    where: { storeId: scope.storeId, productId: null, order: { isTest: false, orderDate: { gte: start, lt: end } } },
  });
  return {
    id: "unlinked-order-items",
    title: "Order lines linked to a catalog variant",
    status: unlinked === 0 ? "PASS" : "INFO",
    actual: { unlinkedLines: unlinked },
    details:
      unlinked === 0
        ? undefined
        : "Custom items or deleted variants. They are included in every total under their own name and " +
          "category 'Uncategorized'.",
  };
}

async function sourceOrderCountCheck(
  db: Db,
  scope: Scope,
  range: DateRange,
  client: ShopifyGraphQLClient | null,
  now: Date,
): Promise<Check> {
  const base = {
    id: "source-order-count",
    title: "Orders stored for the period equal Shopify's order count (including test orders)",
  };
  if (!client) return { ...base, status: "SKIPPED", details: "Source check not requested." };
  const { start, end } = utcBounds(range, scope.timezone);
  if (start.getTime() < now.getTime() - SOURCE_HISTORY_DAYS * 86_400_000) {
    return {
      ...base,
      status: "SKIPPED",
      details: `The read_orders scope only exposes the last ${SOURCE_HISTORY_DAYS} days of orders.`,
    };
  }
  const query = `processed_at:>=${shopifySearchTimestamp(start)} processed_at:<${shopifySearchTimestamp(end)}`;
  const ours = await db.order.count({ where: { storeId: scope.storeId, orderDate: { gte: start, lt: end } } });
  try {
    const { ordersCount } = await client.request(ORDERS_COUNT_QUERY, { query }, OrdersCountSchema);
    const equal = ordersCount.precision === "EXACT" && ordersCount.count === ours;
    return {
      ...base,
      status: equal ? "PASS" : "FAIL",
      expected: { shopifyOrders: ordersCount.count, precision: ordersCount.precision },
      actual: { storedOrders: ours },
      details: equal
        ? undefined
        : "Stored orders differ from Shopify. Run a sync (or a full re-sync) and reconcile again; a running " +
          "sync or orders placed during the check can also cause a temporary difference.",
    };
  } catch (err) {
    const e = toErrorDetails(err);
    return { ...base, status: "WARN", actual: { storedOrders: ours }, details: `Shopify count unavailable: ${e.code}` };
  }
}

export interface ReconciliationReport {
  status: "PASS" | "WARN" | "FAIL";
  checks: Check[];
  totals: Compared & { netSales: string };
}

export async function reconcile(
  db: Db,
  scope: Scope,
  range: DateRange,
  opts: { client: ShopifyGraphQLClient | null; now?: Date },
): Promise<ReconciliationReport> {
  const now = opts.now ?? new Date();
  const [kpiRow, raw, daily, categories] = await Promise.all([
    queryKpiTotals(db, scope, range),
    recomputeFromRawRows(db, scope, range),
    queryDailySeries(db, scope, range),
    queryCatalog(db, scope, range, {
      grain: "category",
      sort: "name",
      direction: "asc",
      page: 1,
      pageSize: 10_000,
    }),
  ]);
  const kpis: Compared = pickCompared(kpiRow);

  // Orders are not additive across categories (one order can span several), so compare the
  // additive measures only for the catalog check.
  const catalogTotals = sumRows(categories.map((c) => ({ ...c, orders: 0 })));
  const checks: Check[] = [
    compareCheck("kpi-vs-raw-rows", "Dashboard KPIs equal an independent recomputation from raw rows", raw, kpis),
    compareCheck("kpi-vs-daily-trend", "Dashboard KPIs equal the sum of the daily trend", sumRows(daily), kpis),
    compareCheck(
      "kpi-vs-catalog",
      "Dashboard KPIs equal the sum of all category rows (orders excluded)",
      catalogTotals,
      {
        ...kpis,
        orders: 0,
      },
    ),
    await sourceOrderCountCheck(db, scope, range, opts.client, now),
    await discountHeaderCheck(db, scope, range),
    await refundCompositionCheck(db, scope, range),
    await unlinkedItemsCheck(db, scope, range),
  ];
  const status = checks.some((c) => c.status === "FAIL")
    ? "FAIL"
    : checks.some((c) => c.status === "WARN")
      ? "WARN"
      : "PASS";
  return { status, checks, totals: { ...normalize(kpis), netSales: toDecimalString(netSales(kpiRow)) } };
}

function pickCompared(row: KpiTotalsRow): Compared {
  return {
    grossSales: row.grossSales,
    discounts: row.discounts,
    returns: row.returns,
    orders: row.orders,
    unitsSold: row.unitsSold,
    unitsReturned: row.unitsReturned,
  };
}
