import type { NextRequest } from "next/server";
import { ok, requireSession, withApi } from "@/lib/api/handler";
import { RangeQuerySchema, searchParamsObject } from "@/lib/api/schemas";
import { getTrends } from "@/services/analytics.service";

/** GET /api/dashboard/trends?from&to - one row per store-local day (returns on refund date). */
export const GET = withApi(async (request: NextRequest) => {
  const { storeId } = await requireSession();
  const query = RangeQuerySchema.parse(searchParamsObject(request.nextUrl.searchParams));
  return ok(await getTrends(storeId, query));
});
