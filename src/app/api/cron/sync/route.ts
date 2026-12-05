import { ok, withApi } from "@/lib/api/handler";
import { env } from "@/lib/env";
import { UnauthorizedError } from "@/lib/errors";
import { isAuthorizedCronRequest } from "@/lib/security/cron";
import { runScheduledSync } from "@/services/sync.service";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** Leaves headroom under maxDuration for the final checkpoint write and the response. */
const TICK_BUDGET_MS = 240_000;

/**
 * Scheduled incremental sync for every ACTIVE store.
 * Callers: GitHub Actions every 15 minutes (POST) and Vercel Cron daily as a backstop (GET; Vercel
 * Cron only issues GET). Both authenticate with `Authorization: Bearer $CRON_SECRET`.
 * Runs synchronously so the caller gets per-store results; overlapping ticks are harmless because
 * the per-(store, entity) DB lock makes a concurrent run return LOCKED.
 */
const handler = withApi(async (request: Request) => {
  if (!isAuthorizedCronRequest(request.headers.get("authorization"), env().CRON_SECRET)) {
    throw new UnauthorizedError("Invalid cron credentials.");
  }
  const results = await runScheduledSync({ budgetMs: TICK_BUDGET_MS });
  return ok({ stores: results });
});

export const GET = handler;
export const POST = handler;
