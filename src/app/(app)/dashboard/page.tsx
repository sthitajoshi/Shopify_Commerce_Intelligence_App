import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { CoverageNotice, ErrorNotice } from "@/components/app/notices";
import { PageHeader } from "@/components/app/page-header";
import { RangePicker } from "@/components/app/range-picker";
import { KpiCard } from "@/components/dashboard/kpi-card";
import { TrendCharts } from "@/components/dashboard/trend-charts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RangeQuerySchema } from "@/lib/api/schemas";
import { getCurrentSession } from "@/lib/auth/current-session";
import { formatCount, formatLocalDate, formatMoney, formatPercent } from "@/lib/format";
import { loadOrMessage } from "@/lib/page-data";
import { parsePageParams } from "@/lib/page-params";
import { getCatalog, getDashboard, getTrends } from "@/services/analytics.service";

export const metadata: Metadata = { title: "Dashboard" };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getCurrentSession())!; // guaranteed by the (app) layout
  const parsed = parsePageParams(RangeQuerySchema.strip(), await searchParams);
  const input = parsed.ok ? parsed.data : {};
  const result = await loadOrMessage(() =>
    Promise.all([
      getDashboard(session.storeId, input),
      getTrends(session.storeId, input),
      getCatalog(session.storeId, {
        ...input,
        grain: "product",
        sort: "netSales",
        direction: "desc",
        page: 1,
        pageSize: 5,
      }),
    ]),
  );

  if ("error" in result) {
    return (
      <>
        <PageHeader title="Dashboard" />
        <ErrorNotice title="Invalid date range" message={result.error} />
        <Link href="/dashboard" className="text-sm underline">
          Reset to the last 30 days
        </Link>
      </>
    );
  }

  const [d, trends, top] = result.data;
  const k = d.kpis;
  const c = d.changes;
  const vs = c ? `vs ${formatLocalDate(d.previousRange.from)} – ${formatLocalDate(d.previousRange.to)}` : null;
  const cur = d.currency;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={`${formatLocalDate(d.range.from)} – ${formatLocalDate(d.range.to)} · ${d.timezone} · ${cur}`}
        actions={<RangePicker from={d.range.from} to={d.range.to} today={d.today} />}
      />
      {!parsed.ok && <ErrorNotice title="Some filters were ignored" message={parsed.message} />}
      <CoverageNotice coverage={d.coverage} />

      <section aria-label="Key metrics" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          emphasis
          label="Net sales"
          value={formatMoney(k.netSales, cur)}
          definition="Gross sales − Discounts − Returns. Returns are counted on the refund date."
          change={c?.netSales}
          comparisonLabel={vs}
        />
        <KpiCard
          label="Gross sales"
          value={formatMoney(k.grossSales, cur)}
          definition="Original unit price × quantity ordered, before discounts. Excludes tax and shipping."
          change={c?.grossSales}
          comparisonLabel={vs}
        />
        <KpiCard
          label="Orders"
          value={formatCount(k.orders)}
          definition="Orders placed in the period. Test orders excluded, cancelled orders included."
          change={c?.orders}
          comparisonLabel={vs}
        />
        <KpiCard
          label="Average order value"
          value={formatMoney(k.averageOrderValue, cur)}
          definition="(Gross sales − Discounts) / Orders."
          change={c?.averageOrderValue}
          comparisonLabel={vs}
        />
        <KpiCard
          label="Discounts"
          value={formatMoney(k.discounts, cur)}
          definition="Line-level discount allocations, including each line's share of order-level codes. Shipping discounts excluded."
          change={c?.discounts}
          higherIsWorse
          comparisonLabel={vs}
        />
        <KpiCard
          label="Returns"
          value={formatMoney(k.returns, cur)}
          definition="Merchandise value refunded (after discounts, excluding tax and shipping), on the refund date."
          change={c?.returns}
          higherIsWorse
          comparisonLabel={vs}
        />
        <KpiCard
          label="Units sold"
          value={formatCount(k.unitsSold)}
          definition={`Units ordered in the period. Net units after ${formatCount(k.unitsReturned)} returned: ${formatCount(k.netUnits)}.`}
          change={c?.unitsSold}
          comparisonLabel={vs}
        />
        <KpiCard
          label="Refund rate"
          value={formatPercent(k.refundRate)}
          definition="Returns / Gross sales × 100 (value-based). Can exceed 100% in short ranges because refunds count on their own date."
          change={c?.refundRatePoints}
          changeUnit="pts"
          higherIsWorse
          comparisonLabel={vs}
        />
      </section>
      {!c && (
        <p className="mt-2 text-xs text-muted-foreground">
          Period comparison is unavailable: the previous period ({formatLocalDate(d.previousRange.from)} –{" "}
          {formatLocalDate(d.previousRange.to)}) is outside the synchronized history.
        </p>
      )}

      <section aria-label="Trends" className="mt-6">
        <TrendCharts days={trends.days} currency={cur} />
      </section>

      <section aria-label="Refund details and top products" className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Refund breakdown</CardTitle>
            <CardDescription>Only merchandise counts as Returns.</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-sm">
              <dt className="text-muted-foreground">Returns (merchandise)</dt>
              <dd className="text-right font-medium tabular-nums">{formatMoney(k.returns, cur)}</dd>
              <dt className="text-muted-foreground">Shipping refunded</dt>
              <dd className="text-right tabular-nums">{formatMoney(k.shippingRefunded, cur)}</dd>
              <dt className="text-muted-foreground">Tax refunded</dt>
              <dd className="text-right tabular-nums">{formatMoney(k.refundTax, cur)}</dd>
              <dt className="text-muted-foreground">Adjustments</dt>
              <dd className="text-right tabular-nums">{formatMoney(k.adjustments, cur)}</dd>
              <dt className="border-t pt-2 font-medium">Money refunded</dt>
              <dd className="border-t pt-2 text-right font-medium tabular-nums">{formatMoney(k.totalRefunded, cur)}</dd>
              <dt className="text-muted-foreground">Orders with refunds</dt>
              <dd className="text-right tabular-nums">{formatCount(k.refundedOrders)}</dd>
            </dl>
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Top products by net sales</CardTitle>
            <CardDescription>Same period and definitions as above.</CardDescription>
            <Link
              href={`/products?from=${d.range.from}&to=${d.range.to}`}
              className="col-start-2 row-span-2 row-start-1 flex items-center gap-1 self-start justify-self-end text-sm font-medium hover:underline"
            >
              All products <ArrowRight className="size-4" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {top.items.every((i) => i.unitsSold === 0 && i.unitsReturned === 0) ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No sales in this period.</p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-muted-foreground">
                    <th scope="col" className="pb-2 text-left font-medium">
                      Product
                    </th>
                    <th scope="col" className="pb-2 text-right font-medium">
                      Units
                    </th>
                    <th scope="col" className="pb-2 text-right font-medium">
                      Returns
                    </th>
                    <th scope="col" className="pb-2 text-right font-medium">
                      Net sales
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {top.items.map((p) => (
                    <tr key={p.key} className="border-t">
                      <th scope="row" className="max-w-0 truncate py-2 pr-2 text-left font-normal">
                        {p.label}
                        <span className="ml-2 text-xs text-muted-foreground">{p.category}</span>
                      </th>
                      <td className="py-2 text-right tabular-nums">{formatCount(p.unitsSold)}</td>
                      <td className="py-2 text-right tabular-nums">{formatMoney(p.returns, cur)}</td>
                      <td className="py-2 text-right font-medium tabular-nums">{formatMoney(p.netSales, cur)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      </section>
    </>
  );
}
