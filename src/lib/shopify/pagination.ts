import type { z } from "zod";
import type { ShopifyGraphQLClient } from "@/lib/shopify/client";
import {
  ORDER_LINE_ITEMS_PAGE_QUERY,
  ORDER_PAGE_SIZE,
  OrderLineItemsPageSchema,
  ORDERS_QUERY,
  OrdersPageSchema,
  PRODUCT_PAGE_SIZE,
  PRODUCT_VARIANTS_PAGE_QUERY,
  PRODUCTS_QUERY,
  ProductsPageSchema,
  ProductVariantsPageSchema,
  REFUND_ADJUSTMENTS_PAGE_QUERY,
  REFUND_LINES_PAGE_QUERY,
  REFUND_SHIPPING_PAGE_QUERY,
  RefundAdjustmentsPageSchema,
  RefundLinesPageSchema,
  RefundShippingPageSchema,
  type OrderDTO,
  type PageInfoDTO,
  type ProductDTO,
} from "@/lib/shopify/queries";

/**
 * Cursor-based pagination. Top-level pages are returned one at a time so the sync engine can
 * checkpoint after each page; nested connections (variants, line items, refund lines, ...) are
 * drained completely so every returned DTO is whole before it is mapped.
 */

interface Connection<T> {
  pageInfo: PageInfoDTO;
  nodes: T[];
}

/** Follows a nested connection on node(id:) until hasNextPage is false. */
async function drainNested<T, D>(
  client: ShopifyGraphQLClient,
  query: string,
  id: string,
  first: Connection<T>,
  schema: z.ZodType<D>,
  pick: (data: D) => Connection<T>,
): Promise<T[]> {
  const nodes = [...first.nodes];
  let pageInfo = first.pageInfo;
  while (pageInfo.hasNextPage && pageInfo.endCursor) {
    const page = pick(await client.request(query, { id, after: pageInfo.endCursor }, schema));
    nodes.push(...page.nodes);
    pageInfo = page.pageInfo;
  }
  return nodes;
}

const complete = <T>(nodes: T[]): Connection<T> => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

export interface Page<T> {
  nodes: T[];
  pageInfo: PageInfoDTO;
}

export async function fetchProductsPage(
  client: ShopifyGraphQLClient,
  args: { after: string | null; query: string | null },
): Promise<Page<ProductDTO>> {
  const data = await client.request(
    PRODUCTS_QUERY,
    { first: PRODUCT_PAGE_SIZE, after: args.after, query: args.query },
    ProductsPageSchema,
  );
  const nodes: ProductDTO[] = [];
  for (const product of data.products.nodes) {
    const variants = await drainNested(
      client,
      PRODUCT_VARIANTS_PAGE_QUERY,
      product.id,
      product.variants,
      ProductVariantsPageSchema,
      (d) => d.node.variants,
    );
    nodes.push({ ...product, variants: complete(variants) });
  }
  return { nodes, pageInfo: data.products.pageInfo };
}

export async function fetchOrdersPage(
  client: ShopifyGraphQLClient,
  args: { after: string | null; query: string | null },
): Promise<Page<OrderDTO>> {
  const data = await client.request(
    ORDERS_QUERY,
    { first: ORDER_PAGE_SIZE, after: args.after, query: args.query },
    OrdersPageSchema,
  );
  const nodes: OrderDTO[] = [];
  for (const order of data.orders.nodes) {
    const lineItems = await drainNested(
      client,
      ORDER_LINE_ITEMS_PAGE_QUERY,
      order.id,
      order.lineItems,
      OrderLineItemsPageSchema,
      (d) => d.node.lineItems,
    );
    const refunds = [];
    for (const refund of order.refunds) {
      const [lines, shipping, adjustments] = [
        await drainNested(
          client,
          REFUND_LINES_PAGE_QUERY,
          refund.id,
          refund.refundLineItems,
          RefundLinesPageSchema,
          (d) => d.node.refundLineItems,
        ),
        await drainNested(
          client,
          REFUND_SHIPPING_PAGE_QUERY,
          refund.id,
          refund.refundShippingLines,
          RefundShippingPageSchema,
          (d) => d.node.refundShippingLines,
        ),
        await drainNested(
          client,
          REFUND_ADJUSTMENTS_PAGE_QUERY,
          refund.id,
          refund.orderAdjustments,
          RefundAdjustmentsPageSchema,
          (d) => d.node.orderAdjustments,
        ),
      ];
      refunds.push({
        ...refund,
        refundLineItems: complete(lines),
        refundShippingLines: complete(shipping),
        orderAdjustments: complete(adjustments),
      });
    }
    nodes.push({ ...order, lineItems: complete(lineItems), refunds });
  }
  return { nodes, pageInfo: data.orders.pageInfo };
}
