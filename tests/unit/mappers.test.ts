import { describe, expect, it } from "vitest";
import { normalizeSku, parseGid } from "@/lib/transform/ids";
import { mapOrder } from "@/lib/transform/order.mapper";
import { mapProduct, resolveCategory } from "@/lib/transform/product.mapper";
import { bag, order, product, refund, variant } from "../fixtures/shopify";

describe("ids", () => {
  it("parses GIDs (including query-string variants) and enforces the type", () => {
    expect(parseGid("gid://shopify/Order/5512345678901234")).toBe("5512345678901234");
    expect(parseGid("gid://shopify/LineItem/77?foo=bar", "LineItem")).toBe("77");
    expect(() => parseGid("gid://shopify/Order/1", "Product")).toThrow(/Expected a Product/);
    expect(() => parseGid("12345")).toThrow(/Unexpected Shopify ID/);
  });
  it("normalizes SKUs: trims, empty -> null", () => {
    expect(normalizeSku("  AB-1 ")).toBe("AB-1");
    expect(normalizeSku("   ")).toBeNull();
    expect(normalizeSku(null)).toBeNull();
  });
});

describe("mapProduct", () => {
  it("emits one record per variant with product attributes, normalized SKU and price", () => {
    const records = mapProduct(
      product(1, {
        title: "Tee",
        vendor: "Acme",
        category: { name: "T-Shirts" },
        variants: [
          variant(11, { title: "S", sku: " TEE-S ", price: "19.9" }),
          variant(12, { title: "M", sku: "", price: "21.00" }),
        ],
      }),
    );
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      externalProductId: "1",
      externalVariantId: "11",
      sku: "TEE-S",
      productName: "Tee",
      variantTitle: "S",
      category: "T-Shirts",
      vendor: "Acme",
      price: "19.9000",
      productStatus: "ACTIVE",
    });
    expect(records[1].sku).toBeNull(); // missing SKU handled, not merged into ""
  });

  it("drops Shopify's placeholder 'Default Title' variant title", () => {
    expect(mapProduct(product(2))[0].variantTitle).toBeNull();
  });

  it("resolves category: taxonomy -> productType -> Uncategorized", () => {
    expect(resolveCategory({ category: { name: "Shoes" }, productType: "Footwear" })).toBe("Shoes");
    expect(resolveCategory({ category: null, productType: "Footwear" })).toBe("Footwear");
    expect(resolveCategory({ category: null, productType: "  " })).toBe("Uncategorized");
  });
});

