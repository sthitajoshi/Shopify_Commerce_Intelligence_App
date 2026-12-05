import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import type { PrismaClient, SyncEntity, SyncTrigger, SyncType } from "@/generated/prisma/client";
import { AppError, toErrorDetails } from "@/lib/errors";
import { logger } from "@/lib/logger";
import type { ShopifyGraphQLClient } from "@/lib/shopify/client";
import { acquireLock, ensureSyncState, LOCK_TTL_MS, LockLostError, releaseLock } from "@/lib/sync/lock";
import { SOURCES, type EntitySource } from "@/lib/sync/sources";
import type { UpsertCounts } from "@/types/domain";

/**
 * Sync orchestrator: drives each EntitySource through a resumable, checkpointed, idempotent run.
 *
 *   acquire lease -> decide window (resume | initial | incremental | full)
 *   -> loop pages: fetch+map (outside tx) -> [tx: upsert page + fenced checkpoint + log counters]
 *   -> finalize: [tx: advance cursor to windowEnd, clear checkpoint, SUCCESS]
 *   -> release lease
 *
 * Invariants:
 *  - The success cursor (lastSuccessfulCursor) only advances after the WHOLE window committed.
 *  - Every page commit is atomic with its checkpoint, so a crash resumes from the last committed page.
 *  - Writes are idempotent, so re-reading a page (resume, overlap window) never duplicates data.
 *  - Runs respect a wall-clock budget (serverless limits) and leave a PARTIAL checkpoint behind.
 */
export const INCREMENTAL_OVERLAP_MS = 5 * 60 * 1000;
export const DEFAULT_TIME_BUDGET_MS = 240_000;

export type EntityStatus = "SUCCESS" | "PARTIAL" | "FAILED" | "LOCKED" | "SKIPPED";

export interface EntityOutcome {
  entity: SyncEntity;
  status: EntityStatus;
  syncLogId?: string;
  syncType?: SyncType;
  error?: { code: string; message: string; retryable: boolean };
}

export interface SyncRunResult {
  status: EntityStatus;
  entities: EntityOutcome[];
}

export interface SyncOptions {
  trigger: SyncTrigger;
  full?: boolean;
  timeBudgetMs?: number;
}

export interface SyncDeps {
  prisma: PrismaClient;
  client: ShopifyGraphQLClient;
  sources?: readonly EntitySource<unknown>[];
  now?: () => Date;
}

export async function runStoreSync(storeId: string, opts: SyncOptions, deps: SyncDeps): Promise<SyncRunResult> {
  const now = deps.now ?? (() => new Date());
  const deadline = Date.now() + (opts.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);
  const store = await deps.prisma.store.findUniqueOrThrow({ where: { id: storeId }, select: { timezone: true } });
  const outcomes: EntityOutcome[] = [];

  for (const source of deps.sources ?? (SOURCES as readonly EntitySource<unknown>[])) {
    // Orders depend on the catalog only for product linking (backfilled later), so a failed product
    // sync does not block orders; an exhausted budget does. The first entity always runs so every
    // invocation makes progress (at least one page), even with a tiny budget.
    if (outcomes.length > 0 && Date.now() >= deadline) {
      outcomes.push({ entity: source.entity, status: "SKIPPED" });
      continue;
    }
    outcomes.push(await syncEntity(storeId, store, source, opts, deps, deadline, now));
  }
  return { status: overallStatus(outcomes), entities: outcomes };
}

function overallStatus(outcomes: EntityOutcome[]): EntityStatus {
  const s = outcomes.map((o) => o.status);
  if (s.includes("FAILED")) return "FAILED";
  if (s.includes("PARTIAL") || s.includes("SKIPPED")) return "PARTIAL";
  if (s.every((x) => x === "LOCKED")) return "LOCKED";
  if (s.includes("LOCKED")) return "PARTIAL";
  return "SUCCESS";
}

