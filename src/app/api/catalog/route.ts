import type { NextRequest } from "next/server";
import { ok, requireSession, withApi } from "@/lib/api/handler";
import { CatalogQuerySchema, searchParamsObject } from "@/lib/api/schemas";
import { getCatalog } from "@/services/analytics.service";

/**
 * GET /api/catalog?grain=product|sku|category&from&to&q&sort&dir&page&pageSize
 * Sort columns and grains are enums mapped to fixed SQL fragments (no injection through ORDER BY).
 */
export const GET = withApi(async (request: NextRequest) => {
  const { storeId } = await requireSession();
  const { q, dir, ...rest } = CatalogQuerySchema.parse(searchParamsObject(request.nextUrl.searchParams));
  return ok(await getCatalog(storeId, { ...rest, search: q, direction: dir }));
});
