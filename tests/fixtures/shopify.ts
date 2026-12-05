/**
 * TEST-ONLY builders for Shopify Admin API response shapes (DTOs).
 * These are synthetic fixtures for automated tests and are never loaded by the application.
 */
import type { LineItemDTO, MoneyBagDTO, OrderDTO, ProductDTO, RefundDTO, VariantDTO } from "@/lib/shopify/queries";

export const bag = (amount: string, currencyCode = "USD"): MoneyBagDTO => ({ shopMoney: { amount, currencyCode } });
const done = <T>(nodes: T[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

export function variant(id: number, overrides: Partial<VariantDTO> = {}): VariantDTO {
  return {
    id: `gid://shopify/ProductVariant/${id}`,
    sku: `SKU-${id}`,
    title: "Default Title",
    price: "10.00",
    ...overrides,
  };
}

export function product(
  id: number,
  overrides: Partial<Omit<ProductDTO, "variants">> & { variants?: VariantDTO[] } = {},
): ProductDTO {
  const { variants, ...rest } = overrides;
  return {
    id: `gid://shopify/Product/${id}`,
    title: `Product ${id}`,
    productType: "Apparel",
    vendor: "Acme",
    status: "ACTIVE",
    updatedAt: "2026-11-20T10:00:00Z",
    category: null,
    variants: done(variants ?? [variant(id * 10)]),
    ...rest,
  };
}

export interface LineSpec {
  id: number;
  unitPrice: string;
  quantity: number;
  currentQuantity?: number;
  sku?: string | null;
  variantId?: number | null;
  productId?: number | null;
  discounts?: string[];
  taxes?: string[];
  name?: string;
  currency?: string;
}

export function lineItem(spec: LineSpec): LineItemDTO {
  const currency = spec.currency ?? "USD";
  return {
    id: `gid://shopify/LineItem/${spec.id}`,
    sku: spec.sku === undefined ? `SKU-${spec.variantId ?? spec.id}` : spec.sku,
    name: spec.name ?? `Item ${spec.id}`,
    quantity: spec.quantity,
    currentQuantity: spec.currentQuantity ?? spec.quantity,
    variant: spec.variantId === null ? null : { id: `gid://shopify/ProductVariant/${spec.variantId ?? spec.id}` },
    product: spec.productId === null ? null : { id: `gid://shopify/Product/${spec.productId ?? 1}` },
    originalUnitPriceSet: bag(spec.unitPrice, currency),
    discountAllocations: (spec.discounts ?? []).map((a) => ({ allocatedAmountSet: bag(a, currency) })),
    taxLines: (spec.taxes ?? []).map((a) => ({ priceSet: bag(a, currency) })),
  };
}

export interface RefundSpec {
  id: number;
  processedAt: string;
  lines?: {
    id?: number | null;
    lineItemId: number;
    quantity: number;
    subtotal: string;
    tax?: string;
    sku?: string | null;
  }[];
  shipping?: string[];
  adjustments?: string[];
  total?: string;
}

export function refund(spec: RefundSpec): RefundDTO {
  return {
    id: `gid://shopify/Refund/${spec.id}`,
    processedAt: spec.processedAt,
    createdAt: spec.processedAt,
    totalRefundedSet: bag(spec.total ?? "0.00"),
    refundLineItems: done(
      (spec.lines ?? []).map((l) => ({
        id: l.id === null ? null : `gid://shopify/RefundLineItem/${l.id ?? spec.id * 100 + l.lineItemId}`,
        quantity: l.quantity,
        restockType: "NO_RESTOCK",
        subtotalSet: bag(l.subtotal),
        totalTaxSet: bag(l.tax ?? "0.00"),
        lineItem: { id: `gid://shopify/LineItem/${l.lineItemId}`, sku: l.sku === undefined ? null : l.sku },
      })),
    ),
    refundShippingLines: done((spec.shipping ?? []).map((a) => ({ subtotalAmountSet: bag(a) }))),
    orderAdjustments: done((spec.adjustments ?? []).map((a) => ({ amountSet: bag(a), reason: "REFUND_DISCREPANCY" }))),
  };
}

export function order(
  id: number,
  overrides: Partial<Omit<OrderDTO, "lineItems">> & { lines?: LineSpec[] } = {},
): OrderDTO {
  const { lines, ...rest } = overrides;
  return {
    id: `gid://shopify/Order/${id}`,
    name: `#${1000 + id}`,
    processedAt: "2026-11-25T15:00:00Z",
    updatedAt: "2026-11-25T15:00:00Z",
    cancelledAt: null,
    test: false,
    displayFinancialStatus: "PAID",
    currencyCode: "USD",
    subtotalPriceSet: bag("0.00"),
    totalDiscountsSet: bag("0.00"),
    totalTaxSet: bag("0.00"),
    totalShippingPriceSet: bag("0.00"),
    lineItems: done((lines ?? [{ id: id * 10, unitPrice: "10.00", quantity: 1 }]).map(lineItem)),
    refunds: [],
    ...rest,
  };
}
