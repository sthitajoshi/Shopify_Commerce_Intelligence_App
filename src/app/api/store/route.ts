import { ok, requireSession, withApi } from "@/lib/api/handler";
import { UnauthorizedError } from "@/lib/errors";
import { getStoreProfile } from "@/services/store.service";

/** GET /api/store - connected store profile and connection status. Never includes tokens. */
export const GET = withApi(async () => {
  const { storeId } = await requireSession();
  const store = await getStoreProfile(storeId);
  if (!store) throw new UnauthorizedError();
  return ok({
    id: store.id,
    shopDomain: store.shopDomain,
    shopName: store.shopName,
    currency: store.currency,
    timezone: store.timezone,
    status: store.status,
    scopes: store.scopes.split(","),
    installedAt: store.installedAt,
    lastSyncedAt: store.lastSyncedAt,
    syncing: store.syncing,
  });
});
