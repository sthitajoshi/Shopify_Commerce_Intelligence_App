import "server-only";
import { SyncEntity } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db/client";
import { env } from "@/lib/env";
import { AppError, ShopifyAuthError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { decrypt, encrypt } from "@/lib/security/encryption";
import { ShopifyGraphQLClient } from "@/lib/shopify/client";
import { refreshAccessToken, type TokenSet } from "@/lib/shopify/oauth";
import { SHOP_QUERY, ShopInfoSchema, type ShopInfoDTO } from "@/lib/shopify/queries";

/** Refresh when the access token has less than this left, so a sync never starts with a dying token. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * Persists a newly authorized store (install or re-install). Tokens are encrypted before they
 * reach Prisma; plaintext never touches the database or logs.
 */
export async function upsertConnectedStore(shop: string, tokens: TokenSet, info: ShopInfoDTO) {
  const key = env().TOKEN_ENCRYPTION_KEY;
  const data = {
    shopName: info.name,
    encryptedAccessToken: encrypt(tokens.accessToken, key),
    accessTokenExpiresAt: tokens.accessTokenExpiresAt,
    encryptedRefreshToken: tokens.refreshToken ? encrypt(tokens.refreshToken, key) : null,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
    scopes: tokens.scopes.join(","),
    currency: info.currencyCode,
    timezone: info.ianaTimezone,
    status: "ACTIVE" as const,
  };
  return prisma.store.upsert({
    where: { shopDomain: shop },
    create: { shopDomain: shop, ...data },
    update: data,
    select: { id: true, shopDomain: true },
  });
}

/** Fetches shop metadata using a just-issued token (before the store row exists). */
export async function fetchShopInfo(shop: string, accessToken: string): Promise<ShopInfoDTO> {
  const client = new ShopifyGraphQLClient({
    shop,
    apiVersion: env().SHOPIFY_API_VERSION,
    getAccessToken: async () => accessToken,
  });
  const data = await client.request(SHOP_QUERY, {}, ShopInfoSchema);
  return data.shop;
}

/**
 * Returns a usable access token for the store, refreshing it if it is about to expire.
 *
 * Concurrency: Shopify warns that two workers refreshing the same store concurrently can leave one
 * holding a replaced token. We serialize refreshes per store with a transaction-scoped Postgres
 * advisory lock, re-read the row inside the lock (another worker may have refreshed already), and
 * persist the rotated access+refresh pair atomically.
 */
export async function getValidAccessToken(storeId: string, opts: { forceRefresh?: boolean } = {}): Promise<string> {
  const key = env().TOKEN_ENCRYPTION_KEY;

  const current = await prisma.store.findUniqueOrThrow({ where: { id: storeId } });
  if (current.status !== "ACTIVE") {
    throw new AppError("STORE_REAUTH_REQUIRED", "Store must be reconnected", { status: 401 });
  }
  if (!opts.forceRefresh && !needsRefresh(current.accessTokenExpiresAt)) {
    return decrypt(current.encryptedAccessToken, key);
  }

  try {
    return await refreshUnderLock(storeId, current.updatedAt, opts.forceRefresh ?? false);
  } catch (error) {
    // Terminal auth failures: mark the store outside the (rolled back) transaction so the UI can
    // prompt the merchant to reconnect.
    if (
      error instanceof ShopifyAuthError &&
      (error.code === "TOKEN_REJECTED" || error.code === "STORE_REAUTH_REQUIRED")
    ) {
      await prisma.store.update({ where: { id: storeId }, data: { status: "REAUTH_REQUIRED" } });
      logger.warn({ storeId, code: error.code }, "store requires re-authentication");
    }
    throw error;
  }
}

async function refreshUnderLock(storeId: string, seenUpdatedAt: Date, forceRefresh: boolean): Promise<string> {
  const { TOKEN_ENCRYPTION_KEY: key, SHOPIFY_API_KEY, SHOPIFY_API_SECRET } = env();
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"token-refresh:" + storeId}))`;
      const store = await tx.store.findUniqueOrThrow({ where: { id: storeId } });

      // Another worker refreshed while we waited for the lock.
      if (store.updatedAt > seenUpdatedAt && !needsRefresh(store.accessTokenExpiresAt)) {
        return decrypt(store.encryptedAccessToken, key);
      }
      if (!store.encryptedRefreshToken) {
        // Non-expiring legacy token: nothing to refresh. A 401 then means the app was uninstalled/revoked.
        if (forceRefresh) {
          throw new ShopifyAuthError("STORE_REAUTH_REQUIRED", "Access token rejected; store must be reconnected");
        }
        return decrypt(store.encryptedAccessToken, key);
      }

      const tokens = await refreshAccessToken({
        shop: store.shopDomain,
        refreshToken: decrypt(store.encryptedRefreshToken, key),
        apiKey: SHOPIFY_API_KEY,
        apiSecret: SHOPIFY_API_SECRET,
      });
      await tx.store.update({
        where: { id: storeId },
        data: {
          encryptedAccessToken: encrypt(tokens.accessToken, key),
          accessTokenExpiresAt: tokens.accessTokenExpiresAt,
          encryptedRefreshToken: tokens.refreshToken ? encrypt(tokens.refreshToken, key) : store.encryptedRefreshToken,
          refreshTokenExpiresAt: tokens.refreshTokenExpiresAt ?? store.refreshTokenExpiresAt,
        },
      });
      logger.info({ storeId }, "shopify access token refreshed");
      return tokens.accessToken;
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
}

function needsRefresh(expiresAt: Date | null): boolean {
  return expiresAt !== null && expiresAt.getTime() - Date.now() < REFRESH_MARGIN_MS;
}

export async function createShopifyClientForStore(storeId: string): Promise<ShopifyGraphQLClient> {
  const store = await prisma.store.findUniqueOrThrow({ where: { id: storeId }, select: { shopDomain: true } });
  return new ShopifyGraphQLClient({
    shop: store.shopDomain,
    apiVersion: env().SHOPIFY_API_VERSION,
    getAccessToken: (o) => getValidAccessToken(storeId, o),
  });
}

/** Public, token-free view of a store for the UI. */
export async function getStoreProfile(storeId: string) {
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: {
      id: true,
      shopDomain: true,
      shopName: true,
      currency: true,
      timezone: true,
      status: true,
      scopes: true,
      installedAt: true,
      syncStates: { select: { entity: true, lastSuccessfulSyncAt: true, lockUntil: true } },
    },
  });
  if (!store) return null;
  const { syncStates, ...rest } = store;
  // Same rule as GET /api/sync/status: data is only as fresh as the least recently synced entity,
  // and there is no freshness at all until every entity has completed a sync.
  const synced = Object.values(SyncEntity).map(
    (entity) => syncStates.find((s) => s.entity === entity)?.lastSuccessfulSyncAt ?? null,
  );
  const lastSyncedAt = synced.every((d): d is Date => d !== null)
    ? synced.reduce((a, b) => (a.getTime() <= b.getTime() ? a : b))
    : null;
  const syncing = syncStates.some((s) => s.lockUntil !== null && s.lockUntil > new Date());
  return { ...rest, lastSyncedAt, syncing };
}
