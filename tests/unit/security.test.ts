import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { createLogger, REDACT_CENSOR } from "@/lib/logger";
import { buildContentSecurityPolicy, generateNonce } from "@/lib/security/csp";
import { isSameOriginRequest } from "@/lib/security/origin";

describe("content security policy", () => {
  const nonce = "abc123==";
  const prod = buildContentSecurityPolicy(nonce, { dev: false, https: true });
  const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

  it("only allows nonce'd scripts (no inline, no eval) in production", () => {
    const script = directive(prod, "script-src");
    expect(script).toContain(`'nonce-${nonce}'`);
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("unsafe-inline");
    expect(script).not.toContain("unsafe-eval");
    expect(prod).toContain("upgrade-insecure-requests");
  });

  it("allows eval only in development and does not upgrade plain-http origins", () => {
    const dev = buildContentSecurityPolicy(nonce, { dev: true, https: false });
    expect(directive(dev, "script-src")).toContain("'unsafe-eval'");
    expect(dev).not.toContain("upgrade-insecure-requests");
    // Dev tooling styles are allowed in development only; production keeps nonce-only styles.
    expect(directive(dev, "style-src")).toContain("'unsafe-inline'");
    const prodStyles = directive(buildContentSecurityPolicy(nonce, { dev: false, https: true }), "style-src");
    expect(prodStyles).toContain(`'nonce-${nonce}'`);
    expect(prodStyles).not.toContain("'unsafe-inline'");
    expect(buildContentSecurityPolicy(nonce, { dev: false, https: false })).not.toContain("upgrade-insecure-requests");
  });

  it("forbids framing, plugins and foreign form targets except Shopify OAuth", () => {
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("object-src 'none'");
    expect(directive(prod, "form-action")).toBe(
      "form-action 'self' https://*.myshopify.com https://admin.shopify.com https://accounts.shopify.com",
    );
  });

  it("generates unpredictable base64 nonces", () => {
    const a = generateNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(generateNonce()).not.toBe(a);
  });
});

describe("same-origin check", () => {
  const app = "https://app.example.com";
  const h = (init: Record<string, string>) => new Headers(init);
  it("accepts same-origin browser requests and non-browser clients", () => {
    expect(isSameOriginRequest(h({ origin: app, "sec-fetch-site": "same-origin" }), app)).toBe(true);
    expect(isSameOriginRequest(h({}), app)).toBe(true);
  });
  it("rejects cross-site and foreign or malformed origins", () => {
    expect(isSameOriginRequest(h({ "sec-fetch-site": "cross-site" }), app)).toBe(false);
    expect(isSameOriginRequest(h({ origin: "https://evil.example" }), app)).toBe(false);
    expect(isSameOriginRequest(h({ origin: "https://app.example.com.evil.io" }), app)).toBe(false);
    expect(isSameOriginRequest(h({ origin: "null" }), app)).toBe(false);
  });
});

describe("log redaction", () => {
  function capture() {
    const lines: Record<string, unknown>[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(JSON.parse(String(chunk)));
        cb();
      },
    });
    return { log: createLogger(stream, "info"), lines };
  }

  it("censors tokens and secrets at the top level and one level deep", () => {
    const { log, lines } = capture();
    log.info(
      {
        accessToken: "shpat_secret",
        refresh_token: "shprt_secret",
        tokens: { accessToken: "shpat_nested", encryptedRefreshToken: "v1:x" },
        req: { headers: { authorization: "Bearer cron", "x-shopify-access-token": "shpat_hdr" } },
      },
      "test",
    );
    const out = JSON.stringify(lines[0]);
    expect(out).not.toMatch(/shpat_|shprt_|Bearer cron|v1:x/);
    expect(lines[0].accessToken).toBe(REDACT_CENSOR);
  });

  it("keeps error codes, which are needed for debugging", () => {
    const { log, lines } = capture();
    log.error({ code: "TOKEN_REJECTED", err: { code: "SHOPIFY_FORBIDDEN", message: "x" } }, "failed");
    expect(lines[0].code).toBe("TOKEN_REJECTED");
    expect((lines[0].err as { code: string }).code).toBe("SHOPIFY_FORBIDDEN");
  });
});

describe("security headers", () => {
  it("applies hardening headers to every route", async () => {
    const rules = await nextConfig.headers!();
    const all = rules.find((r) => r.source === "/:path*")!;
    const map = Object.fromEntries(all.headers.map((x) => [x.key, x.value]));
    expect(map["X-Frame-Options"]).toBe("DENY");
    expect(map["X-Content-Type-Options"]).toBe("nosniff");
    expect(map["Strict-Transport-Security"]).toContain("max-age=");
    expect(map["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