describe("mapOrder", () => {
  // Line A: 2 x 50.00 = 100.00 gross; line discount 10.00 + cart allocation 5.00 = 15.00
  // Line B: 1 x 20.00 = 20.00 gross; cart allocation 2.00
  const base = order(1, {
    processedAt: "2026-11-25T15:00:00Z",
    totalDiscountsSet: bag("17.00"),
    totalShippingPriceSet: bag("5.00"),
    subtotalPriceSet: bag("103.00"),
    totalTaxSet: bag("8.24"),
    lines: [
      {
        id: 101,
        unitPrice: "50.00",
        quantity: 2,
        discounts: ["10.00", "5.00"],
        taxes: ["6.80"],
        variantId: 11,
        productId: 1,
      },
      {
        id: 102,
        unitPrice: "20.00",
        quantity: 1,
        discounts: ["2.00"],
        taxes: ["1.44"],
        sku: null,
        variantId: null,
        productId: null,
      },
    ],
  });

  it("maps header, gross sales, allocated discounts and taxes per line", () => {
    const bundle = mapOrder(base);
    expect(bundle.order).toMatchObject({
      externalOrderId: "1",
      orderNumber: "#1001",
      currency: "USD",
      isTest: false,
      totalDiscount: "17.0000",
      shipping: "5.0000",
    });
    expect(bundle.order.orderDate.toISOString()).toBe("2026-11-25T15:00:00.000Z");
    const [a, b] = bundle.items;
    expect(a).toMatchObject({
      grossSales: "100.0000",
      discount: "15.0000",
      tax: "6.8000",
      unitPrice: "50.0000",
      externalVariantId: "11",
    });
    expect(b).toMatchObject({
      grossSales: "20.0000",
      discount: "2.0000",
      sku: null,
      externalVariantId: null,
      externalProductId: null,
    });
  });

  it("does not double count discounts: sum of line allocations equals the order total discount", () => {
    const bundle = mapOrder(base);
    const lineDiscounts = bundle.items.reduce((s, i) => s + Number(i.discount), 0);
    expect(lineDiscounts.toFixed(2)).toBe("17.00");
  });

  it("maps a partial line refund, a shipping-only refund and an adjustment, dated by refund", () => {
    const bundle = mapOrder({
      ...base,
      refunds: [
        refund({
          id: 9,
          processedAt: "2026-12-01T09:00:00Z",
          lines: [{ lineItemId: 101, quantity: 1, subtotal: "42.50", tax: "3.40" }],
          total: "45.90",
        }),
        refund({
          id: 10,
          processedAt: "2026-12-02T09:00:00Z",
          shipping: ["5.00"],
          adjustments: ["-1.00"],
          total: "4.00",
        }),
      ],
    });
    const [lineRefund, shippingRefund] = bundle.refunds;
    expect(lineRefund.refundDate.toISOString()).toBe("2026-12-01T09:00:00.000Z");
    expect(lineRefund.items[0]).toMatchObject({
      externalLineItemId: "101",
      refundQuantity: 1,
      refundAmount: "42.5000",
      refundTax: "3.4000",
      sku: "SKU-11", // falls back to the order line's SKU
    });
    expect(shippingRefund.items).toHaveLength(0); // refund without line items is still captured
    expect(shippingRefund).toMatchObject({
      shippingRefunded: "5.0000",
      adjustmentsAmount: "-1.0000",
      totalRefunded: "4.0000",
    });
  });

  it("derives a stable refund line key when RefundLineItem.id is null", () => {
    const dto = {
      ...base,
      refunds: [
        refund({
          id: 9,
          processedAt: "2026-12-01T09:00:00Z",
          lines: [{ id: null, lineItemId: 101, quantity: 1, subtotal: "42.50" }],
        }),
      ],
    };
    const first = mapOrder(dto).refunds[0].items[0].externalRefundLineId;
    const second = mapOrder(dto).refunds[0].items[0].externalRefundLineId;
    expect(first).toBe("9:101");
    expect(second).toBe(first);
  });

  it("keeps cancelled and test flags for downstream inclusion rules", () => {
    const bundle = mapOrder({ ...base, cancelledAt: "2026-11-26T00:00:00Z", test: true });
    expect(bundle.order.cancelledAt?.toISOString()).toBe("2026-11-26T00:00:00.000Z");
    expect(bundle.order.isTest).toBe(true);
  });

  it("rejects mixed currencies and refunds pointing to unknown line items", () => {
    expect(() => mapOrder({ ...base, totalTaxSet: bag("1.00", "EUR") })).toThrow(/shop money in EUR/);
    expect(() =>
      mapOrder({
        ...base,
        refunds: [
          refund({
            id: 9,
            processedAt: "2026-12-01T09:00:00Z",
            lines: [{ lineItemId: 999, quantity: 1, subtotal: "1.00" }],
          }),
        ],
      }),
    ).toThrow(/Invalid order after transformation/);
  });

  it("uses exact decimal arithmetic (no float drift)", () => {
    const bundle = mapOrder(order(2, { lines: [{ id: 201, unitPrice: "0.10", quantity: 3 }] }));
    expect(bundle.items[0].grossSales).toBe("0.3000"); // 0.1 * 3 in floats is 0.30000000000000004
  });
});
