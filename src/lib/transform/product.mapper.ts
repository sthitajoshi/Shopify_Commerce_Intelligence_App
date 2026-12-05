import type { ProductDTO } from "@/lib/shopify/queries";
import { normalizeSku, parseGid } from "@/lib/transform/ids";
import { validateProductRecord } from "@/lib/transform/validate";
import { money, toDecimalString } from "@/lib/utils/money";
import type { ProductRecord } from "@/types/domain";

const DEFAULT_VARIANT_TITLE = "Default Title";
export const UNCATEGORIZED = "Uncategorized";

/**
 * Category precedence: Shopify Standard Product Taxonomy category -> merchant's productType ->
 * "Uncategorized". The taxonomy category is consistent across stores; productType is free text.
 */
export function resolveCategory(product: Pick<ProductDTO, "category" | "productType">): string {
  return product.category?.name?.trim() || product.productType.trim() || UNCATEGORIZED;
}

/** One Shopify product -> one canonical record per variant (the SKU grain). */
export function mapProduct(product: ProductDTO): ProductRecord[] {
  const externalProductId = parseGid(product.id, "Product");
  const category = resolveCategory(product);
  return product.variants.nodes.map((variant) =>
    validateProductRecord({
      externalProductId,
      externalVariantId: parseGid(variant.id, "ProductVariant"),
      sku: normalizeSku(variant.sku),
      productName: product.title,
      variantTitle: variant.title === DEFAULT_VARIANT_TITLE ? null : variant.title,
      category,
      vendor: product.vendor.trim() || null,
      price: toDecimalString(money(variant.price)),
      productStatus: product.status,
      sourceUpdatedAt: new Date(product.updatedAt),
    }),
  );
}
