import { AlertTriangle, Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { formatLocalDate } from "@/lib/format";

/** Explains when the selected range is not fully covered by synchronized data. */
export function CoverageNotice({ coverage }: { coverage: { ordersFrom: string | null; complete: boolean } }) {
  if (coverage.complete) return null;
  return (
    <Alert className="mb-6">
      <Info aria-hidden />
      <AlertTitle>{coverage.ordersFrom ? "Partial history in this range" : "Initial sync not finished"}</AlertTitle>
      <AlertDescription>
        {coverage.ordersFrom
          ? `Orders are fully synchronized from ${formatLocalDate(coverage.ordersFrom)}. Earlier days may be incomplete.`
          : "Figures will appear as soon as the first synchronization completes."}
      </AlertDescription>
    </Alert>
  );
}

export function ErrorNotice({ title, message }: { title: string; message: string }) {
  return (
    <Alert variant="destructive" className="mb-6">
      <AlertTriangle aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
