import "server-only";
import { prisma } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";
import { reconcile } from "@/lib/reconciliation/reconcile";
import { resolveRange } from "@/lib/metrics/range";
import { createShopifyClientForStore } from "@/services/store.service";
import type { RangeInput } from "@/services/analytics.service";

/** Runs the reconciliation report for one store and period (docs/RECONCILIATION.md). */
export async function getReconciliation(storeId: string, input: RangeInput & { includeSource: boolean }) {
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { timezone: true } });
  if (!store) throw new NotFoundError("STORE_NOT_FOUND", "Store not found.");
  const range = resolveRange(input, store.timezone);
  const client = input.includeSource ? await createShopifyClientForStore(storeId) : null;
  const report = await reconcile(prisma, { storeId, timezone: store.timezone }, range, { client });
  return { range: { from: range.from, to: range.to, days: range.days }, timezone: store.timezone, ...report };
}
