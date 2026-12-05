import { AppError } from "@/lib/errors";
import type { PrismaClient, Prisma, SyncEntity } from "@/generated/prisma/client";

/**
 * Database-backed lease lock, one per (store, entity), stored on the SyncState row.
 *
 *  - Acquire is a single conditional UPDATE: atomic under concurrency, no read-then-write race.
 *  - The lease expires (`lockUntil`), so a crashed or killed worker can never block syncing forever.
 *  - Holders extend the lease (heartbeat) after every committed page.
 *  - Every checkpoint write is FENCED by `lockOwner = <runId>` inside the page transaction: if a
 *    slow worker lost its lease and another took over, the stale worker's commit affects 0 rows,
 *    raises LockLostError and rolls back, so two workers can never interleave writes to the cursor.
 */
export const LOCK_TTL_MS = 5 * 60 * 1000;

export class LockLostError extends AppError {
  constructor() {
    super("SYNC_LOCK_LOST", "Sync lease was lost to another worker", { status: 409 });
  }
}

type Db = PrismaClient | Prisma.TransactionClient;

export async function ensureSyncState(db: Db, storeId: string, entity: SyncEntity): Promise<void> {
  await db.$executeRaw`
    INSERT INTO "SyncState" ("id", "storeId", "entity", "updatedAt")
    VALUES (gen_random_uuid(), ${storeId}::uuid, ${entity}::"SyncEntity", now())
    ON CONFLICT ("storeId", "entity") DO NOTHING`;
}

export async function acquireLock(db: Db, storeId: string, entity: SyncEntity, owner: string): Promise<boolean> {
  const ttlSeconds = LOCK_TTL_MS / 1000;
  const updated = await db.$executeRaw`
    UPDATE "SyncState"
       SET "lockOwner" = ${owner}, "lockUntil" = now() + make_interval(secs => ${ttlSeconds}), "updatedAt" = now()
     WHERE "storeId" = ${storeId}::uuid AND "entity" = ${entity}::"SyncEntity"
       AND ("lockUntil" IS NULL OR "lockUntil" < now())`;
  return updated === 1;
}

/** Extends the lease. Throws LockLostError if this worker no longer owns it. */
export async function heartbeat(db: Db, storeId: string, entity: SyncEntity, owner: string): Promise<void> {
  const ttlSeconds = LOCK_TTL_MS / 1000;
  const updated = await db.$executeRaw`
    UPDATE "SyncState"
       SET "lockUntil" = now() + make_interval(secs => ${ttlSeconds}), "updatedAt" = now()
     WHERE "storeId" = ${storeId}::uuid AND "entity" = ${entity}::"SyncEntity" AND "lockOwner" = ${owner}`;
  if (updated !== 1) throw new LockLostError();
}

export async function releaseLock(db: Db, storeId: string, entity: SyncEntity, owner: string): Promise<void> {
  await db.$executeRaw`
    UPDATE "SyncState" SET "lockOwner" = NULL, "lockUntil" = NULL, "updatedAt" = now()
     WHERE "storeId" = ${storeId}::uuid AND "entity" = ${entity}::"SyncEntity" AND "lockOwner" = ${owner}`;
}
