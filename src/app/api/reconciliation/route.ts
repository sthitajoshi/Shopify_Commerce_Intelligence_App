import type { NextRequest } from "next/server";
import { ok, requireSession, withApi } from "@/lib/api/handler";
import { ReconciliationQuerySchema, searchParamsObject } from "@/lib/api/schemas";
import { getReconciliation } from "@/services/reconciliation.service";

/**
 * GET /api/reconciliation?from&to&source=0|1
 * Re-derives the period's metrics through independent paths and (source=1, default) compares the
 * stored order count with Shopify's own count.
 */
export const GET = withApi(async (request: NextRequest) => {
  const { storeId } = await requireSession();
  const { source, ...range } = ReconciliationQuerySchema.parse(searchParamsObject(request.nextUrl.searchParams));
  return ok(await getReconciliation(storeId, { ...range, includeSource: source === "1" }));
});
