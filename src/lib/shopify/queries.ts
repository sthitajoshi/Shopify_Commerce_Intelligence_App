import { z } from "zod";

/**
 * GraphQL operations (Admin API 2026-10) and Zod schemas for their responses (Shopify DTOs).
 *
 * Privacy: we request NO customer personal data (no customer, email, phone, addresses).
 * Cost: page sizes are chosen so the static query cost stays well under Shopify's 1,000-point
 * single-query limit (cost ~ first x nested first). Nested connections that overflow their
 * first page are fetched with the *_PAGE queries via node(id:).
 */

// ---------------------------------------------------------------------------------------------
// Shared fragments + schemas
// ---------------------------------------------------------------------------------------------
const MONEY_FRAGMENT = /* GraphQL */ `
  fragment Money on MoneyBag {
    shopMoney {
      amount
      currencyCode
    }
  }
`;

const PAGE_INFO = /* GraphQL */ `
  pageInfo {
    hasNextPage
    endCursor
  }
`;

export const MoneyBagSchema = z.object({
  shopMoney: z.object({ amount: z.string(), currencyCode: z.string().length(3) }),
});
export type MoneyBagDTO = z.infer<typeof MoneyBagSchema>;

export const PageInfoSchema = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
export type PageInfoDTO = z.infer<typeof PageInfoSchema>;

const connection = <T extends z.ZodType>(node: T) => z.object({ pageInfo: PageInfoSchema, nodes: z.array(node) });

// ---------------------------------------------------------------------------------------------
// Shop
// ---------------------------------------------------------------------------------------------
export const SHOP_QUERY = /* GraphQL */ `
  query ShopInfo {
    shop {
      name
      myshopifyDomain
      currencyCode
      ianaTimezone
    }
  }
`;

export const ShopInfoSchema = z.object({
  shop: z.object({
    name: z.string(),
    myshopifyDomain: z.string(),
    currencyCode: z.string().length(3),
    ianaTimezone: z.string().min(1),
  }),
});
export type ShopInfoDTO = z.infer<typeof ShopInfoSchema>["shop"];

// ---------------------------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------------------------
export const PRODUCT_PAGE_SIZE = 20;
const VARIANTS_FIRST = 25;

const VARIANT_FRAGMENT = /* GraphQL */ `
  fragment VariantFields on ProductVariant {
    id
    sku
    title
    price
  }
`;

export const VariantSchema = z.object({
  id: z.string(),
  sku: z.string().nullable(),
  title: z.string(),
  price: z.string(),
});
export type VariantDTO = z.infer<typeof VariantSchema>;

export const ProductSchema = z.object({
  id: z.string(),
  title: z.string(),
  productType: z.string(),
  vendor: z.string(),
  status: z.string(),
  updatedAt: z.string(),
  category: z.object({ name: z.string() }).nullable(),
  variants: connection(VariantSchema),
});
export type ProductDTO = z.infer<typeof ProductSchema>;

export const PRODUCTS_QUERY = /* GraphQL */ `
  query SyncProducts($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      ${PAGE_INFO}
      nodes {
        id
        title
        productType
        vendor
        status
        updatedAt
        category {
          name
        }
        variants(first: ${VARIANTS_FIRST}) {
          ${PAGE_INFO}
          nodes {
            ...VariantFields
          }
        }
      }
    }
  }
  ${VARIANT_FRAGMENT}
`;

export const ProductsPageSchema = z.object({ products: connection(ProductSchema) });

export const PRODUCT_VARIANTS_PAGE_QUERY = /* GraphQL */ `
  query ProductVariantsPage($id: ID!, $after: String) {
    node(id: $id) {
      ... on Product {
        variants(first: 100, after: $after) {
          ${PAGE_INFO}
          nodes {
            ...VariantFields
          }
        }
      }
    }
  }
  ${VARIANT_FRAGMENT}
`;
export const ProductVariantsPageSchema = z.object({ node: z.object({ variants: connection(VariantSchema) }) });

