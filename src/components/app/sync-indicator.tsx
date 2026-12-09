"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatInstant } from "@/lib/format";

interface SyncStatus {
  running: boolean;
  lastSuccessfulSyncAt: string | null;
  needsContinuation: boolean;
  entities: { entity: string; lastRun: { status: string; error: { message?: string } | null } | null }[];
}

const POLL_RUNNING_MS = 2_000;
const POLL_IDLE_MS = 60_000;

/**
 * Header sync widget: shows freshness, polls GET /api/sync/status (fast while a run is active),
 * starts a run with POST /api/sync, and refreshes the server-rendered page when a run finishes.
 */
export function SyncIndicator({ timezone, renderedSyncedAt }: { timezone: string; renderedSyncedAt: string | null }) {
  const router = useRouter();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasRunning = useRef(false);
  // The freshness the server-rendered page was built with. A run can start and finish between
  // two polls (or before the first one, right after connecting), so "running → idle" alone
  // would miss it; a newer sync time than the page's means the page is stale.
  const pageSyncedAt = useRef(renderedSyncedAt);
  useEffect(() => {
    pageSyncedAt.current = renderedSyncedAt;
  }, [renderedSyncedAt]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/sync/status", { cache: "no-store" });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const { data } = (await res.json()) as { data: SyncStatus };
      setStatus(data);
      const finishedRun = wasRunning.current && !data.running;
      const newerData =
        !data.running && data.lastSuccessfulSyncAt !== null && data.lastSuccessfulSyncAt !== pageSyncedAt.current;
      if (finishedRun || newerData) {
        pageSyncedAt.current = data.lastSuccessfulSyncAt;
        router.refresh(); // new data landed
      }
      wasRunning.current = data.running;
    } catch {
      setError("Couldn't load sync status.");
    }
  }, [router]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    const tick = async () => {
      await load();
      if (!cancelled) timer = setTimeout(tick, wasRunning.current ? POLL_RUNNING_MS : POLL_IDLE_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [load]);

  async function syncNow() {
    setStarting(true);
    setError(null);
    try {
      const res = await fetch("/api/sync", { method: "POST" });
      if (!res.ok && res.status !== 409) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? "Couldn't start the sync.");
      }
      wasRunning.current = true;
      setStatus((s) => (s ? { ...s, running: true } : s));
      setTimeout(() => void load(), 500);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start the sync.");
    } finally {
      setStarting(false);
    }
  }

  const running = status?.running ?? false;
  const failed = status?.entities.find((e) => e.lastRun?.status === "FAILED");
  const label = running
    ? "Syncing…"
    : status?.lastSuccessfulSyncAt
      ? `Synced ${formatInstant(status.lastSuccessfulSyncAt, timezone)}`
      : status
        ? "Not synced yet"
        : "Checking…";

  return (
    <div className="flex items-center gap-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
              {running ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : failed || error ? (
                <AlertCircle className="size-3.5 text-destructive" aria-hidden />
              ) : (
                <CheckCircle2 className="size-3.5 text-emerald-600" aria-hidden />
              )}
              <span className="hidden sm:inline">{label}</span>
            </span>
          }
        />
        <TooltipContent>
          {error ??
            (failed
              ? `Last ${failed.entity.toLowerCase()} sync failed: ${failed.lastRun?.error?.message ?? "see Sync page"}`
              : label)}
        </TooltipContent>
      </Tooltip>
      <Button size="sm" variant="outline" onClick={syncNow} disabled={running || starting}>
        <RefreshCw className={running ? "animate-spin" : undefined} aria-hidden />
        {running ? "Syncing" : "Sync now"}
      </Button>
    </div>
  );
}