async function syncEntity<R>(
  storeId: string,
  store: { timezone: string },
  source: EntitySource<R>,
  opts: SyncOptions,
  deps: SyncDeps,
  deadline: number,
  now: () => Date,
): Promise<EntityOutcome> {
  const { prisma } = deps;
  const entity = source.entity;
  const owner = randomUUID();
  const log = logger.child({ storeId, entity, owner });

  await ensureSyncState(prisma, storeId, entity);
  if (!(await acquireLock(prisma, storeId, entity, owner))) {
    log.info("sync skipped: another run holds the lock");
    return { entity, status: "LOCKED" };
  }

  let syncLogId: string | undefined;
  let syncType: SyncType | undefined;
  let runStartedAt: Date | undefined;
  try {
    const state = await prisma.syncState.findUniqueOrThrow({ where: { storeId_entity: { storeId, entity } } });
    const existing = state.activeSyncLogId
      ? await prisma.syncLog.findUnique({ where: { id: state.activeSyncLogId } })
      : null;

    let windowStart: Date | null;
    let windowEnd: Date;
    let pageCursor: string | null;

    if (existing && state.windowEnd && !opts.full) {
      // RESUME an interrupted (PARTIAL / FAILED / crashed RUNNING) run from its last committed page.
      syncLogId = existing.id;
      syncType = existing.syncType;
      runStartedAt = existing.startedAt;
      windowStart = state.windowStart;
      windowEnd = state.windowEnd;
      pageCursor = state.pageCursor;
      await prisma.syncLog.update({
        where: { id: existing.id },
        data: { status: "RUNNING", errorDetails: Prisma.DbNull, finishedAt: null },
      });
      log.info({ syncLogId, pageCursor }, "resuming sync from checkpoint");
    } else {
      if (existing && opts.full) {
        await prisma.syncLog.update({
          where: { id: existing.id },
          data: {
            status: "FAILED",
            finishedAt: now(),
            errorDetails: { code: "SUPERSEDED", message: "Superseded by a full re-sync", retryable: false },
          },
        });
      }
      syncType = opts.full ? "FULL" : state.lastSuccessfulCursor ? "INCREMENTAL" : "INITIAL";
      windowEnd = now();
      windowStart =
        syncType === "INCREMENTAL"
          ? new Date(state.lastSuccessfulCursor!.getTime() - INCREMENTAL_OVERLAP_MS)
          : source.initialWindowStart(store, windowEnd);
      pageCursor = null;
      const created = await prisma.syncLog.create({
        data: { storeId, entity, syncType, trigger: opts.trigger, status: "RUNNING", windowStart, windowEnd },
      });
      syncLogId = created.id;
      runStartedAt = created.startedAt;
      await fencedStateUpdate(prisma, storeId, entity, owner, {
        activeSyncLogId: syncLogId,
        windowStart,
        windowEnd,
        pageCursor: null,
      });
      log.info({ syncLogId, syncType, windowStart, windowEnd }, "sync started");
    }

    const query = source.buildQuery(syncType, windowStart);
    const force = syncType === "FULL";
    let firstPage = true;

    for (;;) {
      if (!firstPage && Date.now() >= deadline) {
        await prisma.syncLog.update({
          where: { id: syncLogId },
          data: { status: "PARTIAL", ...durationFields(runStartedAt, now) },
        });
        log.info({ syncLogId, pageCursor }, "sync paused: time budget exhausted, checkpoint saved");
        return { entity, status: "PARTIAL", syncLogId, syncType };
      }
      firstPage = false;

      const page = await source.fetchPage(deps.client, { after: pageCursor, query });
      const nextCursor = page.endCursor ?? pageCursor;

      await prisma.$transaction(
        async (tx) => {
          const outcome = await source.persist(tx, storeId, page.records, force);
          await fencedStateUpdate(tx, storeId, entity, owner, { pageCursor: nextCursor });
          await addPageToLog(tx, syncLogId!, page.sourceCount, outcome.primary, outcome.stats);
        },
        { timeout: 60_000, maxWait: 10_000 },
      );
      pageCursor = nextCursor;
      if (!page.hasNextPage) break;
    }

    await prisma.$transaction(async (tx) => {
      await source.afterComplete?.(tx, storeId);
      await fencedStateUpdate(tx, storeId, entity, owner, {
        lastSuccessfulCursor: windowEnd,
        lastSuccessfulSyncAt: now(),
        activeSyncLogId: null,
        windowStart: null,
        windowEnd: null,
        pageCursor: null,
      });
      await tx.syncLog.update({
        where: { id: syncLogId! },
        data: { status: "SUCCESS", ...durationFields(runStartedAt, now) },
      });
    });
    log.info({ syncLogId, syncType }, "sync completed");
    return { entity, status: "SUCCESS", syncLogId, syncType };
  } catch (error) {
    const details = toErrorDetails(error);
    if (error instanceof LockLostError) {
      // Another worker owns this run now; it will record the outcome. Don't clobber its log.
      log.warn("sync aborted: lease lost");
      return { entity, status: "FAILED", syncLogId, syncType, error: details };
    }
    log.error({ err: error, syncLogId, code: details.code }, "sync failed");
    if (syncLogId) {
      await prisma.syncLog.update({
        where: { id: syncLogId },
        data: {
          status: "FAILED",
          ...durationFields(runStartedAt, now),
          errorDetails: {
            ...details,
            ...(error instanceof AppError && error.details ? { details: error.details } : {}),
          } as Prisma.InputJsonValue,
        },
      });
    }
    // The checkpoint is intentionally kept: the next run resumes from the last committed page.
    return { entity, status: "FAILED", syncLogId, syncType, error: details };
  } finally {
    await releaseLock(prisma, storeId, entity, owner).catch((err) => log.error({ err }, "failed to release lock"));
  }
}

