import type { z } from "zod";

/** Next.js searchParams -> flat string record (first value wins) for Zod parsing in pages. */
export function flattenSearchParams(params: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    const value = Array.isArray(v) ? v[0] : v;
    if (value !== undefined && value !== "") out[k] = value;
  }
  return out;
}

/**
 * Parses page search params with an API schema. Pages pass `schema.strip()` so unknown keys are
 * ignored (links may carry extra params); invalid input returns a message instead of throwing.
 */
export function parsePageParams<T>(
  schema: z.ZodType<T>,
  params: Record<string, string | string[] | undefined>,
): { ok: true; data: T } | { ok: false; message: string } {
  const result = schema.safeParse(flattenSearchParams(params));
  if (result.success) return { ok: true, data: result.data };
  return { ok: false, message: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
}
