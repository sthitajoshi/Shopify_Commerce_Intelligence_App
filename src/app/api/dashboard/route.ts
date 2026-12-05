import type { NextRequest } from "next/server";
import { ok, requireSession, withApi } from "@/lib/api/handler";
import { RangeQuerySchema, searchParamsObject } from "@/lib/api/schemas";
import { getDashboard } from "@/services/analytics.service";

/** GET /api/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD - KPIs plus previous-period comparison. */
export const GET = withApi(async (request: NextRequest) => {
  const { storeId } = await requireSession();
  const query = RangeQuerySchema.parse(searchParamsObject(request.nextUrl.searchParams));
  return ok(await getDashboard(storeId, query));
});
