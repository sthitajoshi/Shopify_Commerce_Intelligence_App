import { ShopifyApiError } from "@/lib/errors";
import type { LineItemDTO, MoneyBagDTO, OrderDTO, RefundDTO } from "@/lib/shopify/queries";
import { normalizeSku, parseGid } from "@/lib/transform/ids";
import { validateOrderBundle } from "@/lib/transform/validate";
import { money, sumMoney, toDecimalString } from "@/lib/utils/money";
import type { OrderBundle, OrderItemRecord, RefundItemRecord, RefundRecord } from "@/types/domain";

/**
 * Shopify order DTO -> canonical OrderBundle (order + items + refunds + refund items).
 *
 * Money: always `shopMoney` (store currency), never presentment money, so every amount of a
 * store is in one currency and can be aggregated.
 *
 * Metric-relevant decisions (see docs/METRICS.md):
 *  - grossSales = originalUnitPrice x quantity (ORIGINAL quantity, before edits/refunds), as Shopify reports.
 *  - discount   = sum(discountAllocations). Allocations already include each line's share of
 *                 order-level (cart) discounts, so order.totalDiscounts is NOT added again.
 *  - refundAmount = refundLineItem.subtotalSet: merchandise value after discounts, excl. tax.
 *    With Net = Gross - Discounts - Returns, a fully refunded discounted line nets to exactly 0.
 *  - refundDate = refund.processedAt (non-null; createdAt is nullable in 2026-10).
 */
export function mapOrder(dto: OrderDTO): OrderBundle {
  const currency = dto.currencyCode;
  const amount = (bag: MoneyBagDTO | null | undefined) => {
    if (!bag) return money(0);
    if (bag.shopMoney.currencyCode !== currency) {
      throw new ShopifyApiError(
        "CURRENCY_MISMATCH",
        `Order ${dto.name}: shop money in ${bag.shopMoney.currencyCode}, order currency ${currency}`,
      );
    }
    return money(bag.shopMoney.amount);
  };

  const items = dto.lineItems.nodes.map((line) => mapLineItem(line, currency, amount));
  const lineSkus = new Map(items.map((i) => [i.externalLineItemId, i.sku]));
  const refunds = dto.refunds.map((refund) => mapRefund(refund, currency, amount, lineSkus));

  return validateOrderBundle({
    order: {
      externalOrderId: parseGid(dto.id, "Order"),
      orderNumber: dto.name,
      orderDate: new Date(dto.processedAt),
      currency,
      financialStatus: dto.displayFinancialStatus,
      cancelledAt: dto.cancelledAt ? new Date(dto.cancelledAt) : null,
      isTest: dto.test,
      subtotal: toDecimalString(amount(dto.subtotalPriceSet)),
      totalDiscount: toDecimalString(amount(dto.totalDiscountsSet)),
      totalTax: toDecimalString(amount(dto.totalTaxSet)),
      shipping: toDecimalString(amount(dto.totalShippingPriceSet)),
      sourceUpdatedAt: new Date(dto.updatedAt),
    },
    items,
    refunds,
  });
}

type AmountFn = (bag: MoneyBagDTO | null | undefined) => ReturnType<typeof money>;

function mapLineItem(line: LineItemDTO, currency: string, amount: AmountFn): OrderItemRecord {
  const unitPrice = amount(line.originalUnitPriceSet);
  return {
    externalLineItemId: parseGid(line.id, "LineItem"),
    externalProductId: line.product ? parseGid(line.product.id, "Product") : null,
    externalVariantId: line.variant ? parseGid(line.variant.id, "ProductVariant") : null,
    sku: normalizeSku(line.sku),
    productName: line.name,
    quantity: line.quantity,
    currentQuantity: line.currentQuantity,
    unitPrice: toDecimalString(unitPrice),
    grossSales: toDecimalString(unitPrice.times(line.quantity)),
    discount: toDecimalString(sumMoney(line.discountAllocations.map((d) => amount(d.allocatedAmountSet)))),
    tax: toDecimalString(sumMoney(line.taxLines.map((t) => amount(t.priceSet)))),
    currency,
  };
}

function mapRefund(
  refund: RefundDTO,
  currency: string,
  amount: AmountFn,
  lineSkus: Map<string, string | null>,
): RefundRecord {
  const externalRefundId = parseGid(refund.id, "Refund");
  const refundDate = new Date(refund.processedAt);
  const usedLineIds = new Set<string>();

  const items: RefundItemRecord[] = refund.refundLineItems.nodes.map((line) => {
    const externalLineItemId = parseGid(line.lineItem.id, "LineItem");
    return {
      externalRefundLineId: refundLineId(line.id, externalRefundId, externalLineItemId, usedLineIds),
      externalLineItemId,
      refundDate,
      sku: normalizeSku(line.lineItem.sku) ?? lineSkus.get(externalLineItemId) ?? null,
      refundQuantity: line.quantity,
      refundAmount: toDecimalString(amount(line.subtotalSet)),
      refundTax: toDecimalString(amount(line.totalTaxSet)),
      restockType: line.restockType,
      currency,
    };
  });

  return {
    externalRefundId,
    refundDate,
    totalRefunded: toDecimalString(amount(refund.totalRefundedSet)),
    shippingRefunded: toDecimalString(
      sumMoney(refund.refundShippingLines.nodes.map((s) => amount(s.subtotalAmountSet))),
    ),
    adjustmentsAmount: toDecimalString(sumMoney(refund.orderAdjustments.nodes.map((a) => amount(a.amountSet)))),
    currency,
    items,
  };
}

/**
 * RefundLineItem.id is nullable in the 2026-10 schema. When absent we derive a stable key from
 * (refund id, line item id): refunds are immutable once created, so the key never changes between
 * syncs, which is what idempotency needs. A suffix disambiguates the rare case of the same line
 * appearing twice in one refund (e.g. restocked to two locations).
 */
function refundLineId(id: string | null, refundId: string, lineItemId: string, used: Set<string>): string {
  if (id) return parseGid(id, "RefundLineItem");
  let key = `${refundId}:${lineItemId}`;
  for (let n = 2; used.has(key); n++) key = `${refundId}:${lineItemId}:${n}`;
  used.add(key);
  return key;
}
