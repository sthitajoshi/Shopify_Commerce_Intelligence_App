import { ShopifyApiError } from "@/lib/errors";

/**
 * Shopify global IDs look like "gid://shopify/Order/5512345678901". We store the numeric part as
 * TEXT (it can exceed Number.MAX_SAFE_INTEGER, and text keeps the model channel-agnostic). The full
 * GID is reconstructible as `gid://shopify/<Type>/<id>`.
 */
const GID_RE = /^gid:\/\/shopify\/([A-Za-z]+)\/([^/?]+)(?:\?.*)?$/;

export function parseGid(gid: string, expectedType?: string): string {
  const match = GID_RE.exec(gid);
  if (!match) throw new ShopifyApiError("SHOPIFY_CONTRACT_ERROR", `Unexpected Shopify ID format: ${gid}`);
  const [, type, id] = match;
  if (expectedType && type !== expectedType) {
    throw new ShopifyApiError("SHOPIFY_CONTRACT_ERROR", `Expected a ${expectedType} ID, got ${type}`);
  }
  return id;
}

export function toGid(type: string, id: string): string {
  return `gid://shopify/${type}/${id}`;
}

/** Trim; empty / whitespace-only SKUs become NULL so they never merge into one fake "" SKU. */
export function normalizeSku(sku: string | null | undefined): string | null {
  const trimmed = sku?.trim();
  return trimmed ? trimmed : null;
}
