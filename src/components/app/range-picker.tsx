"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const PRESETS = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "custom", label: "Custom range" },
];

function shift(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Date range control. The range lives in the URL (?from&to), so it is shareable, survives reloads and
 * is read by server components. Dates are store-local; `today` is computed on the server in the
 * store's timezone and passed in.
 */
export function RangePicker({ from, to, today }: { from: string; to: string; today: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const preset = PRESETS.find(
    (p) => p.value !== "custom" && to === today && from === shift(today, -(Number(p.value) - 1)),
  );
  const [mode, setMode] = useState(preset?.value ?? "custom");
  const [draft, setDraft] = useState({ from, to });

  function apply(next: { from: string; to: string }) {
    const sp = new URLSearchParams(params.toString());
    sp.set("from", next.from);
    sp.set("to", next.to);
    sp.delete("page");
    router.push(`${pathname}?${sp.toString()}`);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        items={PRESETS}
        value={mode}
        onValueChange={(value) => {
          if (!value) return;
          setMode(value);
          if (value !== "custom") apply({ from: shift(today, -(Number(value) - 1)), to: today });
        }}
      >
        <SelectTrigger className="w-40" aria-label="Date range">
          <CalendarDays aria-hidden />
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {PRESETS.map((p) => (
            <SelectItem key={p.value} value={p.value}>
              {p.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {mode === "custom" && (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            apply(draft);
          }}
        >
          <Input
            type="date"
            aria-label="From"
            value={draft.from}
            max={draft.to}
            onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
            className="w-38"
            required
          />
          <span className="text-sm text-muted-foreground">to</span>
          <Input
            type="date"
            aria-label="To"
            value={draft.to}
            min={draft.from}
            max={today}
            onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
            className="w-38"
            required
          />
          <Button type="submit" size="sm">
            Apply
          </Button>
        </form>
      )}
    </div>
  );
}
