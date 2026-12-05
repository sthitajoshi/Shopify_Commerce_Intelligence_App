import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import "dotenv/config";

/**
 * Integration tests run against a dedicated Postgres database (DATABASE_URL_TEST), never the dev DB.
 * Migrations are applied once per run with `prisma migrate deploy`, exactly like production.
 */
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl) throw new Error("DATABASE_URL_TEST must be set for integration tests (see .env.example)");
if (!/sci_test/.test(testUrl)) throw new Error("Refusing to run integration tests against a non-test database");

process.env.DATABASE_URL = testUrl;
(process.env as Record<string, string>).NODE_ENV = "test";
process.env.APP_URL ??= "http://localhost:3000";
process.env.SHOPIFY_API_KEY = "test-client-id";
process.env.SHOPIFY_API_SECRET = "test-client-secret";
process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.SESSION_SECRET = randomBytes(48).toString("base64url");
process.env.CRON_SECRET = randomBytes(24).toString("base64url");
process.env.LOG_LEVEL = "silent";

const g = globalThis as unknown as { __migrated?: boolean };
if (!g.__migrated) {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: testUrl }, stdio: "ignore" });
  g.__migrated = true;
}