function durationFields(startedAt: Date | undefined, now: () => Date) {
  const finishedAt = now();
  return { finishedAt, durationMs: startedAt ? finishedAt.getTime() - startedAt.getTime() : null };
}

interface StatePatch {
  activeSyncLogId?: string | null;
  windowStart?: Date | null;
  windowEnd?: Date | null;
  pageCursor?: string | null;
  lastSuccessfulCursor?: Date;
  lastSuccessfulSyncAt?: Date;
}

/** Updates SyncState only if this worker still owns the lease (fencing) and extends the lease. */
async function fencedStateUpdate(
  db: PrismaClient | Prisma.TransactionClient,
  storeId: string,
  entity: SyncEntity,
  owner: string,
  patch: StatePatch,
): Promise<void> {
  const { count } = await db.syncState.updateMany({
    where: { storeId, entity, lockOwner: owner },
    data: { ...patch, lockUntil: new Date(Date.now() + LOCK_TTL_MS) },
  });
  if (count !== 1) throw new LockLostError();
}

async function addPageToLog(
  tx: Prisma.TransactionClient,
  syncLogId: string,
  sourceCount: number,
  primary: UpsertCounts,
  stats: Record<string, UpsertCounts>,
): Promise<void> {
  const current = await tx.syncLog.findUniqueOrThrow({ where: { id: syncLogId }, select: { stats: true } });
  const merged = mergeStats((current.stats as Record<string, UpsertCounts> | null) ?? {}, stats);
  await tx.syncLog.update({
    where: { id: syncLogId },
    data: {
      recordsProcessed: { increment: sourceCount },
      recordsInserted: { increment: primary.inserted },
      recordsUpdated: { increment: primary.updated },
      recordsUnchanged: { increment: primary.unchanged },
      pagesProcessed: { increment: 1 },
      stats: merged as unknown as Prisma.InputJsonValue,
    },
  });
}

function mergeStats(a: Record<string, UpsertCounts>, b: Record<string, UpsertCounts>): Record<string, UpsertCounts> {
  const out: Record<string, UpsertCounts> = { ...a };
  for (const [key, v] of Object.entries(b)) {
    const prev = out[key] ?? { inserted: 0, updated: 0, unchanged: 0 };
    out[key] = {
      inserted: prev.inserted + v.inserted,
      updated: prev.updated + v.updated,
      unchanged: prev.unchanged + v.unchanged,
    };
  }
  return out;
}
