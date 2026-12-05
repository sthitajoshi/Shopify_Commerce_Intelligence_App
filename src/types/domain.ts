import type { DecimalString } from "@/lib/utils/money";

/**
 * Canonical, channel-agnostic domain records produced by the transform layer and consumed by
 * persistence. Nothing here references Shopify types: a WooCommerce connector would produce the
 * same shapes. Money is DecimalString; timestamps are Date (UTC instants).
 */

export interface ProductRecord {
  externalProductId: string;
  externalVariantId: string;
  sku: string | null;
  productName: string;
  variantTitle: string | null;
  category: string;
  vendor: string | null;
  price: DecimalString;
  productStatus: string;
  sourceUpdatedAt: Date;
}

export interface OrderRecord {
  externalOrderId: string;
  orderNumber: string;
  orderDate: Date;
  currency: string;
  financialStatus: string | null;
  cancelledAt: Date | null;
  isTest: boolean;
  subtotal: DecimalString;
  totalDiscount: DecimalString;
  totalTax: DecimalString;
  shipping: DecimalString;
  sourceUpdatedAt: Date;
}

export interface OrderItemRecord {
  externalLineItemId: string;
  externalProductId: string | null;
  externalVariantId: string | null;
  sku: string | null;
  productName: string;
  quantity: number;
  currentQuantity: number;
  unitPrice: DecimalString;
  grossSales: DecimalString;
  discount: DecimalString;
  tax: DecimalString;
  currency: string;
}

export interface RefundItemRecord {
  externalRefundLineId: string;
  externalLineItemId: string;
  refundDate: Date;
  sku: string | null;
  refundQuantity: number;
  refundAmount: DecimalString; // merchandise, after discounts, excluding tax
  refundTax: DecimalString;
  restockType: string | null;
  currency: string;
}

export interface RefundRecord {
  externalRefundId: string;
  refundDate: Date;
  totalRefunded: DecimalString;
  shippingRefunded: DecimalString;
  adjustmentsAmount: DecimalString;
  currency: string;
  items: RefundItemRecord[];
}

/** An order with everything that must be committed atomically with it. */
export interface OrderBundle {
  order: OrderRecord;
  items: OrderItemRecord[];
  refunds: RefundRecord[];
}

export interface UpsertCounts {
  inserted: number;
  updated: number;
  unchanged: number;
}
