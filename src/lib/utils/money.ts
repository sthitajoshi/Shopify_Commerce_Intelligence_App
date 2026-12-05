import Decimal from "decimal.js";

/**
 * Exact decimal arithmetic for money. Values travel through the pipeline as canonical decimal
 * STRINGS (e.g. "19.9900") and are only ever combined with decimal.js or in SQL NUMERIC.
 * JavaScript `number` is never used for money.
 */
export type DecimalString = string;

const MONEY_SCALE = 4; // matches NUMERIC(18,4)

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export function money(value: string | number | Decimal | null | undefined): Decimal {
  if (value === null || value === undefined || value === "") return new Decimal(0);
  return new Decimal(value);
}

export function toDecimalString(value: Decimal): DecimalString {
  return value.toFixed(MONEY_SCALE);
}

export function sumMoney(values: (string | Decimal | null | undefined)[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(money(v)), new Decimal(0));
}

export function isDecimalString(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value);
}