// ---------------------------------------------------------------------------------------------
// Orders (+ line items, discounts, taxes, refunds)
// ---------------------------------------------------------------------------------------------
export const ORDER_PAGE_SIZE = 10;
const LINE_ITEMS_FIRST = 25;
const REFUND_LINES_FIRST = 25;
const REFUND_SHIPPING_FIRST = 5;
const REFUND_ADJUSTMENTS_FIRST = 5;

const LINE_ITEM_FRAGMENT = /* GraphQL */ `
  fragment LineItemFields on LineItem {
    id
    sku
    name
    quantity
    currentQuantity
    variant {
      id
    }
    product {
      id
    }
    originalUnitPriceSet {
      ...Money
    }
    discountAllocations {
      allocatedAmountSet {
        ...Money
      }
    }
    taxLines {
      priceSet {
        ...Money
      }
    }
  }
`;

export const LineItemSchema = z.object({
  id: z.string(),
  sku: z.string().nullable(),
  name: z.string(),
  quantity: z.number().int(),
  currentQuantity: z.number().int(),
  variant: z.object({ id: z.string() }).nullable(),
  product: z.object({ id: z.string() }).nullable(),
  originalUnitPriceSet: MoneyBagSchema,
  discountAllocations: z.array(z.object({ allocatedAmountSet: MoneyBagSchema })),
  taxLines: z.array(z.object({ priceSet: MoneyBagSchema })),
});
export type LineItemDTO = z.infer<typeof LineItemSchema>;

const REFUND_LINE_FRAGMENT = /* GraphQL */ `
  fragment RefundLineFields on RefundLineItem {
    id
    quantity
    restockType
    subtotalSet {
      ...Money
    }
    totalTaxSet {
      ...Money
    }
    lineItem {
      id
      sku
    }
  }
`;

export const RefundLineSchema = z.object({
  id: z.string().nullable(), // nullable in the 2026-10 schema
  quantity: z.number().int(),
  restockType: z.string().nullable(),
  subtotalSet: MoneyBagSchema,
  totalTaxSet: MoneyBagSchema,
  lineItem: z.object({ id: z.string(), sku: z.string().nullable() }),
});
export type RefundLineDTO = z.infer<typeof RefundLineSchema>;

export const RefundShippingLineSchema = z.object({ subtotalAmountSet: MoneyBagSchema });
export const OrderAdjustmentSchema = z.object({ amountSet: MoneyBagSchema, reason: z.string().nullable() });

const REFUND_FRAGMENT = /* GraphQL */ `
  fragment RefundFields on Refund {
    id
    processedAt
    createdAt
    totalRefundedSet {
      ...Money
    }
    refundLineItems(first: ${REFUND_LINES_FIRST}) {
      ${PAGE_INFO}
      nodes {
        ...RefundLineFields
      }
    }
    refundShippingLines(first: ${REFUND_SHIPPING_FIRST}) {
      ${PAGE_INFO}
      nodes {
        subtotalAmountSet {
          ...Money
        }
      }
    }
    orderAdjustments(first: ${REFUND_ADJUSTMENTS_FIRST}) {
      ${PAGE_INFO}
      nodes {
        amountSet {
          ...Money
        }
        reason
      }
    }
  }
`;

export const RefundSchema = z.object({
  id: z.string(),
  processedAt: z.string(),
  createdAt: z.string().nullable(),
  totalRefundedSet: MoneyBagSchema,
  refundLineItems: connection(RefundLineSchema),
  refundShippingLines: connection(RefundShippingLineSchema),
  orderAdjustments: connection(OrderAdjustmentSchema),
});
export type RefundDTO = z.infer<typeof RefundSchema>;

export const OrderSchema = z.object({
  id: z.string(),
  name: z.string(),
  processedAt: z.string(),
  updatedAt: z.string(),
  cancelledAt: z.string().nullable(),
  test: z.boolean(),
  displayFinancialStatus: z.string().nullable(),
  currencyCode: z.string().length(3),
  subtotalPriceSet: MoneyBagSchema.nullable(),
  totalDiscountsSet: MoneyBagSchema.nullable(),
  totalTaxSet: MoneyBagSchema.nullable(),
  totalShippingPriceSet: MoneyBagSchema,
  lineItems: connection(LineItemSchema),
  refunds: z.array(RefundSchema),
});
export type OrderDTO = z.infer<typeof OrderSchema>;

