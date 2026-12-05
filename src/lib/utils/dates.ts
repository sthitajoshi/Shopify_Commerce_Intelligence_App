import { TZDate } from "@date-fns/tz";
import { startOfDay, subDays } from "date-fns";

/**
 * Reporting days are defined in the STORE's IANA timezone, not UTC and not the server's zone.
 * "Last N days" = N full store-local calendar days including today.
 *
 * Example: store in America/New_York, now = 2026-12-04T03:00Z (= Dec 3, 22:00 local)
 *   -> window starts 2026-11-04T00:00 local = 2026-11-04T05:00Z.
 */
export function startOfStoreDayNDaysAgo(now: Date, timezone: string, days: number): Date {
  const localNow = new TZDate(now.getTime(), timezone);
  const start = startOfDay(subDays(localNow, days - 1));
  return new Date(start.getTime());
}

/** Shopify search syntax accepts ISO-8601 timestamps; quote them to keep ":" inside the value. */
export function shopifySearchTimestamp(date: Date): string {
  return `'${date.toISOString()}'`;
}

export function isValidTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}
