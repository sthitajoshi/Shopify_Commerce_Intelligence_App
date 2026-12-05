/**
 * Seeds a Shopify DEVELOPMENT store with realistic commerce data through the real Admin API:
 * a small catalog (multi-variant products, a missing SKU), ~40 orders backdated over the last
 * 28 days, line + cart discounts, shipping, partial refunds, a shipping-only refund and one test order.
 *
 * This is the source data our app then synchronizes. It is NOT mock data inside our app.
 *
 * Uses a SEPARATE "seed" app (write_products, write_orders) authenticated with the client
 * credentials grant, so the analytics app itself keeps read-only scopes.
 *
 * Usage:
 *   SEED_SHOP=my-dev-store.myshopify.com SEED_CLIENT_ID=... SEED_CLIENT_SECRET=... \
 *   npx tsx scripts/seed-dev-store.ts --confirm [--orders 40]
 *
 * Safety: refuses to run unless the shop reports plan.partnerDevelopment = true.
 * Rate limit: development stores accept 5 orderCreate calls per minute, so orders are paced (~12.5 s).
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";

const API_VERSION = process.env.SHOPIFY_API_VERSION ?? "2026-10";
const SEED_TAG = "sci-seed";
const ORDER_INTERVAL_MS = 12_500;

// ------------------------------------------------------------------------------------------------
// Config + safety
// ------------------------------------------------------------------------------------------------
const args = process.argv.slice(2);
if (!args.includes("--confirm")) {
  console.error("Refusing to run without --confirm (this creates products and orders in the store).");
  process.exit(1);
}
const orderCount = Number(args[args.indexOf("--orders") + 1]) || 40;
const shop = (process.env.SEED_SHOP ?? "").trim().toLowerCase();
if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) {
  console.error("SEED_SHOP must be a *.myshopify.com domain");
  process.exit(1);
}

// Deterministic PRNG so two runs produce comparable data.
let seed = 20261204;
const rand = () => (seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32;
const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------
// HTTP
// ------------------------------------------------------------------------------------------------
async function getToken(): Promise<string> {
  if (process.env.SEED_ACCESS_TOKEN) return process.env.SEED_ACCESS_TOKEN;
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      client_id: process.env.SEED_CLIENT_ID ?? "",
      client_secret: process.env.SEED_CLIENT_SECRET ?? "",
      grant_type: "client_credentials",
    }).toString(),
  });
  if (!res.ok) throw new Error(`client credentials grant failed: HTTP ${res.status} ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

let token = "";
async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      data?: T;
      errors?: { message: string; extensions?: { code?: string } }[];
    };
    const throttled = res.status === 429 || body.errors?.some((e) => e.extensions?.code === "THROTTLED");
    if (throttled && attempt < 6) {
      await sleep(2000 * attempt);
      continue;
    }
    if (!res.ok || body.errors?.length)
      throw new Error(`GraphQL error: HTTP ${res.status} ${JSON.stringify(body.errors ?? body)}`);
    return body.data as T;
  }
}

type UserErrors = { field: string[] | null; message: string }[];
function check(op: string, errors: UserErrors) {
  if (errors.length) throw new Error(`${op} userErrors: ${JSON.stringify(errors)}`);
}

// ------------------------------------------------------------------------------------------------
// Catalog
// ------------------------------------------------------------------------------------------------
interface CatalogItem {
  title: string;
  productType: string;
  vendor: string;
  sizes?: string[];
  price: string;
  skuPrefix: string | null; // null -> variant without SKU (exercise missing-SKU handling)
}

const CATALOG: CatalogItem[] = [
  {
    title: "Classic Tee",
    productType: "T-Shirts",
    vendor: "Northwind",
    sizes: ["S", "M", "L"],
    price: "25.00",
    skuPrefix: "TEE",
  },
  {
    title: "Everyday Hoodie",
    productType: "Hoodies",
    vendor: "Northwind",
    sizes: ["M", "L"],
    price: "60.00",
    skuPrefix: "HOOD",
  },
  { title: "Trail Cap", productType: "Accessories", vendor: "Summit Co", price: "18.00", skuPrefix: "CAP" },
  { title: "Insulated Bottle", productType: "Drinkware", vendor: "Summit Co", price: "32.00", skuPrefix: "BTL" },
  { title: "Canvas Tote", productType: "Accessories", vendor: "Northwind", price: "22.00", skuPrefix: "TOTE" },
  { title: "Sticker Pack", productType: "Stationery", vendor: "Studio Nine", price: "6.50", skuPrefix: null },
];

interface SeedVariant {
  id: string;
  price: string;
  title: string;
}

async function ensureCatalog(currency: string): Promise<SeedVariant[]> {
  const existing = await gql<{ products: { nodes: { variants: { nodes: SeedVariant[] } }[] } }>(
    `query { products(first: 50, query: "tag:${SEED_TAG}") { nodes { variants(first: 20) { nodes { id price title } } } } }`,
  );
  if (existing.products.nodes.length >= CATALOG.length) {
    console.log(`Catalog already seeded (${existing.products.nodes.length} products), reusing it.`);
    return existing.products.nodes.flatMap((p) => p.variants.nodes);
  }

  const variants: SeedVariant[] = [];
  for (const item of CATALOG) {
    const created = await gql<{
      productCreate: {
        product: { id: string; variants: { nodes: { id: string; title: string }[] } } | null;
        userErrors: UserErrors;
      };
    }>(
      `mutation($product: ProductCreateInput!) {
        productCreate(product: $product) {
          product { id variants(first: 10) { nodes { id title } } }
          userErrors { field message }
        }
      }`,
      {
        product: {
          title: item.title,
          productType: item.productType,
          vendor: item.vendor,
          status: "ACTIVE",
          tags: [SEED_TAG],
          ...(item.sizes ? { productOptions: [{ name: "Size", values: item.sizes.map((name) => ({ name })) }] } : {}),
        },
      },
    );
    check("productCreate", created.productCreate.userErrors);
    const product = created.productCreate.product!;
    const sizes = item.sizes ?? [null];
    const sku = (size: string | null) =>
      item.skuPrefix ? [item.skuPrefix, size].filter(Boolean).join("-") : undefined;

    // productCreate makes exactly one variant: set its price/SKU, then add the remaining sizes.
    const first = product.variants.nodes[0];
    const updated = await gql<{
      productVariantsBulkUpdate: { productVariants: SeedVariant[]; userErrors: UserErrors };
    }>(
      `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) {
          productVariants { id price title }
          userErrors { field message }
        }
      }`,
      {
        productId: product.id,
        variants: [
          { id: first.id, price: item.price, ...(sku(sizes[0]) ? { inventoryItem: { sku: sku(sizes[0]) } } : {}) },
        ],
      },
    );
    check("productVariantsBulkUpdate", updated.productVariantsBulkUpdate.userErrors);
    variants.push(...updated.productVariantsBulkUpdate.productVariants);

    if (sizes.length > 1) {
      const more = await gql<{ productVariantsBulkCreate: { productVariants: SeedVariant[]; userErrors: UserErrors } }>(
        `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkCreate(productId: $productId, variants: $variants) {
            productVariants { id price title }
            userErrors { field message }
          }
        }`,
        {
          productId: product.id,
          variants: sizes.slice(1).map((size, i) => ({
            // Larger sizes cost a little more, so SKU-level and product-level views differ.
            price: (Number(item.price) + 2 * (i + 1)).toFixed(2),
            inventoryItem: { sku: sku(size) },
            optionValues: [{ optionName: "Size", name: size }],
          })),
        },
      );
      check("productVariantsBulkCreate", more.productVariantsBulkCreate.userErrors);
      variants.push(...more.productVariantsBulkCreate.productVariants);
    }
    console.log(`Created product "${item.title}" (${sizes.length} variant(s)) in ${currency}`);
  }
  return variants;
}

// ------------------------------------------------------------------------------------------------
// Orders + refunds
// ------------------------------------------------------------------------------------------------
interface CreatedOrder {
  id: string;
  name: string;
  processedAt: string;
  lineItems: { nodes: { id: string; quantity: number }[] };
}

async function createOrder(input: Record<string, unknown>): Promise<CreatedOrder> {
  const result = await gql<{ orderCreate: { order: CreatedOrder | null; userErrors: UserErrors } }>(
    `mutation($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
      orderCreate(order: $order, options: $options) {
        order { id name processedAt lineItems(first: 10) { nodes { id quantity } } }
        userErrors { field message }
      }
    }`,
    { order: input, options: { sendReceipt: false, sendFulfillmentReceipt: false, inventoryBehaviour: "BYPASS" } },
  );
  check("orderCreate", result.orderCreate.userErrors);
  return result.orderCreate.order!;
}

async function refund(orderId: string, input: Record<string, unknown>, processedAt: string) {
  const result = await gql<{ refundCreate: { refund: { id: string } | null; userErrors: UserErrors } }>(
    `mutation($input: RefundInput!) {
      refundCreate(input: $input) @idempotent(key: "${randomUUID()}") {
        refund { id }
        userErrors { field message }
      }
    }`,
    // transactions: [] records the refund (line items / shipping) without moving money through a gateway.
    { input: { orderId, notify: false, transactions: [], processedAt, ...input } },
  );
  check("refundCreate", result.refundCreate.userErrors);
}

async function main() {
  token = await getToken();
  const { shop: info } = await gql<{
    shop: { name: string; currencyCode: string; ianaTimezone: string; plan: { partnerDevelopment: boolean } };
  }>(`query { shop { name currencyCode ianaTimezone plan { partnerDevelopment } } }`);
  if (!info.plan.partnerDevelopment) {
    console.error(`"${info.name}" is not a development store. Refusing to seed.`);
    process.exit(1);
  }
  console.log(`Seeding "${info.name}" (${info.currencyCode}, ${info.ianaTimezone}) with ${orderCount} orders`);
  const currency = info.currencyCode;
  const variants = await ensureCatalog(currency);
  const money = (amount: number) => ({ shopMoney: { amount: amount.toFixed(2), currencyCode: currency } });

  const summary = { orders: 0, discounted: 0, refunds: 0, shippingRefunds: 0, testOrders: 0 };
  for (let i = 0; i < orderCount; i++) {
    const daysBack = Math.floor(rand() * 28); // inside the 30-day initial window
    const processedAt = new Date(Date.now() - daysBack * 86_400_000 - Math.floor(rand() * 20) * 3_600_000);
    const lineCount = 1 + Math.floor(rand() * 3);
    const lines = Array.from({ length: lineCount }, () => {
      const v = pick(variants);
      return { variantId: v.id, quantity: 1 + Math.floor(rand() * 3), priceSet: money(Number(v.price)) };
    });
    const withDiscount = rand() < 0.3;
    const isTest = i === orderCount - 1; // exactly one test order: must be EXCLUDED from metrics

    const order = await createOrder({
      lineItems: lines,
      processedAt: processedAt.toISOString(),
      financialStatus: "PAID",
      test: isTest,
      tags: [SEED_TAG],
      shippingLines: [{ title: "Standard", priceSet: money(5) }],
      ...(withDiscount ? { discountCode: { itemPercentageDiscountCode: { code: "SEED10", percentage: 10 } } } : {}),
    });
    summary.orders++;
    if (withDiscount) summary.discounted++;
    if (isTest) summary.testOrders++;
    console.log(
      `  ${order.name} ${processedAt.toISOString().slice(0, 10)} lines=${lineCount}${withDiscount ? " SEED10" : ""}${isTest ? " TEST" : ""}`,
    );

    // ~20% get a partial refund 1-4 days later (never in the future), refunds dated on the refund day.
    const r = rand();
    const refundAt = new Date(
      Math.min(Date.now() - 60_000, processedAt.getTime() + (1 + Math.floor(rand() * 4)) * 86_400_000),
    );
    if (!isTest && r < 0.2) {
      const line = order.lineItems.nodes[0];
      await refund(
        order.id,
        { refundLineItems: [{ lineItemId: line.id, quantity: 1, restockType: "NO_RESTOCK" }] },
        refundAt.toISOString(),
      );
      summary.refunds++;
      console.log(`    refunded 1 unit of first line on ${refundAt.toISOString().slice(0, 10)}`);
    } else if (!isTest && r < 0.25) {
      await refund(order.id, { shipping: { amount: "5.00" } }, refundAt.toISOString());
      summary.shippingRefunds++;
      console.log(`    shipping-only refund on ${refundAt.toISOString().slice(0, 10)}`);
    }

    if (i < orderCount - 1) await sleep(ORDER_INTERVAL_MS); // dev-store limit: 5 orders / minute
  }
  console.log("Done:", summary);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
