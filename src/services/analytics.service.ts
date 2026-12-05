import "server-only";
import Decimal from "decimal.js";
import { prisma } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";
import { derive, netSales, percentChange, type BaseTotals } from "@/lib/metrics/calculations";
import {
  queryCatalog,
  queryDailySeries,
  queryKpiTotals,
  queryOrdersCoverageStart,
  type CatalogQuery,
  type KpiTotalsRow,
  type Scope,
} from "@/lib/metrics/queries";
import { resolveRange, storeToday, type DateRange, type ResolvedRange } from "@/lib/metrics/range";
import { toDecimalString } from "@/lib/utils/money";

/**
 * Analytics use cases: resolve the store's reporting context (timezone, currency, synced history),
 * run the metric SQL and apply the shared formulas. Route handlers and pages call only this.
 */

export interface RangeInput {
  from?: string;
  to?: string;
}

interface StoreContext {
  scope: Scope;
  currency: string;
  /** First store-local date for which orders are completely synced (null: no completed initial sync). */
  coverageFrom: string | null;
  lastSyncedAt: Date | null;
}

async function loadContext(storeId: string): Promise<StoreContext> {
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: { timezone: true, currency: true, syncStates: { select: { lastSuccessfulSyncAt: true } } },
  });
  if (!store) throw new NotFoundError("STORE_NOT_FOUND", "Store not found.");
  const coverageStart = await queryOrdersCoverageStart(prisma, storeId);
  const synced = store.syncStates.map((s) => s.lastSuccessfulSyncAt);
  return {
    scope: { storeId, timezone: store.timezone },
    currency: store.currency.trim(),
    coverageFrom: coverageStart ? storeToday(coverageStart, store.timezone) : null,
    lastSyncedAt:
      synced.length > 0 && synced.every(Boolean) ? new Date(Math.min(...synced.map((d) => d!.getTime()))) : null,
  };
}

/** Whether every day of the range lies inside the completely synced order history. */
function isCovered(range: DateRange, coverageFrom: string | null): boolean {
  return coverageFrom !== null && range.from >= coverageFrom; // ISO dates compare lexicographically
}

function toKpis(row: KpiTotalsRow) {
  const base: BaseTotals = {
    grossSales: row.grossSales,
    discounts: row.discounts,
    returns: row.returns,
    orders: row.orders,
    unitsSold: row.unitsSold,
    unitsReturned: row.unitsReturned,
  };
  const normalize = (v: string) => toDecimalString(new Decimal(v));
  return {
    grossSales: normalize(row.grossSales),
    discounts: normalize(row.discounts),
    returns: normalize(row.returns),
    ...derive(base),
    orders: row.orders,
    unitsSold: row.unitsSold,
    unitsReturned: row.unitsReturned,
    refundedOrders: row.refundedOrders,
    // Reported separately; NOT part of Returns / Net sales.
    refundTax: normalize(row.refundTax),
    shippingRefunded: normalize(row.shippingRefunded),
    adjustments: normalize(row.adjustments),
    totalRefunded: normalize(row.totalRefunded),
  };
}

export type Kpis = ReturnType<typeof toKpis>;

function compare(current: Kpis, previous: Kpis) {
  const change = (k: "grossSales" | "discounts" | "returns" | "netSales" | "orders" | "unitsSold") =>
    percentChange(current[k], previous[k]);
  return {
    grossSales: change("grossSales"),
    discounts: change("discounts"),
    returns: change("returns"),
    netSales: change("netSales"),
    orders: change("orders"),
    unitsSold: change("unitsSold"),
    averageOrderValue:
      current.averageOrderValue && previous.averageOrderValue
        ? percentChange(current.averageOrderValue, previous.averageOrderValue)
        : null,
    // A rate changes in percentage points, not percent.
    refundRatePoints:
      current.refundRate !== null && previous.refundRate !== null
        ? new Decimal(current.refundRate).minus(previous.refundRate).toFixed(2)
        : null,
  };
}

function rangeView(range: DateRange) {
  return { from: range.from, to: range.to, days: range.days };
}

function contextView(ctx: StoreContext, range: DateRange, now: Date) {
  return {
    currency: ctx.currency,
    timezone: ctx.scope.timezone,
    today: storeToday(now, ctx.scope.timezone),
    lastSyncedAt: ctx.lastSyncedAt,
    coverage: { ordersFrom: ctx.coverageFrom, complete: isCovered(range, ctx.coverageFrom) },
  };
}

export async function getDashboard(storeId: string, input: RangeInput, now = new Date()) {
  const ctx = await loadContext(storeId);
  const range: ResolvedRange = resolveRange(input, ctx.scope.timezone, now);
  const comparable = isCovered(range.previous, ctx.coverageFrom);
  const [currentRow, previousRow] = await Promise.all([
    queryKpiTotals(prisma, ctx.scope, range),
    comparable ? queryKpiTotals(prisma, ctx.scope, range.previous) : Promise.resolve(null),
  ]);
  const current = toKpis(currentRow);
  const previous = previousRow ? toKpis(previousRow) : null;
  return {
    ...contextView(ctx, range, now),
    range: rangeView(range),
    previousRange: rangeView(range.previous),
    kpis: current,
    previous,
    changes: previous ? compare(current, previous) : null,
    // Comparing against days we never synced would show fake growth, so we refuse instead.
    comparisonUnavailableReason: comparable ? null : ("OUTSIDE_SYNCED_HISTORY" as const),
  };
}

export async function getTrends(storeId: string, input: RangeInput, now = new Date()) {
  const ctx = await loadContext(storeId);
  const range = resolveRange(input, ctx.scope.timezone, now);
  const rows = await queryDailySeries(prisma, ctx.scope, range);
  return {
    ...contextView(ctx, range, now),
    range: rangeView(range),
    days: rows.map((r) => ({
      date: r.date,
      grossSales: toDecimalString(new Decimal(r.grossSales)),
      discounts: toDecimalString(new Decimal(r.discounts)),
      returns: toDecimalString(new Decimal(r.returns)),
      netSales: toDecimalString(netSales(r)),
      orders: r.orders,
      unitsSold: r.unitsSold,
      unitsReturned: r.unitsReturned,
    })),
  };
}

export async function getCatalog(
  storeId: string,
  input: RangeInput & Omit<CatalogQuery, "page" | "pageSize"> & { page: number; pageSize: number },
  now = new Date(),
) {
  const ctx = await loadContext(storeId);
  const range = resolveRange(input, ctx.scope.timezone, now);
  const rows = await queryCatalog(prisma, ctx.scope, range, input);
  return {
    ...contextView(ctx, range, now),
    range: rangeView(range),
    grain: input.grain,
    page: input.page,
    pageSize: input.pageSize,
    total: rows[0]?.total ?? 0,
    items: rows.map((row) => {
      const { total, ...r } = row;
      void total; // window count, returned once at the top level
      return {
        ...r,
        grossSales: toDecimalString(new Decimal(r.grossSales)),
        discounts: toDecimalString(new Decimal(r.discounts)),
        returns: toDecimalString(new Decimal(r.returns)),
        netSales: toDecimalString(new Decimal(r.netSales)),
      };
    }),
  };
}
