import type { Metadata } from "next";
import { Suspense } from "react";
import { CoverageNotice, ErrorNotice } from "@/components/app/notices";
import { PageHeader } from "@/components/app/page-header";
import { RangePicker } from "@/components/app/range-picker";
import { CatalogTable } from "@/components/catalog/catalog-table";
import { CatalogQuerySchema } from "@/lib/api/schemas";
import { getCurrentSession } from "@/lib/auth/current-session";
import { formatLocalDate } from "@/lib/format";
import { loadOrMessage } from "@/lib/page-data";
import { parsePageParams } from "@/lib/page-params";
import { getCatalog } from "@/services/analytics.service";

export const metadata: Metadata = { title: "Products" };

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getCurrentSession())!;
  const parsed = parsePageParams(CatalogQuerySchema.strip(), await searchParams);
  const query = parsed.ok ? parsed.data : CatalogQuerySchema.parse({});
  const result = await loadOrMessage(() =>
    getCatalog(session.storeId, { ...query, search: query.q, direction: query.dir }),
  );

  if ("error" in result) {
    return (
      <>
        <PageHeader title="Product performance" />
        <ErrorNotice title="Invalid filters" message={result.error} />
      </>
    );
  }
  const c = result.data;

  return (
    <>
      <PageHeader
        title="Product performance"
        description={`Sales on order date, returns on refund date · ${formatLocalDate(c.range.from)} – ${formatLocalDate(c.range.to)} · ${c.currency}`}
        actions={<RangePicker from={c.range.from} to={c.range.to} today={c.today} />}
      />
      {!parsed.ok && <ErrorNotice title="Some filters were ignored" message={parsed.message} />}
      <CoverageNotice coverage={c.coverage} />
      <Suspense>
        <CatalogTable
          key={`${c.grain}`}
          items={c.items}
          total={c.total}
          page={c.page}
          pageSize={c.pageSize}
          grain={c.grain}
          sort={query.sort}
          dir={query.dir}
          q={query.q ?? ""}
          currency={c.currency}
        />
      </Suspense>
    </>
  );
}
