import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app/page-header";
import { StatusBadge } from "@/components/app/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getCurrentSession } from "@/lib/auth/current-session";
import { formatCount, formatDuration, formatInstant } from "@/lib/format";
import { getStoreProfile } from "@/services/store.service";
import { getSyncHistory, getSyncStatus } from "@/services/sync.service";

export const metadata: Metadata = { title: "Sync" };

const PAGE_SIZE = 20;
const ENTITY_LABEL: Record<string, string> = { PRODUCTS: "Products", ORDERS: "Orders & refunds" };
const TYPE_LABEL: Record<string, string> = { INITIAL: "Initial", INCREMENTAL: "Incremental", FULL: "Full" };

function childStats(stats: unknown): string | null {
  if (!stats || typeof stats !== "object") return null;
  const parts = Object.entries(stats as Record<string, { inserted?: number; updated?: number }>)
    .filter(([, v]) => v && (v.inserted || v.updated))
    .map(([k, v]) => `${k}: +${v.inserted ?? 0} / ~${v.updated ?? 0}`);
  return parts.length ? parts.join(" · ") : null;
}

export default async function SyncPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getCurrentSession())!;
  const raw = (await searchParams).page;
  const page = Math.max(1, Math.min(10_000, Number.parseInt(typeof raw === "string" ? raw : "1", 10) || 1));
  const [store, status, history] = await Promise.all([
    getStoreProfile(session.storeId),
    getSyncStatus(session.storeId),
    getSyncHistory(session.storeId, page, PAGE_SIZE),
  ]);
  const tz = store!.timezone;
  const pages = Math.max(1, Math.ceil(history.total / PAGE_SIZE));

  return (
    <>
      <PageHeader
        title="Synchronization"
        description="Incremental syncs run every 15 minutes and on demand. Each run is idempotent and resumable."
      />

      <section aria-label="Current state" className="grid gap-3 md:grid-cols-2">
        {status.entities.map((e) => (
          <Card key={e.entity} size="sm">
            <CardHeader>
              <CardTitle>{ENTITY_LABEL[e.entity] ?? e.entity}</CardTitle>
              <CardDescription>
                Last successful sync: {formatInstant(e.lastSuccessfulSyncAt, tz)}
                {e.running ? " · running now" : e.hasCheckpoint ? " · paused, will resume" : ""}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex items-center gap-2 text-sm">
              {e.lastRun ? (
                <>
                  <StatusBadge status={e.lastRun.status} />
                  <span className="text-muted-foreground">
                    {TYPE_LABEL[e.lastRun.syncType]} · {formatInstant(e.lastRun.startedAt, tz)}
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground">No runs yet.</span>
              )}
            </CardContent>
          </Card>
        ))}
      </section>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>History</CardTitle>
          <CardDescription>
            One row per entity per run. Counts are exact (inserted / updated / unchanged).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Started</TableHead>
                <TableHead>Entity</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Trigger</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Records</TableHead>
                <TableHead className="text-right">New</TableHead>
                <TableHead className="text-right">Updated</TableHead>
                <TableHead className="text-right">Unchanged</TableHead>
                <TableHead className="text-right">Duration</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={10} className="h-20 text-center text-muted-foreground">
                    No synchronization has run yet.
                  </TableCell>
                </TableRow>
              )}
              {history.items.map((l) => {
                const err = l.error as { code?: string; message?: string } | null;
                const children = childStats(l.stats);
                return (
                  <TableRow key={l.id} className="align-top">
                    <TableCell className="whitespace-nowrap">{formatInstant(l.startedAt, tz)}</TableCell>
                    <TableCell>{ENTITY_LABEL[l.entity] ?? l.entity}</TableCell>
                    <TableCell>{TYPE_LABEL[l.syncType] ?? l.syncType}</TableCell>
                    <TableCell className="capitalize">{l.trigger.toLowerCase()}</TableCell>
                    <TableCell className="max-w-72 whitespace-normal">
                      <StatusBadge status={l.status} />
                      {err?.message && (
                        <p className="mt-1 text-xs text-destructive">
                          {err.code}: {err.message}
                        </p>
                      )}
                      {children && <p className="mt-1 text-xs text-muted-foreground">{children}</p>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(l.recordsProcessed)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(l.recordsInserted)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(l.recordsUpdated)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(l.recordsUnchanged)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatDuration(l.durationMs)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {pages > 1 && (
            <nav aria-label="History pages" className="mt-3 flex items-center justify-end gap-3 text-sm">
              {page > 1 && (
                <Link href={`/sync?page=${page - 1}`} className="underline">
                  Newer
                </Link>
              )}
              <span className="text-muted-foreground">
                Page {page} of {pages}
              </span>
              {page < pages && (
                <Link href={`/sync?page=${page + 1}`} className="underline">
                  Older
                </Link>
              )}
            </nav>
          )}
        </CardContent>
      </Card>
    </>
  );
}
