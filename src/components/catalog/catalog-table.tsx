"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createColumnHelper,
  functionalUpdate,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCount, formatMoney, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

export type Grain = "product" | "sku" | "category";

export interface CatalogItem {
  key: string;
  label: string;
  productName: string | null;
  variantTitle: string | null;
  sku: string | null;
  category: string;
  vendor: string | null;
  variantCount: number;
  grossSales: string;
  discounts: string;
  returns: string;
  netSales: string;
  unitsSold: number;
  unitsReturned: number;
  orders: number;
  refundRate: string | null;
}

const features = tableFeatures({ rowSortingFeature });
const col = createColumnHelper<typeof features, CatalogItem>();

const NUMERIC = new Set([
  "unitsSold",
  "unitsReturned",
  "orders",
  "grossSales",
  "discounts",
  "returns",
  "netSales",
  "refundRate",
]);
const GRAINS: { value: Grain; label: string }[] = [
  { value: "product", label: "Products" },
  { value: "sku", label: "SKUs" },
  { value: "category", label: "Categories" },
];

function useColumns(grain: Grain, currency: string) {
  return useMemo(() => {
    const money = (key: "grossSales" | "discounts" | "returns" | "netSales", header: string) =>
      col.accessor(key, { id: key, header, cell: (c) => formatMoney(c.getValue(), currency) });
    const first =
      grain === "category"
        ? col.accessor("label", {
            id: "name",
            header: "Category",
            cell: (c) => <span className="font-medium">{c.getValue()}</span>,
          })
        : col.accessor("label", {
            id: "name",
            header: grain === "sku" ? "Variant" : "Product",
            cell: (c) => {
              const r = c.row.original;
              return (
                <div className="min-w-48">
                  <p className="font-medium">{grain === "sku" ? (r.productName ?? r.label) : r.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {grain === "sku"
                      ? [r.variantTitle, r.sku ?? "No SKU"].filter(Boolean).join(" · ")
                      : [r.category, r.vendor, r.variantCount > 1 ? `${r.variantCount} variants` : null]
                          .filter(Boolean)
                          .join(" · ")}
                  </p>
                </div>
              );
            },
          });
    const category = col.accessor("category", {
      id: "category",
      header: "Category",
      enableSorting: false,
      cell: (c) => c.getValue(),
    });
    const all = col.columns([
      first,
      category,
      col.accessor("unitsSold", { id: "unitsSold", header: "Units sold", cell: (c) => formatCount(c.getValue()) }),
      col.accessor("unitsReturned", {
        id: "unitsReturned",
        header: "Units returned",
        cell: (c) => formatCount(c.getValue()),
      }),
      col.accessor("orders", { id: "orders", header: "Orders", cell: (c) => formatCount(c.getValue()) }),
      money("grossSales", "Gross sales"),
      money("discounts", "Discounts"),
      money("returns", "Returns"),
      money("netSales", "Net sales"),
      col.accessor("refundRate", {
        id: "refundRate",
        header: "Refund rate",
        cell: (c) => {
          const v = c.getValue();
          return v !== null && Number(v) >= 20 ? (
            <Badge variant="destructive">{formatPercent(v)}</Badge>
          ) : (
            formatPercent(v)
          );
        },
      }),
    ]);
    // The SKU grain adds a category column; product rows show it under the name instead.
    return grain === "sku" ? all : all.filter((c) => c.id !== "category");
  }, [grain, currency]);
}

/**
 * Catalog performance table. Sorting, search and pagination are server-side (URL params -> SQL), so
 * TanStack Table runs in manual-sorting mode and only owns the column model and rendering.
 */
export function CatalogTable(props: {
  items: CatalogItem[];
  total: number;
  page: number;
  pageSize: number;
  grain: Grain;
  sort: string;
  dir: "asc" | "desc";
  q: string;
  currency: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(props.q);
  const columns = useColumns(props.grain, props.currency);

  function navigate(changes: Record<string, string | null>) {
    const sp = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === "") sp.delete(k);
      else sp.set(k, v);
    }
    startTransition(() => router.push(`${pathname}?${sp.toString()}`));
  }

  // Debounced search -> URL (resets to page 1).
  useEffect(() => {
    if (search === props.q) return;
    const t = setTimeout(() => navigate({ q: search.trim() || null, page: null }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- navigate is recreated each render
  }, [search]);

  const sorting: SortingState = [{ id: props.sort, desc: props.dir === "desc" }];
  const table = useTable({
    features,
    columns,
    data: props.items,
    manualSorting: true,
    enableSortingRemoval: false,
    state: { sorting },
    onSortingChange: (updater) => {
      const next = functionalUpdate(updater, sorting)[0];
      if (next) navigate({ sort: next.id, dir: next.desc ? "desc" : "asc", page: null });
    },
    getRowId: (row) => row.key,
  });

  const pages = Math.max(1, Math.ceil(props.total / props.pageSize));
  const firstRow = props.total === 0 ? 0 : (props.page - 1) * props.pageSize + 1;
  const lastRow = Math.min(props.total, props.page * props.pageSize);

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label="Group by" className="inline-flex w-fit rounded-lg bg-muted p-0.5">
          {GRAINS.map((g) => (
            <button
              key={g.value}
              role="tab"
              aria-selected={props.grain === g.value}
              onClick={() => navigate({ grain: g.value, page: null, sort: null, dir: null })}
              className={cn(
                "rounded-md px-3 py-1 text-sm font-medium text-muted-foreground transition-colors",
                props.grain === g.value && "bg-background text-foreground shadow-sm",
              )}
            >
              {g.label}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            aria-label="Search by name, SKU, category or vendor"
            placeholder="Search name, SKU, category…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
            maxLength={100}
          />
        </div>
      </div>

      <div className={cn("rounded-xl bg-card ring-1 ring-foreground/10 transition-opacity", pending && "opacity-60")}>
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  const numeric = NUMERIC.has(header.column.id);
                  return (
                    <TableHead
                      key={header.id}
                      className={cn(numeric && "text-right")}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                    >
                      {header.column.getCanSort() ? (
                        <button
                          className={cn(
                            "inline-flex items-center gap-1 hover:text-foreground",
                            numeric && "flex-row-reverse",
                          )}
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          <table.FlexRender header={header} />
                          {sorted === "asc" ? (
                            <ArrowUp className="size-3.5" aria-hidden />
                          ) : sorted === "desc" ? (
                            <ArrowDown className="size-3.5" aria-hidden />
                          ) : (
                            <ArrowUpDown className="size-3.5 opacity-40" aria-hidden />
                          )}
                        </button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length} className="h-24 text-center text-muted-foreground">
                  {props.q ? `Nothing matches “${props.q}”.` : "No catalog data yet. Run a sync to load products."}
                </TableCell>
              </TableRow>
            ) : (
              table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getAllCells().map((cell) => (
                    <TableCell key={cell.id} className={cn(NUMERIC.has(cell.column.id) && "text-right tabular-nums")}>
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {props.total === 0
            ? "0 rows"
            : `${formatCount(firstRow)}–${formatCount(lastRow)} of ${formatCount(props.total)}`}
        </span>
        <div className="flex items-center gap-1">
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="Previous page"
            disabled={props.page <= 1 || pending}
            onClick={() => navigate({ page: String(props.page - 1) })}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <span className="px-2 tabular-nums">
            Page {props.page} of {pages}
          </span>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="Next page"
            disabled={props.page >= pages || pending}
            onClick={() => navigate({ page: String(props.page + 1) })}
          >
            <ChevronRight aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}
