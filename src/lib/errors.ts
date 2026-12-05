/**
 * Application error hierarchy. Every error carries a stable machine `code` (used by the UI and
 * stored in SyncLog.errorDetails), an HTTP status for API responses, and whether retrying can help.
 * Messages must never contain tokens, secrets or customer PII.
 */
export interface AppErrorOptions {
  status?: number;
  retryable?: boolean;
  cause?: unknown;
  details?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, opts: AppErrorOptions = {}) {
    super(message, { cause: opts.cause });
    this.name = new.target.name;
    this.code = code;
    this.status = opts.status ?? 500;
    this.retryable = opts.retryable ?? false;
    this.details = opts.details;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, { status: 400, details });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Not connected. Connect your Shopify store to continue.") {
    super("UNAUTHORIZED", message, { status: 401 });
  }
}

export class ForbiddenError extends AppError {
  constructor(code: string, message: string) {
    super(code, message, { status: 403 });
  }
}

export class NotFoundError extends AppError {
  constructor(code: string, message: string) {
    super(code, message, { status: 404 });
  }
}

export class ConflictError extends AppError {
  constructor(code: string, message: string) {
    super(code, message, { status: 409 });
  }
}

/** OAuth / token endpoint failures. */
export class ShopifyAuthError extends AppError {
  constructor(code: string, message: string, opts: AppErrorOptions = {}) {
    super(code, message, { status: 401, ...opts });
  }
}

/** Admin API failures (HTTP, GraphQL, throttling, permissions, contract drift). */
export class ShopifyApiError extends AppError {
  constructor(code: string, message: string, opts: AppErrorOptions = {}) {
    super(code, message, { status: 502, ...opts });
  }
}

export function toErrorDetails(error: unknown): { code: string; message: string; retryable: boolean } {
  if (error instanceof AppError) return { code: error.code, message: error.message, retryable: error.retryable };
  return { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error), retryable: false };
}
