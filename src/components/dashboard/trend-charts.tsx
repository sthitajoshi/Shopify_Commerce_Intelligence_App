"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { formatCount, formatLocalDate, formatMoney } from "@/lib/format";

export interface TrendDay {
  date: string;
  grossSales: string;
  netSales: string;
  returns: string;
  discounts: string;
  orders: number;
  unitsSold: number;
}

/**
 * Series identity: fixed validated categorical slots 1-3 (blue, orange, aqua), never re-ordered by
 * rank. Each series also carries a dash pattern, so identity never relies on color alone.
 */
const SERIES = [
  { key: "grossSales", label: "Gross sales", color: "var(--series-gross)", dash: undefined },
  { key: "netSales", label: "Net sales", color: "var(--series-net)", dash: "6 3" },
  { key: "returns", label: "Returns", color: "var(--series-returns)", dash: "2 3" },
] as const;

const shortDate = (d: string) => formatLocalDate(d).replace(/, \d{4}$/, "");

/** Chart geometry needs numbers; tooltips and tables always show the exact decimal strings. */
function toPlot(days: TrendDay[]) {
  return days.map((d) => ({
    ...d,
    grossSalesN: Number(d.grossSales),
    netSalesN: Number(d.netSales),
    returnsN: Number(d.returns),
  }));
}

function SalesTooltip({ active, payload, currency }: TooltipContentProps & { currency: string }) {
  if (!active || !payload?.length) return null;
  const day = payload[0].payload as TrendDay;
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-medium">{formatLocalDate(day.date)}</p>
      {SERIES.map((s) => (
        <p key={s.key} className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="inline-block h-0.5 w-3 rounded" style={{ background: s.color }} aria-hidden />
            {s.label}
          </span>
          <span className="font-medium tabular-nums">{formatMoney(day[s.key], currency)}</span>
        </p>
      ))}
      <p className="mt-1 flex justify-between gap-6 border-t pt-1 text-muted-foreground">
        <span>Orders</span>
        <span className="font-medium text-foreground tabular-nums">{formatCount(day.orders)}</span>
      </p>
    </div>
  );
}

function OrdersTooltip({ active, payload }: TooltipContentProps) {
  if (!active || !payload?.length) return null;
  const day = payload[0].payload as TrendDay;
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="font-medium">{formatLocalDate(day.date)}</p>
      <p className="text-muted-foreground">
        <span className="font-medium text-foreground tabular-nums">{formatCount(day.orders)}</span> orders ·{" "}
        <span className="font-medium text-foreground tabular-nums">{formatCount(day.unitsSold)}</span> units
      </p>
    </div>
  );
}

function DataTable({ days, currency }: { days: TrendDay[]; currency: string }) {
  return (
    <div className="max-h-72 overflow-auto rounded-md border">
      <table className="w-full text-xs">
        <caption className="sr-only">Daily sales</caption>
        <thead className="sticky top-0 bg-muted">
          <tr>
            {["Date", "Gross sales", "Discounts", "Returns", "Net sales", "Orders"].map((h) => (
              <th key={h} scope="col" className="px-3 py-2 text-right font-medium first:text-left">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.date} className="border-t">
              <th scope="row" className="px-3 py-1.5 text-left font-normal">
                {formatLocalDate(d.date)}
              </th>
              <td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(d.grossSales, currency)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(d.discounts, currency)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(d.returns, currency)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(d.netSales, currency)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{formatCount(d.orders)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const axisTick = { fontSize: 11, fill: "var(--muted-foreground)" };

export function TrendCharts({ days, currency }: { days: TrendDay[]; currency: string }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const data = toPlot(days);
  const interval = days.length > 45 ? Math.ceil(days.length / 12) : days.length > 14 ? 2 : 0;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Sales over time</CardTitle>
          <CardDescription>Per store-local day. Returns are shown on the day the refund was issued.</CardDescription>
          <div className="col-start-2 row-span-2 row-start-1 self-start justify-self-end">
            <Button size="xs" variant="outline" onClick={() => setView((v) => (v === "chart" ? "table" : "chart"))}>
              {view === "chart" ? "View as table" : "View as chart"}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {view === "table" ? (
            <DataTable days={days} currency={currency} />
          ) : (
            <>
              <ul className="mb-3 flex flex-wrap gap-4 text-xs text-muted-foreground" aria-label="Legend">
                {SERIES.map((s) => (
                  <li key={s.key} className="flex items-center gap-1.5">
                    <svg width="18" height="6" aria-hidden>
                      <line x1="0" y1="3" x2="18" y2="3" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} />
                    </svg>
                    {s.label}
                  </li>
                ))}
              </ul>
              <div className="h-72" role="img" aria-label="Line chart of daily gross sales, net sales and returns">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--border)" />
                    <XAxis
                      dataKey="date"
                      tickFormatter={shortDate}
                      tick={axisTick}
                      tickLine={false}
                      axisLine={false}
                      interval={interval}
                      minTickGap={8}
                    />
                    <YAxis
                      tickFormatter={(v: number) => formatMoney(String(v), currency, { compact: true })}
                      tick={axisTick}
                      tickLine={false}
                      axisLine={false}
                      width={64}
                    />
                    <Tooltip
                      content={(props) => <SalesTooltip {...props} currency={currency} />}
                      cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1, strokeDasharray: "3 3" }}
                    />
                    {SERIES.map((s) => (
                      <Line
                        key={s.key}
                        type="linear"
                        dataKey={`${s.key}N`}
                        name={s.label}
                        stroke={s.color}
                        strokeWidth={2}
                        strokeDasharray={s.dash}
                        dot={false}
                        activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                        isAnimationActive={false}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Orders per day</CardTitle>
          <CardDescription>Test orders excluded; cancelled orders included.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-72 pt-6" role="img" aria-label="Bar chart of orders per day">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap={2}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="date"
                  tickFormatter={shortDate}
                  tick={axisTick}
                  tickLine={false}
                  axisLine={false}
                  interval={interval === 0 ? 1 : interval * 2}
                  minTickGap={8}
                />
                <YAxis allowDecimals={false} tick={axisTick} tickLine={false} axisLine={false} width={32} />
                <Tooltip content={(props) => <OrdersTooltip {...props} />} cursor={{ fill: "var(--muted)" }} />
                <Bar dataKey="orders" fill="var(--series-gross)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
