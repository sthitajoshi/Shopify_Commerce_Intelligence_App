import { ok, requireSession, withApi } from "@/lib/api/handler";
import { getSyncStatus } from "@/services/sync.service";

/** GET /api/sync/status - live state per entity; polled by the UI while a sync runs. */
export const GET = withApi(async () => {
  const { storeId } = await requireSession();
  return ok(await getSyncStatus(storeId));
});
