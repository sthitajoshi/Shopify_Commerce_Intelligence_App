import type { Metadata } from "next";
import { ErrorNotice } from "@/components/app/notices";
import { PageHeader } from "@/components/app/page-header";
import { RangePicker } from "@/components/app/range-picker";
import { StatusBadge } from "@/components/app/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ReconciliationQuerySchema } from "@/lib/api/schemas";
import { getCurrentSession } from "@/lib/auth/current-session";
import { formatLocalDate } from "@/lib/format";
import { storeToday } from "@/lib/metrics/range";
import { loadOrMessage } from "@/lib/page-data";
import { parsePageParams } from "@/lib/page-params";
import { getReconciliation } from "@/services/reconciliation.service";

export const metadata: Metadata = { title: "Reconciliation" };

const LABELS: Record<string, string> = {
  grossSales: "Gross sales",
  discounts: "Discounts",
  returns: "Returns",
  orders: "Orders",
  unitsSold: "Units sold",
  unitsReturned: "Units returned",
  shopifyOrders: "Shopify orders",
  storedOrders: "Stored orders",
  precision: "Precision",
  ordersChecked: "Orders checked",
  mismatched: "Mismatched",
  refundsChecked: "Refunds checked",
  differing: "Differing",
  unlinkedLines: "Unlinked lines",
};

function Values({ title, values }: { title: string; values?: Record<string, string | number> }) {
  if (!values) return null;
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted-foreground">{title}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs">
        {Object.entries(values).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{LABELS[k] ?? k}</dt>
            <dd className="font-mono tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getCurrentSession())!;
  const parsed = parsePageParams(ReconciliationQuerySchema.strip(), await searchParams);
  const { source, ...input } = parsed.ok ? parsed.data : { source: "1" as const };
  // source=0 skips the live Shopify order count (one Admin API call per page load).
  const result = await loadOrMessage(() =>
    getReconciliation(session.storeId, { ...input, includeSource: source === "1" }),
  );

  if ("error" in result) {
    return (
      <>
        <PageHeader title="Reconciliation" />
        <ErrorNotice title="Invalid date range" message={result.error} />
      </>
    );
  }
  const r = result.data;

  return (
    <>
      <PageHeader
        title="Reconciliation"
        description={`Every figure re-derived through independent paths and compared exactly · ${formatLocalDate(r.range.from)} – ${formatLocalDate(r.range.to)}`}
        actions={<RangePicker from={r.range.from} to={r.range.to} today={storeToday(new Date(), r.timezone)} />}
      />
      <Card className="mb-4">
        <CardContent className="flex flex-wrap items-center gap-3 text-sm">
          <span className="font-medium">Overall</span>
          <StatusBadge status={r.status} />
          <span className="text-muted-foreground">
            {r.checks.filter((c) => c.status === "PASS").length} of {r.checks.length} checks passed. Informational
            checks explain expected differences with Shopify reports.
          </span>
        </CardContent>
      </Card>
      <div className="grid gap-3 md:grid-cols-2">
        {r.checks.map((c) => (
          <Card key={c.id} size="sm">
            <CardHeader>
              <CardTitle className="flex items-start justify-between gap-3">
                <span>{c.title}</span>
                <StatusBadge status={c.status} />
              </CardTitle>
              {c.details && <CardDescription>{c.details}</CardDescription>}
            </CardHeader>
            {(c.expected || c.actual || (c.samples && c.samples.length > 0)) && (
              <CardContent className="grid gap-3 sm:grid-cols-2">
                <Values title="Expected" values={c.expected} />
                <Values title="Actual" values={c.actual} />
                {c.samples && c.samples.length > 0 && (
                  <p className="text-xs text-muted-foreground sm:col-span-2">Examples: {c.samples.join(", ")}</p>
                )}
              </CardContent>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}
