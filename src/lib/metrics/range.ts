import { TZDate } from "@date-fns/tz";
import { ValidationError } from "@/lib/errors";

/**
 * Reporting date ranges.
 *
 * A range is two inclusive STORE-LOCAL calendar dates ("YYYY-MM-DD"). They are converted to UTC
 * instants only at the edges (SQL: `date::timestamp AT TIME ZONE tz`; TS: `localDayStartUtc`), so a
 * day is always the merchant's day, including across DST changes (23- or 25-hour days).
 */
export const DEFAULT_RANGE_DAYS = 30;
export const MAX_RANGE_DAYS = 366;

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface DateRange {
  from: string; // inclusive, store-local
  to: string; // inclusive, store-local
  days: number;
}

export interface ResolvedRange extends DateRange {
  previous: DateRange; // the same number of days immediately before `from`
}

/** Calendar arithmetic on plain dates (UTC midnight is used only as a neutral carrier). */
function toEpochDay(date: string): number {
  if (!ISO_DATE.test(date)) throw new ValidationError(`Invalid date "${date}", expected YYYY-MM-DD`);
  const [y, m, d] = date.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, d);
  // Reject impossible dates such as 2026-02-30 (Date.UTC would roll them over).
  if (new Date(ms).toISOString().slice(0, 10) !== date) throw new ValidationError(`Invalid date "${date}"`);
  return ms / DAY_MS;
}

function fromEpochDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return fromEpochDay(toEpochDay(date) + days);
}

/** Today's date in the store's timezone. */
export function storeToday(now: Date, timezone: string): string {
  const local = new TZDate(now.getTime(), timezone);
  const y = local.getFullYear();
  const m = String(local.getMonth() + 1).padStart(2, "0");
  const d = String(local.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** UTC instant at which the given store-local day starts. */
export function localDayStartUtc(date: string, timezone: string): Date {
  toEpochDay(date); // validates
  const [y, m, d] = date.split("-").map(Number);
  return new Date(new TZDate(y, m - 1, d, timezone).getTime());
}

/**
 * Resolves user input into a validated range plus the comparison period.
 * Defaults to the last 30 store-local days including today. `to` may not be in the future
 * (relative to the store's today) and the range may not exceed 366 days.
 */
export function resolveRange(
  input: { from?: string; to?: string },
  timezone: string,
  now: Date = new Date(),
): ResolvedRange {
  const today = storeToday(now, timezone);
  const to = input.to ?? today;
  const from = input.from ?? addDays(to, -(DEFAULT_RANGE_DAYS - 1));
  const fromDay = toEpochDay(from);
  const toDay = toEpochDay(to);
  if (fromDay > toDay) throw new ValidationError("`from` must be on or before `to`");
  if (toDay > toEpochDay(today)) throw new ValidationError("`to` cannot be in the future");
  const days = toDay - fromDay + 1;
  if (days > MAX_RANGE_DAYS) throw new ValidationError(`Date range cannot exceed ${MAX_RANGE_DAYS} days`);
  const previousTo = addDays(from, -1);
  return {
    from,
    to,
    days,
    previous: { from: addDays(previousTo, -(days - 1)), to: previousTo, days },
  };
}
