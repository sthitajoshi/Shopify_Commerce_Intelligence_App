import type { z } from "zod";
import { ShopifyApiError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { backoffDelayMs, sleep } from "@/lib/utils/retry";

/**
 * Minimal, throttle-aware Shopify Admin GraphQL client.
 *
 * Why not @shopify/shopify-api: we are a standalone app with our own Store/token persistence
 * and need explicit control over (a) expiring-token refresh, (b) cost-based throttling,
 * (c) Zod validation of every response, (d) retry classification. See docs/ARCHITECTURE.md.
 *
 * Responsibilities: transport, retries, throttling, error classification, response validation.
 * NOT responsible for: token storage/refresh (caller supplies getAccessToken), mapping.
 */

export interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

export interface ShopifyClientOptions {
  shop: string;
  apiVersion: string;
  /** Returns a valid access token. `forceRefresh` is set after a 401. */
  getAccessToken: (opts?: { forceRefresh?: boolean }) => Promise<string>;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  sleepImpl?: (ms: number) => Promise<void>;
}

interface GraphQLErrorItem {
  message: string;
  extensions?: { code?: string; [k: string]: unknown };
  path?: (string | number)[];
}

interface GraphQLEnvelope {
  data?: unknown;
  errors?: GraphQLErrorItem[];
  extensions?: { cost?: { requestedQueryCost?: number; throttleStatus?: ThrottleStatus } };
}

export class ShopifyGraphQLClient {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxAttempts: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private lastThrottle: ThrottleStatus | null = null;
  private lastQueryCost = 0;

  constructor(private readonly opts: ShopifyClientOptions) {
    this.endpoint = `https://${opts.shop}/admin/api/${opts.apiVersion}/graphql.json`;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.maxAttempts = opts.maxAttempts ?? 5;
    this.sleep = opts.sleepImpl ?? sleep;
  }

  get throttleStatus(): ThrottleStatus | null {
    return this.lastThrottle;
  }

  /** Executes a query and validates `data` against `schema`. Throws classified ShopifyApiError. */
  async request<T>(query: string, variables: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    let forceRefresh = false;
    let lastError: ShopifyApiError | undefined;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      await this.waitForBudget();
      try {
        const envelope = await this.send(query, variables, forceRefresh);
        this.recordCost(envelope);
        this.throwOnGraphQLErrors(envelope);
        const parsed = schema.safeParse(envelope.data);
        if (!parsed.success) {
          throw new ShopifyApiError("SHOPIFY_CONTRACT_ERROR", "Shopify response did not match the expected shape", {
            details: { issues: parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path, message: i.message })) },
          });
        }
        return parsed.data;
      } catch (error) {
        if (!(error instanceof ShopifyApiError)) throw error;
        lastError = error;
        if (error.code === "SHOPIFY_UNAUTHORIZED" && !forceRefresh) {
          forceRefresh = true; // one forced refresh, then retry immediately
          continue;
        }
        if (!error.retryable || attempt === this.maxAttempts) throw error;
        const delay = backoffDelayMs(attempt);
        logger.warn({ shop: this.opts.shop, attempt, delay, code: error.code }, "shopify request retry");
        await this.sleep(delay);
      }
    }
    throw lastError ?? new ShopifyApiError("SHOPIFY_UNKNOWN", "Shopify request failed");
  }

  private async send(
    query: string,
    variables: Record<string, unknown>,
    forceRefresh: boolean,
  ): Promise<GraphQLEnvelope> {
    const token = await this.opts.getAccessToken({ forceRefresh });
    let res: Response;
    try {
      res = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (cause) {
      throw new ShopifyApiError("SHOPIFY_NETWORK_ERROR", "Network error calling Shopify", { retryable: true, cause });
    }

    if (res.status === 401) throw new ShopifyApiError("SHOPIFY_UNAUTHORIZED", "Shopify rejected the access token");
    if (res.status === 403)
      throw new ShopifyApiError(
        "SHOPIFY_FORBIDDEN",
        "Access denied by Shopify. Check the app's scopes and protected customer data access.",
      );
    if (res.status === 404)
      throw new ShopifyApiError(
        "SHOPIFY_NOT_FOUND",
        "Shop or API version not found (uninstalled or unsupported version)",
      );
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("Retry-After") ?? "0");
      if (retryAfter > 0) await this.sleep(Math.min(retryAfter, 30) * 1000);
      throw new ShopifyApiError("SHOPIFY_RATE_LIMITED", "Shopify rate limit (HTTP 429)", { retryable: true });
    }
    if (res.status >= 500)
      throw new ShopifyApiError("SHOPIFY_SERVER_ERROR", `Shopify HTTP ${res.status}`, { retryable: true });
    if (!res.ok) throw new ShopifyApiError("SHOPIFY_HTTP_ERROR", `Shopify HTTP ${res.status}`);

    try {
      return (await res.json()) as GraphQLEnvelope;
    } catch (cause) {
      throw new ShopifyApiError("SHOPIFY_BAD_RESPONSE", "Shopify returned invalid JSON", { retryable: true, cause });
    }
  }

  private throwOnGraphQLErrors(envelope: GraphQLEnvelope): void {
    const errors = envelope.errors;
    if (!errors?.length) return;
    const codes = errors.map((e) => e.extensions?.code).filter(Boolean);
    if (codes.includes("THROTTLED")) {
      throw new ShopifyApiError("SHOPIFY_THROTTLED", "Shopify GraphQL cost limit reached", { retryable: true });
    }
    if (codes.includes("ACCESS_DENIED")) {
      throw new ShopifyApiError(
        "SHOPIFY_ACCESS_DENIED",
        "Shopify denied access to a field. Ensure read_orders/read_products scopes and protected customer data access are granted.",
        { details: { messages: errors.map((e) => e.message).slice(0, 3) } },
      );
    }
    if (codes.includes("INTERNAL_SERVER_ERROR")) {
      throw new ShopifyApiError("SHOPIFY_SERVER_ERROR", "Shopify GraphQL internal error", { retryable: true });
    }
    throw new ShopifyApiError("SHOPIFY_GRAPHQL_ERROR", errors[0]?.message ?? "GraphQL error", {
      details: { messages: errors.map((e) => e.message).slice(0, 3), codes },
    });
  }

  private recordCost(envelope: GraphQLEnvelope): void {
    const cost = envelope.extensions?.cost;
    if (cost?.throttleStatus) this.lastThrottle = cost.throttleStatus;
    if (typeof cost?.requestedQueryCost === "number") this.lastQueryCost = cost.requestedQueryCost;
  }

  /** Proactive throttling: if the bucket can't cover the last query's cost, wait for it to restore. */
  private async waitForBudget(): Promise<void> {
    const t = this.lastThrottle;
    if (!t || this.lastQueryCost === 0 || t.currentlyAvailable >= this.lastQueryCost) return;
    const deficit = this.lastQueryCost - t.currentlyAvailable;
    const waitMs = Math.ceil((deficit / Math.max(t.restoreRate, 1)) * 1000);
    logger.info({ shop: this.opts.shop, waitMs }, "waiting for shopify query budget");
    await this.sleep(waitMs);
    this.lastThrottle = { ...t, currentlyAvailable: this.lastQueryCost };
  }
}
