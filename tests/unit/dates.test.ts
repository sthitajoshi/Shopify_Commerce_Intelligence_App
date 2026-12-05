import { describe, expect, it } from "vitest";
import { startOfStoreDayNDaysAgo } from "@/lib/utils/dates";

describe("startOfStoreDayNDaysAgo", () => {
  it("uses the store-local calendar day, not UTC", () => {
    // 03:00Z on Dec 4 is still Dec 3 (22:00) in New York.
    const start = startOfStoreDayNDaysAgo(new Date("2026-12-04T03:00:00Z"), "America/New_York", 30);
    expect(start.toISOString()).toBe("2026-11-04T05:00:00.000Z"); // Nov 4 00:00 EST
  });

  it("handles DST transitions inside the window", () => {
    // Window crosses the Nov 1 2026 DST end in New York: start day is in EDT (UTC-4).
    const start = startOfStoreDayNDaysAgo(new Date("2026-11-20T12:00:00Z"), "America/New_York", 30);
    expect(start.toISOString()).toBe("2026-10-22T04:00:00.000Z");
  });

  it("works for positive-offset zones", () => {
    const start = startOfStoreDayNDaysAgo(new Date("2026-12-04T20:00:00Z"), "Asia/Kolkata", 1);
    expect(start.toISOString()).toBe("2026-12-04T18:30:00.000Z"); // Dec 5 00:00 IST (already Dec 5 locally)
  });
});
