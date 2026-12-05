import "server-only";
import type { SyncTrigger } from "@/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { ConflictError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { runStoreSync, type SyncRunResult } from "@/lib/sync/orchestrator";
import { createShopifyClientForStore } from "@/services/store.service";

/**
 * Use-case layer for synchronization: wires real dependencies into the orchestrator and exposes
 * read models for the UI. Route handlers call this; they never touch the orchestrator directly.
 */

export async function assertNoSyncRunning(storeId: string): Promise<void> {
  const running = await prisma.syncState.count({ where: { storeId, lockUntil: { gt: new Date() } } });
  if (running > 0) throw new ConflictError("SYNC_IN_PROGRESS", "A synchronization is already running for this store.");
}

/** Runs a sync and never throws: outcomes (including failures) are recorded in SyncLog. */
export async function runSyncForStore(
  storeId: string,
  opts: { trigger: SyncTrigger; full?: boolean; timeBudgetMs?: number },
): Promise<SyncRunResult | null> {
  try {
    const client = await createShopifyClientForStore(storeId);
    const result = await runStoreSync(storeId, opts, { prisma, client });
    logger.info({ storeId, trigger: opts.trigger, status: result.status }, "sync run finished");
    return result;
  } catch (err) {
    logger.error({ storeId, err }, "sync run crashed before starting");
    return null;
  }
}

/** Per-store outcome of one scheduled tick. */
export interface ScheduledStoreResult {
  storeId: string;
  shopDomain: string;
  status: SyncRunResult["status"] | "CRASHED" | "DEFERRED";
}

/** Minimum time left in a tick for starting another store to be worthwhile. */
const MIN_STORE_BUDGET_MS = 20_000;

/**
 * One scheduled tick (cron). Iterates ACTIVE stores, least recently synced first, so that a long
 * tick that runs out of time cannot starve the same stores every time. Stores not reached before
 * the deadline are reported as DEFERRED and picked up by the next tick; a store whose previous run
 * left a checkpoint simply resumes it (the orchestrator handles that).
 * REAUTH_REQUIRED / UNINSTALLED stores are skipped: syncing them would only produce failures.
 */
export async function runScheduledSync(opts: { budgetMs: number }): Promise<ScheduledStoreResult[]> {
  const deadline = Date.now() + opts.budgetMs;
  const stores = await prisma.store.findMany({
    where: { status: "ACTIVE" },
    select: { id: true, shopDomain: true, syncStates: { select: { lastSuccessfulSyncAt: true } } },
  });
  const oldest = (s: (typeof stores)[number]) =>
    s.syncStates.length === 0 ? 0 : Math.min(...s.syncStates.map((st) => st.lastSuccessfulSyncAt?.getTime() ?? 0));
  stores.sort((a, b) => oldest(a) - oldest(b));

  const results: ScheduledStoreResult[] = [];
  for (const store of stores) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_STORE_BUDGET_MS) {
      results.push({ storeId: store.id, shopDomain: store.shopDomain, status: "DEFERRED" });
      continue;
    }
    const result = await runSyncForStore(store.id, { trigger: "SCHEDULED", timeBudgetMs: remaining });
    results.push({ storeId: store.id, shopDomain: store.shopDomain, status: result?.status ?? "CRASHED" });
  }
  logger.info(
    { stores: results.length, deferred: results.filter((r) => r.status === "DEFERRED").length },
    "scheduled sync tick finished",
  );
  return results;
}

export async function getSyncStatus(storeId: string) {
  const now = new Date();
  const states = await prisma.syncState.findMany({ where: { storeId }, orderBy: { entity: "asc" } });
  const latest = await Promise.all(
    (["PRODUCTS", "ORDERS"] as const).map((entity) =>
      prisma.syncLog.findFirst({ where: { storeId, entity }, orderBy: { startedAt: "desc" } }),
    ),
  );
  const entities = (["PRODUCTS", "ORDERS"] as const).map((entity, idx) => {
    const state = states.find((s) => s.entity === entity);
    const last = latest[idx];
    return {
      entity,
      running: !!state?.lockUntil && state.lockUntil > now,
      hasCheckpoint: !!state?.activeSyncLogId,
      lastSuccessfulSyncAt: state?.lastSuccessfulSyncAt ?? null,
      lastRun: last ? toLogView(last) : null,
    };
  });
  const lastSuccess = entities.map((e) => e.lastSuccessfulSyncAt);
  return {
    running: entities.some((e) => e.running),
    // Data is only as fresh as the least recently synced entity.
    lastSuccessfulSyncAt: lastSuccess.every(Boolean)
      ? new Date(Math.min(...lastSuccess.map((d) => d!.getTime())))
      : null,
    needsContinuation: entities.some((e) => !e.running && e.hasCheckpoint),
    entities,
  };
}

export async function getSyncHistory(storeId: string, page: number, pageSize: number) {
  const [total, rows] = await Promise.all([
    prisma.syncLog.count({ where: { storeId } }),
    prisma.syncLog.findMany({
      where: { storeId },
      orderBy: { startedAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return { total, page, pageSize, items: rows.map(toLogView) };
}

type SyncLogRow = Awaited<ReturnType<typeof prisma.syncLog.findFirstOrThrow>>;

function toLogView(l: SyncLogRow) {
  return {
    id: l.id,
    entity: l.entity,
    syncType: l.syncType,
    trigger: l.trigger,
    status: l.status,
    startedAt: l.startedAt,
    finishedAt: l.finishedAt,
    durationMs: l.durationMs,
    windowStart: l.windowStart,
    windowEnd: l.windowEnd,
    recordsProcessed: l.recordsProcessed,
    recordsInserted: l.recordsInserted,
    recordsUpdated: l.recordsUpdated,
    recordsUnchanged: l.recordsUnchanged,
    pagesProcessed: l.pagesProcessed,
    stats: l.stats,
    error: l.errorDetails,
  };
}
