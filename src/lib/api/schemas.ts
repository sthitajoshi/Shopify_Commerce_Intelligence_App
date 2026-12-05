import { z } from "zod";
import { CATALOG_GRAINS, CATALOG_SORTS } from "@/lib/metrics/queries";

/**
 * Query-string schemas shared by the analytics routes. Dates are store-local calendar dates;
 * full validation (real dates, order, max length, not in the future) happens in resolveRange,
 * which knows the store's timezone.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

export const RangeQuerySchema = z.object({ from: isoDate.optional(), to: isoDate.optional() }).strict();

export const CatalogQuerySchema = RangeQuerySchema.extend({
  grain: z.enum(CATALOG_GRAINS).default("product"),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(CATALOG_SORTS).default("netSales"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
}).strict();

export const ReconciliationQuerySchema = RangeQuerySchema.extend({
  source: z.enum(["0", "1"]).default("1"),
}).strict();

export function searchParamsObject(params: URLSearchParams): Record<string, string> {
  return Object.fromEntries(params);
}
