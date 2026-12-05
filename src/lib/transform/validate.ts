import { z } from "zod";
import { ShopifyApiError } from "@/lib/errors";
import type { OrderBundle, ProductRecord } from "@/types/domain";

/**
 * Last line of defence before the database: mapped records must satisfy domain invariants.
 * A violation means a source-data or mapping bug; failing loudly is better than persisting
 * numbers that silently corrupt the metrics.
 */
const decimal = z.string().regex(/^-?\d+\.\d{4}$/, "expected a 4-dp decimal string");
const nonNegative = decimal.refine((v) => !v.startsWith("-"), "must be >= 0");
const currency = z.string().regex(/^[A-Z]{3}$/);
const date = z.date().refine((d) => !Number.isNaN(d.getTime()), "invalid date");

const ProductRecordSchema = z.object({
  externalProductId: z.string().min(1),
  externalVariantId: z.string().min(1),
  sku: z.string().min(1).nullable(),
  productName: z.string(),
  variantTitle: z.string().nullable(),
  category: z.string().min(1),
  vendor: z.string().nullable(),
  price: nonNegative,
  productStatus: z.string().min(1),
  sourceUpdatedAt: date,
});

const OrderBundleSchema = z
  .object({
    order: z.object({
      externalOrderId: z.string().min(1),
      orderNumber: z.string().min(1),
      orderDate: date,
      currency,
      financialStatus: z.string().nullable(),
      cancelledAt: date.nullable(),
      isTest: z.boolean(),
      subtotal: decimal,
      totalDiscount: nonNegative,
      totalTax: decimal,
      shipping: decimal,
      sourceUpdatedAt: date,
    }),
    items: z.array(
      z.object({
        externalLineItemId: z.string().min(1),
        externalProductId: z.string().nullable(),
        externalVariantId: z.string().nullable(),
        sku: z.string().min(1).nullable(),
        productName: z.string(),
        quantity: z.number().int().nonnegative(),
        currentQuantity: z.number().int().nonnegative(),
        unitPrice: nonNegative,
        grossSales: nonNegative,
        discount: nonNegative,
        tax: decimal,
        currency,
      }),
    ),
    refunds: z.array(
      z.object({
        externalRefundId: z.string().min(1),
        refundDate: date,
        totalRefunded: decimal,
        shippingRefunded: decimal,
        adjustmentsAmount: decimal,
        currency,
        items: z.array(
          z.object({
            externalRefundLineId: z.string().min(1),
            externalLineItemId: z.string().min(1),
            refundDate: date,
            sku: z.string().min(1).nullable(),
            refundQuantity: z.number().int().nonnegative(),
            refundAmount: decimal,
            refundTax: decimal,
            restockType: z.string().nullable(),
            currency,
          }),
        ),
      }),
    ),
  })
  .superRefine((bundle, ctx) => {
    const lineIds = new Set(bundle.items.map((i) => i.externalLineItemId));
    for (const refund of bundle.refunds) {
      for (const item of refund.items) {
        if (!lineIds.has(item.externalLineItemId)) {
          ctx.addIssue({
            code: "custom",
            message: `Refund ${refund.externalRefundId} references unknown line item ${item.externalLineItemId}`,
          });
        }
      }
    }
  });

function fail(kind: string, error: z.ZodError): never {
  throw new ShopifyApiError("MAPPING_VALIDATION_ERROR", `Invalid ${kind} after transformation`, {
    details: { issues: error.issues.slice(0, 5).map((i) => ({ path: i.path.join("."), message: i.message })) },
  });
}

export function validateProductRecord(record: ProductRecord): ProductRecord {
  const parsed = ProductRecordSchema.safeParse(record);
  if (!parsed.success) fail("product", parsed.error);
  return record;
}

export function validateOrderBundle(bundle: OrderBundle): OrderBundle {
  const parsed = OrderBundleSchema.safeParse(bundle);
  if (!parsed.success) fail("order", parsed.error);
  return bundle;
}
