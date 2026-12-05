import type { Prisma, SyncEntity, SyncType } from "@/generated/prisma/client";
import type { ShopifyGraphQLClient } from "@/lib/shopify/client";
import { fetchOrdersPage, fetchProductsPage } from "@/lib/shopify/pagination";
import { linkOrderItemsToProducts, persistOrderBundles, persistProducts } from "@/lib/sync/persist";
import { mapOrder } from "@/lib/transform/order.mapper";
import { mapProduct } from "@/lib/transform/product.mapper";
import { shopifySearchTimestamp, startOfStoreDayNDaysAgo } from "@/lib/utils/dates";
import type { OrderBundle, ProductRecord, UpsertCounts } from "@/types/domain";

/**
 * An EntitySource adapts one synchronized entity to the generic orchestrator:
 * how to build the Shopify search filter for a window, fetch+map one page, and persist it.
 * Fetch (I/O) and map (pure) happen OUTSIDE the DB transaction; only persistence runs inside it,
 * which keeps transactions short.
 */
export const INITIAL_ORDER_DAYS = 30;

export interface PageResult<R> {
  records: R;
  sourceCount: number; // top-level source records on this page (products / orders)
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface PersistOutcome {
  primary: UpsertCounts;
  stats: Record<string, UpsertCounts>;
}

export interface EntitySource<R> {
  entity: SyncEntity;
  initialWindowStart(store: { timezone: string }, now: Date): Date | null;
  buildQuery(type: SyncType, windowStart: Date | null): string | null;
  fetchPage(client: ShopifyGraphQLClient, args: { after: string | null; query: string | null }): Promise<PageResult<R>>;
  persist(tx: Prisma.TransactionClient, storeId: string, records: R, force: boolean): Promise<PersistOutcome>;
  afterComplete?(tx: Prisma.TransactionClient, storeId: string): Promise<void>;
}

export const productsSource: EntitySource<ProductRecord[]> = {
  entity: "PRODUCTS",
  // The whole catalog is synced initially (zero-sale products must appear in catalog analytics).
  initialWindowStart: () => null,
  buildQuery: (type, windowStart) =>
    type === "INCREMENTAL" && windowStart ? `updated_at:>=${shopifySearchTimestamp(windowStart)}` : null,
  async fetchPage(client, args) {
    const page = await fetchProductsPage(client, args);
    return {
      records: page.nodes.flatMap(mapProduct),
      sourceCount: page.nodes.length,
      hasNextPage: page.pageInfo.hasNextPage,
      endCursor: page.pageInfo.endCursor,
    };
  },
  async persist(tx, storeId, records, force) {
    const { variants } = await persistProducts(tx, storeId, records, force);
    return { primary: variants, stats: { variants } };
  },
  async afterComplete(tx, storeId) {
    await linkOrderItemsToProducts(tx, storeId);
  },
};

export const ordersSource: EntitySource<OrderBundle[]> = {
  entity: "ORDERS",
  initialWindowStart: (store, now) => startOfStoreDayNDaysAgo(now, store.timezone, INITIAL_ORDER_DAYS),
  buildQuery: (type, windowStart) => {
    if (!windowStart) return null;
    // Initial/full: orders PLACED in the window. Incremental: anything CHANGED since the cursor,
    // which includes refunds/cancellations on older orders (they bump order.updatedAt).
    const field = type === "INCREMENTAL" ? "updated_at" : "processed_at";
    return `${field}:>=${shopifySearchTimestamp(windowStart)}`;
  },
  async fetchPage(client, args) {
    const page = await fetchOrdersPage(client, args);
    return {
      records: page.nodes.map(mapOrder),
      sourceCount: page.nodes.length,
      hasNextPage: page.pageInfo.hasNextPage,
      endCursor: page.pageInfo.endCursor,
    };
  },
  async persist(tx, storeId, records, force) {
    const r = await persistOrderBundles(tx, storeId, records, force);
    return { primary: r.orders, stats: { orderItems: r.orderItems, refunds: r.refunds, refundItems: r.refundItems } };
  },
};

export const SOURCES = [productsSource, ordersSource] as const; // order matters: catalog before orders
