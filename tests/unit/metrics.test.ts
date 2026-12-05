import { describe, expect, it } from "vitest";
import { averageOrderValue, derive, netSales, percentChange, refundRate } from "@/lib/metrics/calculations";
import { addDays, localDayStartUtc, resolveRange, storeToday } from "@/lib/metrics/range";
import { isAuthorizedCronRequest } from "@/lib/security/cron";

describe("metric formulas", () => {
  const totals = {
    grossSales: "95.0000",
    discounts: "5.5000",
    returns: "38.0000",
    orders: 3,
    unitsSold: 6,
    unitsReturned: 2,
  };

  it("net sales = gross - discounts - returns (exact decimals)", () => {
    expect(netSales(totals).toFixed(4)).toBe("51.5000");
    expect(netSales({ grossSales: "0.1", discounts: "0.2", returns: "0" }).toFixed(4)).toBe("-0.1000");
  });

  it("AOV = (gross - discounts) / orders, null without orders", () => {
    expect(averageOrderValue(totals)!.toFixed(4)).toBe("29.8333");
    expect(averageOrderValue({ ...totals, orders: 0 })).toBeNull();
  });

  it("refund rate = returns / gross x 100, null without gross sales", () => {
    expect(refundRate(totals)!.toFixed(2)).toBe("40.00");
    expect(refundRate({ grossSales: "0", returns: "10" })).toBeNull();
  });

  it("derive bundles the formulas with fixed scales", () => {
    expect(derive(totals)).toEqual({
      netSales: "51.5000",
      averageOrderValue: "29.8333",
      refundRate: "40.00",
      netUnits: 4,
    });
  });

  it("percent change is undefined from a zero base and uses the absolute base", () => {
    expect(percentChange("95", "20")).toBe("375.00");
    expect(percentChange("5", "0")).toBeNull();
    expect(percentChange("-5", "-10")).toBe("50.00");
  });
});

describe("date ranges", () => {
  const tz = "America/New_York";

  it("uses the store's calendar day for 'today'", () => {
    // 03:00Z on Dec 4 is still Dec 3 in New York.
    expect(storeToday(new Date("2026-12-04T03:00:00Z"), tz)).toBe("2026-12-03");
    expect(storeToday(new Date("2026-12-04T03:00:00Z"), "Asia/Kolkata")).toBe("2026-12-04");
  });

  it("defaults to the last 30 store-local days including today, with an equal previous period", () => {
    const r = resolveRange({}, tz, new Date("2026-12-04T15:00:00Z"));
    expect(r).toMatchObject({ from: "2026-11-05", to: "2026-12-04", days: 30 });
    expect(r.previous).toEqual({ from: "2026-10-06", to: "2026-11-04", days: 30 });
  });

  it("converts local day starts to UTC across DST", () => {
    expect(localDayStartUtc("2026-12-01", tz).toISOString()).toBe("2026-12-01T05:00:00.000Z"); // EST
    expect(localDayStartUtc("2026-07-01", tz).toISOString()).toBe("2026-07-01T04:00:00.000Z"); // EDT
    // 2026-11-01 is the 25-hour fall-back day in New York.
    expect(localDayStartUtc("2026-11-02", tz).getTime() - localDayStartUtc("2026-11-01", tz).getTime()).toBe(
      25 * 3_600_000,
    );
  });

  it("rejects invalid, inverted, future and oversized ranges", () => {
    const now = new Date("2026-12-04T15:00:00Z");
    expect(() => resolveRange({ from: "2026-02-30", to: "2026-03-01" }, tz, now)).toThrow(/Invalid date/);
    expect(() => resolveRange({ from: "2026-12-03", to: "2026-12-01" }, tz, now)).toThrow(/on or before/);
    expect(() => resolveRange({ to: "2026-12-05" }, tz, now)).toThrow(/future/);
    expect(() => resolveRange({ from: "2025-01-01", to: "2026-12-01" }, tz, now)).toThrow(/366/);
    expect(resolveRange({ from: "2025-12-01", to: "2026-12-01" }, tz, now).days).toBe(366);
  });

  it("adds days across month and leap boundaries", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("cron authorization", () => {
  const secret = "s3cret-value-for-cron-tests";
  it("accepts only the exact bearer secret", () => {
    expect(isAuthorizedCronRequest(`Bearer ${secret}`, secret)).toBe(true);
    expect(isAuthorizedCronRequest(`Bearer ${secret}x`, secret)).toBe(false);
    expect(isAuthorizedCronRequest(secret, secret)).toBe(false);
    expect(isAuthorizedCronRequest(`Basic ${secret}`, secret)).toBe(false);
    expect(isAuthorizedCronRequest(null, secret)).toBe(false);
    expect(isAuthorizedCronRequest("Bearer ", secret)).toBe(false);
    expect(isAuthorizedCronRequest("Bearer x", "")).toBe(false);
  });
});
