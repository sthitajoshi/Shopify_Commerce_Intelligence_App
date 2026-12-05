import Decimal from "decimal.js";
import { money, toDecimalString, type DecimalString } from "@/lib/utils/money";

/**
 * Derived metric formulas. Pure functions over exact decimals, shared by the dashboard, trends,
 * catalog and reconciliation so that every screen uses the same definition (docs/METRICS.md).
 */

/** Additive totals as produced by SQL (money as decimal strings, counts as integers). */
export interface BaseTotals {
  grossSales: DecimalString;
  discounts: DecimalString;
  returns: DecimalString;
  orders: number;
  unitsSold: number;
  unitsReturned: number;
}

export interface DerivedMetrics {
  netSales: DecimalString;
  averageOrderValue: DecimalString | null;
  refundRate: string | null; // percent, 2 dp
  netUnits: number;
}

const PERCENT_SCALE = 2;

/** Net sales = Gross sales − Discounts − Returns. */
export function netSales(t: Pick<BaseTotals, "grossSales" | "discounts" | "returns">): Decimal {
  return money(t.grossSales).minus(money(t.discounts)).minus(money(t.returns));
}

/** AOV = (Gross sales − Discounts) / Orders. Undefined (null) when there are no orders. */
export function averageOrderValue(t: Pick<BaseTotals, "grossSales" | "discounts" | "orders">): Decimal | null {
  if (t.orders === 0) return null;
  return money(t.grossSales).minus(money(t.discounts)).dividedBy(t.orders);
}

/** Refund rate (value) = Returns / Gross sales × 100. Undefined (null) when gross sales is 0. */
export function refundRate(t: Pick<BaseTotals, "grossSales" | "returns">): Decimal | null {
  const gross = money(t.grossSales);
  if (gross.isZero()) return null;
  return money(t.returns).dividedBy(gross).times(100);
}

export function derive(t: BaseTotals): DerivedMetrics {
  const aov = averageOrderValue(t);
  const rate = refundRate(t);
  return {
    netSales: toDecimalString(netSales(t)),
    averageOrderValue: aov ? toDecimalString(aov) : null,
    refundRate: rate ? rate.toFixed(PERCENT_SCALE) : null,
    netUnits: t.unitsSold - t.unitsReturned,
  };
}

/** Period-over-period change in percent; null when the previous value is zero (undefined growth). */
export function percentChange(current: string | number, previous: string | number): string | null {
  const prev = new Decimal(previous);
  if (prev.isZero()) return null;
  return new Decimal(current).minus(prev).dividedBy(prev.abs()).times(100).toFixed(PERCENT_SCALE);
}
