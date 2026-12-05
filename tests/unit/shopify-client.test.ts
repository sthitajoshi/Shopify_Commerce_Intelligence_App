import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ShopifyGraphQLClient } from "@/lib/shopify/client";
import { backoffDelayMs } from "@/lib/utils/retry";

const schema = z.object({ shop: z.object({ name: z.string() }) });
const okBody = (extra: object = {}) =>
  JSON.stringify({
    data: { shop: { name: "Demo" } },
    extensions: {
      cost: {
        requestedQueryCost: 10,
        throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1990, restoreRate: 100 },
      },
    },
    ...extra,
  });

function makeClient(responses: (() => Response)[], getAccessToken = vi.fn(async () => "tok")) {
  const fetchImpl = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    return next();
  });
  const sleeps: number[] = [];
  const client = new ShopifyGraphQLClient({
    shop: "a.myshopify.com",
    apiVersion: "2026-10",
    getAccessToken,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    sleepImpl: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { client, fetchImpl, sleeps, getAccessToken };
}

describe("ShopifyGraphQLClient", () => {
  it("returns validated data and records throttle status", async () => {
    const { client, fetchImpl } = makeClient([() => new Response(okBody())]);
    await expect(client.request("{ shop { name } }", {}, schema)).resolves.toEqual({ shop: { name: "Demo" } });
    expect(client.throttleStatus?.currentlyAvailable).toBe(1990);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://a.myshopify.com/admin/api/2026-10/graphql.json");
    expect((init.headers as Record<string, string>)["X-Shopify-Access-Token"]).toBe("tok");
  });

  it("retries THROTTLED and 5xx with backoff, then succeeds", async () => {
    const { client, fetchImpl, sleeps } = makeClient([
      () => new Response(JSON.stringify({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] })),
      () => new Response("", { status: 502 }),
      () => new Response(okBody()),
    ]);
    await expect(client.request("q", {}, schema)).resolves.toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleeps.length).toBeGreaterThanOrEqual(2);
  });

  it("gives up after maxAttempts on persistent retryable errors", async () => {
    const { client, fetchImpl } = makeClient(Array.from({ length: 5 }, () => () => new Response("", { status: 503 })));
    await expect(client.request("q", {}, schema)).rejects.toMatchObject({ code: "SHOPIFY_SERVER_ERROR" });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it("forces exactly one token refresh after a 401", async () => {
    const getAccessToken = vi.fn(async (o?: { forceRefresh?: boolean }) => (o?.forceRefresh ? "fresh" : "stale"));
    const { client } = makeClient(
      [() => new Response("", { status: 401 }), () => new Response(okBody())],
      getAccessToken,
    );
    await expect(client.request("q", {}, schema)).resolves.toBeTruthy();
    expect(getAccessToken).toHaveBeenLastCalledWith({ forceRefresh: true });
  });

  it("does not retry ACCESS_DENIED (protected data / scopes) and explains the fix", async () => {
    const { client, fetchImpl } = makeClient([
      () =>
        new Response(
          JSON.stringify({
            errors: [{ message: "Access denied for orders field.", extensions: { code: "ACCESS_DENIED" } }],
          }),
        ),
    ]);
    await expect(client.request("q", {}, schema)).rejects.toMatchObject({
      code: "SHOPIFY_ACCESS_DENIED",
      retryable: false,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("raises a contract error when the response shape drifts", async () => {
    const { client } = makeClient([() => new Response(JSON.stringify({ data: { shop: { title: "Demo" } } }))]);
    await expect(client.request("q", {}, schema)).rejects.toMatchObject({ code: "SHOPIFY_CONTRACT_ERROR" });
  });

  it("waits for the cost bucket to restore before the next query", async () => {
    const low = JSON.stringify({
      data: { shop: { name: "Demo" } },
      extensions: {
        cost: {
          requestedQueryCost: 100,
          throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 20, restoreRate: 100 },
        },
      },
    });
    const { client, sleeps } = makeClient([() => new Response(low), () => new Response(okBody())]);
    await client.request("q", {}, schema);
    await client.request("q", {}, schema);
    expect(sleeps).toEqual([800]); // (100 - 20) / 100 per second
  });
});

describe("backoffDelayMs", () => {
  it("grows exponentially up to the cap and applies jitter", () => {
    expect(backoffDelayMs(1, 500, 15_000, () => 0.999)).toBe(499);
    expect(backoffDelayMs(3, 500, 15_000, () => 0.999)).toBe(1998);
    expect(backoffDelayMs(10, 500, 15_000, () => 0.999)).toBe(14985);
    expect(backoffDelayMs(4, 500, 15_000, () => 0)).toBe(0);
  });
});
