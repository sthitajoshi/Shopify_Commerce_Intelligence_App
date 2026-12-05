import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Architecture fitness tests: the layering rules from docs/ARCHITECTURE.md, enforced on every run.
 * They read import statements, so a violation fails CI instead of relying on code review.
 */
const ROOT = join(import.meta.dirname, "../../src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return p.includes("generated") ? [] : files(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

const ALL = files(ROOT).map((p) => {
  const source = readFileSync(p, "utf8");
  return {
    path: relative(ROOT, p).replaceAll("\\", "/"),
    source,
    imports: [...source.matchAll(/(?:import|export)[^"']*?from\s+["']([^"']+)["']|import\s+["']([^"']+)["']/g)].map(
      (m) => m[1] ?? m[2],
    ),
    client: /^\s*["']use client["']/.test(source),
  };
});

function violations(select: (path: string, client: boolean) => boolean, forbidden: RegExp) {
  return ALL.filter((f) => select(f.path, f.client)).flatMap((f) =>
    f.imports.filter((i) => forbidden.test(i)).map((i) => `${f.path} -> ${i}`),
  );
}

describe("layering", () => {
  it("scans the source tree", () => {
    expect(ALL.length).toBeGreaterThan(50);
  });

  it("client components never import server code, secrets, the database or Shopify", () => {
    expect(
      violations(
        (_, client) => client,
        /^@\/(services|lib\/db|lib\/env|lib\/shopify|lib\/sync|lib\/security|generated)/,
      ),
    ).toEqual([]);
  });

  it("presentational components get data via props, not services or the database", () => {
    expect(violations((p) => p.startsWith("components/"), /^@\/(services|lib\/db|generated\/prisma)/)).toEqual([]);
  });

  it("route handlers and pages contain no data access: they call services", () => {
    expect(violations((p) => p.startsWith("app/"), /^@\/(lib\/db|generated\/prisma|lib\/sync\/persist)/)).toEqual([]);
    const sqlInApp = ALL.filter((f) => f.path.startsWith("app/") && /\$queryRaw|\$executeRaw/.test(f.source));
    expect(sqlInApp.map((f) => f.path)).toEqual([]);
  });

  it("metrics are computed from canonical tables only (no Shopify, no transform layer)", () => {
    expect(violations((p) => p.startsWith("lib/metrics/"), /^@\/lib\/(shopify|transform|sync)/)).toEqual([]);
  });

  it("the transform layer is pure: no database, network client or services", () => {
    expect(
      violations((p) => p.startsWith("lib/transform/"), /^@\/(lib\/db|services|lib\/shopify\/client|lib\/sync)|^pg$/),
    ).toEqual([]);
  });

  it("the Shopify integration layer does not depend on our database or use cases", () => {
    expect(violations((p) => p.startsWith("lib/shopify/"), /^@\/(lib\/db|services|lib\/sync|lib\/metrics)/)).toEqual(
      [],
    );
  });

  it("services are the only callers of the database client outside lib/", () => {
    const users = ALL.filter((f) => f.imports.includes("@/lib/db/client")).map((f) => f.path.split("/")[0]);
    expect(new Set(users)).toEqual(new Set(["services", "lib"]));
  });
});

describe("money and secrets hygiene", () => {
  it("never parses money with parseFloat/Number outside display code", () => {
    const allowed = /^(components\/|lib\/format\.ts)/; // display-only conversions are documented there
    const offenders = ALL.filter(
      (f) =>
        !allowed.test(f.path) &&
        /parseFloat\(|Number\(\s*\w*\.(grossSales|discount|returns|netSales|refundAmount|price)/.test(f.source),
    );
    expect(offenders.map((f) => f.path)).toEqual([]);
  });

  it("no NEXT_PUBLIC_ environment variables exist (nothing secret can reach the browser bundle)", () => {
    expect(ALL.filter((f) => f.source.includes("NEXT_PUBLIC_")).map((f) => f.path)).toEqual([]);
  });
});
