import type { NextRequest } from "next/server";
import { z } from "zod";
import { ok, requireSession, withApi } from "@/lib/api/handler";
import { getSyncHistory } from "@/services/sync.service";

const QuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/** GET /api/sync/history?page=&pageSize= - paginated SyncLog rows, newest first. */
export const GET = withApi(async (request: NextRequest) => {
  const { storeId } = await requireSession();
  const { page, pageSize } = QuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  return ok(await getSyncHistory(storeId, page, pageSize));
});
