import "server-only";
import { z } from "zod";

/**
 * Server-side configuration, validated once on first access.
 * Importing this module from a client component fails the build (server-only guard),
 * so secrets can never be bundled into browser JavaScript.
 */
const base64Key32 = z
  .string()
  .refine((v) => Buffer.from(v, "base64").length === 32, "must be a base64-encoded 32-byte key");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.url(),
  DATABASE_URL: z.string().min(1),
  SHOPIFY_API_KEY: z.string().min(1),
  SHOPIFY_API_SECRET: z.string().min(1),
  SHOPIFY_SCOPES: z.string().default("read_products,read_orders"),
  SHOPIFY_API_VERSION: z
    .string()
    .regex(/^\d{4}-\d{2}$/, "expected YYYY-MM")
    .default("2026-10"),
  TOKEN_ENCRYPTION_KEY: base64Key32,
  SESSION_SECRET: z.string().min(32),
  CRON_SECRET: z.string().min(16),
  LOG_LEVEL: z.enum(["silent", "fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    // Report which variables are wrong, never their values.
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid server environment configuration: ${issues}`);
  }
  cached = parsed.data;
  return cached;
}

export function requiredScopes(): string[] {
  return env()
    .SHOPIFY_SCOPES.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
