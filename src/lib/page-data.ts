import "server-only";
import { AppError } from "@/lib/errors";

/**
 * Runs a page data loader and turns EXPECTED failures (validation, not found) into a message the
 * page can show. Unexpected errors are rethrown to the route's error boundary; nothing is swallowed.
 */
export async function loadOrMessage<T>(fn: () => Promise<T>): Promise<{ data: T } | { error: string }> {
  try {
    return { data: await fn() };
  } catch (err) {
    if (err instanceof AppError && err.status < 500) return { error: err.message };
    throw err;
  }
}
