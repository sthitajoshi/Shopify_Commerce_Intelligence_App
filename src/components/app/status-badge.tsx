import { AlertTriangle, CheckCircle2, CircleSlash, Info, Loader2, PauseCircle, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/** Status is always icon + text, never color alone. */
const STYLES: Record<
  string,
  { icon: typeof Info; variant: "default" | "secondary" | "destructive" | "outline"; label: string }
> = {
  SUCCESS: { icon: CheckCircle2, variant: "secondary", label: "Success" },
  PASS: { icon: CheckCircle2, variant: "secondary", label: "Pass" },
  RUNNING: { icon: Loader2, variant: "outline", label: "Running" },
  PARTIAL: { icon: PauseCircle, variant: "outline", label: "Paused" },
  FAILED: { icon: XCircle, variant: "destructive", label: "Failed" },
  FAIL: { icon: XCircle, variant: "destructive", label: "Fail" },
  WARN: { icon: AlertTriangle, variant: "outline", label: "Warning" },
  INFO: { icon: Info, variant: "outline", label: "Info" },
  SKIPPED: { icon: CircleSlash, variant: "outline", label: "Skipped" },
};

export function StatusBadge({ status }: { status: string }) {
  const s = STYLES[status] ?? { icon: Info, variant: "outline" as const, label: status };
  const Icon = s.icon;
  return (
    <Badge variant={s.variant} className="gap-1">
      <Icon className={status === "RUNNING" ? "animate-spin" : undefined} aria-hidden />
      {s.label}
    </Badge>
  );
}
