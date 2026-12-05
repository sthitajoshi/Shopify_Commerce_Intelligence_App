/**
 * TEST-ONLY in-memory stand-in for the Shopify Admin GraphQL endpoint.
 * It understands exactly the operations our sync issues (by operation name), applies the
 * `updated_at` / `processed_at` search filters, sorts by updatedAt, paginates with opaque cursors,
 * truncates nested connections to force overflow pagination, and can inject failures.
 */
import type { OrderDTO, ProductDTO } from "@/lib/shopify/queries";

type Handler = () => Response;

const NESTED_VARIANT_LIMIT = 2;
const NESTED_LINE_ITEM_LIMIT = 3;

const json = (data: unknown) =>
  new Response(
    JSON.stringify({
      data,
      extensions: {
        cost: {
          requestedQueryCost: 50,
          throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1950, restoreRate: 100 },
        },
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

const encode = (n: number) => Buffer.from(`offset:${n}`).toString("base64");
const decode = (c: string | null | undefined) => (c ? Number(Buffer.from(c, "base64").toString().split(":")[1]) : 0);

function applyFilter<T extends { updatedAt: string; processedAt?: string }>(items: T[], query: string | null): T[] {
  if (!query) return items;
  const m = /^(updated_at|processed_at):>='([^']+)'$/.exec(query);
  if (!m) throw new Error(`fake shopify: unsupported query ${query}`);
  const field = m[1] === "updated_at" ? "updatedAt" : "processedAt";
  const since = new Date(m[2]).getTime();
  return items.filter((i) => new Date((i as Record<string, string>)[field]).getTime() >= since);
}

export class FakeShopify {
  products = new Map<string, ProductDTO>();
  orders = new Map<string, OrderDTO>();
  calls: { operation: string; variables: Record<string, unknown> }[] = [];
  private failures: { operation: string | "*"; handler: Handler; remaining: number }[] = [];

  upsertProduct(p: ProductDTO) {
    this.products.set(p.id, structuredClone(p));
  }
  upsertOrder(o: OrderDTO) {
    this.orders.set(o.id, structuredClone(o));
  }

  /** Make the next `times` calls of `operation` respond with `handler` (e.g. a 503). */
  failNext(operation: string | "*", times: number, handler: Handler) {
    this.failures.push({ operation, handler, remaining: times });
  }

  operationsCalled(name: string) {
    return this.calls.filter((c) => c.operation === name);
  }

  fetch = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    const operation = /query\s+(\w+)/.exec(body.query)?.[1] ?? "unknown";
    this.calls.push({ operation, variables: body.variables });

    const failure = this.failures.find((f) => f.remaining > 0 && (f.operation === "*" || f.operation === operation));
    if (failure) {
      failure.remaining--;
      return failure.handler();
    }

    const v = body.variables;
    switch (operation) {
      case "SyncProducts":
        return json({ products: this.page([...this.products.values()], v, (p) => this.truncateProduct(p)) });
      case "SyncOrders":
        return json({ orders: this.page([...this.orders.values()], v, (o) => this.truncateOrder(o)) });
      case "ProductVariantsPage": {
        const p = this.products.get(String(v.id))!;
        return json({ node: { variants: this.slice(p.variants.nodes, v.after as string | null, 100) } });
      }
      case "OrderLineItemsPage": {
        const o = this.orders.get(String(v.id))!;
        return json({ node: { lineItems: this.slice(o.lineItems.nodes, v.after as string | null, 100) } });
      }
      case "OrdersCount": {
        // Supports exactly the reconciliation filter: processed_at:>='A' processed_at:<'B'
        const m = /^processed_at:>='([^']+)' processed_at:<'([^']+)'$/.exec(String(v.query));
        if (!m) throw new Error(`fake shopify: unsupported count query ${String(v.query)}`);
        const [from, to] = [new Date(m[1]).getTime(), new Date(m[2]).getTime()];
        const count = [...this.orders.values()].filter((o) => {
          const t = new Date(o.processedAt).getTime();
          return t >= from && t < to;
        }).length;
        return json({ ordersCount: { count, precision: "EXACT" } });
      }
      default:
        throw new Error(`fake shopify: unexpected operation ${operation}`);
    }
  };

  private page<T extends { updatedAt: string }>(all: T[], v: Record<string, unknown>, shape: (t: T) => T) {
    const filtered = applyFilter(all, (v.query as string | null) ?? null).sort((a, b) =>
      a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0,
    );
    const start = decode(v.after as string | null);
    const first = Number(v.first);
    const nodes = filtered.slice(start, start + first).map(shape);
    const end = start + nodes.length;
    return { pageInfo: { hasNextPage: end < filtered.length, endCursor: nodes.length ? encode(end) : null }, nodes };
  }

  private slice<T>(all: T[], after: string | null, first: number) {
    const start = decode(after);
    const nodes = all.slice(start, start + first);
    const end = start + nodes.length;
    return { pageInfo: { hasNextPage: end < all.length, endCursor: encode(end) }, nodes };
  }

  private truncateProduct(p: ProductDTO): ProductDTO {
    return { ...p, variants: this.slice(p.variants.nodes, null, NESTED_VARIANT_LIMIT) };
  }

  private truncateOrder(o: OrderDTO): OrderDTO {
    return { ...o, lineItems: this.slice(o.lineItems.nodes, null, NESTED_LINE_ITEM_LIMIT) };
  }
}