export const ORDERS_QUERY = /* GraphQL */ `
  query SyncOrders($first: Int!, $after: String, $query: String) {
    orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      ${PAGE_INFO}
      nodes {
        id
        name
        processedAt
        updatedAt
        cancelledAt
        test
        displayFinancialStatus
        currencyCode
        subtotalPriceSet {
          ...Money
        }
        totalDiscountsSet {
          ...Money
        }
        totalTaxSet {
          ...Money
        }
        totalShippingPriceSet {
          ...Money
        }
        lineItems(first: ${LINE_ITEMS_FIRST}) {
          ${PAGE_INFO}
          nodes {
            ...LineItemFields
          }
        }
        refunds {
          ...RefundFields
        }
      }
    }
  }
  ${LINE_ITEM_FRAGMENT}
  ${REFUND_FRAGMENT}
  ${REFUND_LINE_FRAGMENT}
  ${MONEY_FRAGMENT}
`;

export const OrdersPageSchema = z.object({ orders: connection(OrderSchema) });

// Overflow pages for nested connections ------------------------------------------------------
export const ORDER_LINE_ITEMS_PAGE_QUERY = /* GraphQL */ `
  query OrderLineItemsPage($id: ID!, $after: String) {
    node(id: $id) {
      ... on Order {
        lineItems(first: 100, after: $after) {
          ${PAGE_INFO}
          nodes {
            ...LineItemFields
          }
        }
      }
    }
  }
  ${LINE_ITEM_FRAGMENT}
  ${MONEY_FRAGMENT}
`;
export const OrderLineItemsPageSchema = z.object({ node: z.object({ lineItems: connection(LineItemSchema) }) });

export const REFUND_LINES_PAGE_QUERY = /* GraphQL */ `
  query RefundLinesPage($id: ID!, $after: String) {
    node(id: $id) {
      ... on Refund {
        refundLineItems(first: 100, after: $after) {
          ${PAGE_INFO}
          nodes {
            ...RefundLineFields
          }
        }
      }
    }
  }
  ${REFUND_LINE_FRAGMENT}
  ${MONEY_FRAGMENT}
`;
export const RefundLinesPageSchema = z.object({ node: z.object({ refundLineItems: connection(RefundLineSchema) }) });

export const REFUND_SHIPPING_PAGE_QUERY = /* GraphQL */ `
  query RefundShippingPage($id: ID!, $after: String) {
    node(id: $id) {
      ... on Refund {
        refundShippingLines(first: 50, after: $after) {
          ${PAGE_INFO}
          nodes {
            subtotalAmountSet {
              ...Money
            }
          }
        }
      }
    }
  }
  ${MONEY_FRAGMENT}
`;
export const RefundShippingPageSchema = z.object({
  node: z.object({ refundShippingLines: connection(RefundShippingLineSchema) }),
});

export const REFUND_ADJUSTMENTS_PAGE_QUERY = /* GraphQL */ `
  query RefundAdjustmentsPage($id: ID!, $after: String) {
    node(id: $id) {
      ... on Refund {
        orderAdjustments(first: 50, after: $after) {
          ${PAGE_INFO}
          nodes {
            amountSet {
              ...Money
            }
            reason
          }
        }
      }
    }
  }
  ${MONEY_FRAGMENT}
`;
export const RefundAdjustmentsPageSchema = z.object({
  node: z.object({ orderAdjustments: connection(OrderAdjustmentSchema) }),
});

// ---------------------------------------------------------------------------------------------
// Reconciliation: independent order count from the source (read_orders scope).
// `limit: null` removes the default 10,000 cap (2025-07+); precision is EXACT or AT_LEAST.
// ---------------------------------------------------------------------------------------------
export const ORDERS_COUNT_QUERY = /* GraphQL */ `
  query OrdersCount($query: String) {
    ordersCount(query: $query, limit: null) {
      count
      precision
    }
  }
`;

export const OrdersCountSchema = z.object({
  ordersCount: z.object({ count: z.number().int().nonnegative(), precision: z.enum(["EXACT", "AT_LEAST"]) }),
});
