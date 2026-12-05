import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatChange } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface KpiCardProps {
  label: string;
  value: string;
  definition: string;
  change?: string | null;
  changeUnit?: "%" | "pts";
  /** For metrics where an increase is bad (discounts, returns, refund rate). */
  higherIsWorse?: boolean;
  comparisonLabel?: string | null;
  emphasis?: boolean;
}

/** One KPI. Direction is conveyed by icon + sign + text, never by color alone. */
export function KpiCard({
  label,
  value,
  definition,
  change,
  changeUnit = "%",
  higherIsWorse,
  comparisonLabel,
  emphasis,
}: KpiCardProps) {
  const numeric = change ? Number(change) : 0; // display-only sign check
  const direction = change === null || change === undefined ? null : numeric > 0 ? "up" : numeric < 0 ? "down" : "flat";
  const good = direction === "flat" || direction === null ? null : (direction === "up") !== !!higherIsWorse;
  const Icon = direction === "up" ? ArrowUpRight : direction === "down" ? ArrowDownRight : Minus;

  return (
    <Card size="sm" className={cn(emphasis && "ring-2 ring-primary/15")}>
      <CardHeader>
        <Tooltip>
          <TooltipTrigger
            render={
              <CardTitle className="w-fit cursor-help text-sm font-medium text-muted-foreground underline decoration-dotted underline-offset-4">
                {label}
              </CardTitle>
            }
          />
          <TooltipContent className="max-w-xs">{definition}</TooltipContent>
        </Tooltip>
      </CardHeader>
      <CardContent>
        <p className={cn("font-semibold tracking-tight tabular-nums", emphasis ? "text-3xl" : "text-2xl")}>{value}</p>
        {comparisonLabel !== undefined && (
          <p className="mt-1 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
            {direction === null ? (
              <span>{comparisonLabel ?? "No comparison available"}</span>
            ) : (
              <>
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 font-medium",
                    good === true && "text-emerald-700",
                    good === false && "text-red-700",
                  )}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {formatChange(change ?? null, changeUnit)}
                </span>
                <span className="basis-full sm:basis-auto">{comparisonLabel}</span>
              </>
            )}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
