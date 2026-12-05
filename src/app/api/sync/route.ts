import { after } from "next/server";
import { z } from "zod";
import { assertSameOrigin, ok, readJsonBody, requireSession, withApi } from "@/lib/api/handler";
import { assertNoSyncRunning, runSyncForStore } from "@/services/sync.service";

// Sync work continues after the response via after(); allow it the platform maximum.
export const maxDuration = 300;

const BodySchema = z.object({ full: z.boolean().optional() }).strict();

/**
 * POST /api/sync - manual "Sync now".
 * Returns 202 immediately; the UI polls GET /api/sync/status. A second click while a run holds the
 * lock gets 409. The DB lock remains the real guarantee if two requests race past this check.
 */
export const POST = withApi(async (request: Request) => {
  assertSameOrigin(request);
  const { storeId } = await requireSession();
  const body = BodySchema.parse(await readJsonBody(request));
  await assertNoSyncRunning(storeId);
  after(() => runSyncForStore(storeId, { trigger: "MANUAL", full: body.full }));
  return ok({ status: "started" }, { status: 202 });
});
