import "server-only";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { prisma } from "@/lib/db/client";
import { env } from "@/lib/env";
import { AppError, ForbiddenError, UnauthorizedError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { isSameOriginRequest } from "@/lib/security/origin";
import { SESSION_COOKIE, verifySession, type SessionClaims } from "@/lib/security/session";

/**
 * Uniform API envelope:
 *   success -> { data }
 *   failure -> { error: { code, message, requestId } }
 * Unexpected errors are logged with full detail but returned as a generic message.
 */
export function ok<T>(data: T, init?: ResponseInit) {
  return NextResponse.json({ data }, init);
}

export function apiError(error: unknown, requestId: string) {
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request parameters",
          issues: error.issues.map((i) => ({ path: i.path, message: i.message })),
          requestId,
        },
      },
      { status: 400 },
    );
  }
  if (error instanceof AppError) {
    if (error.status >= 500) logger.error({ requestId, code: error.code, err: error }, "api error");
    return NextResponse.json(
      { error: { code: error.code, message: error.message, requestId } },
      { status: error.status },
    );
  }
  logger.error({ requestId, err: error }, "unhandled api error");
  return NextResponse.json(
    { error: { code: "INTERNAL_ERROR", message: "Something went wrong. Please try again.", requestId } },
    { status: 500 },
  );
}

export function withApi<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    const requestId = randomUUID();
    try {
      return await fn(...args);
    } catch (error) {
      return apiError(error, requestId);
    }
  };
}

/**
 * Resolves the session to a store. The storeId ALWAYS comes from the signed cookie, never from
 * request parameters, so a merchant can only ever read their own store's data.
 */
export async function requireSession(): Promise<SessionClaims> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) throw new UnauthorizedError();
  const claims = await verifySession(token, env().SESSION_SECRET);
  if (!claims) throw new UnauthorizedError("Session expired. Please reconnect your store.");
  const store = await prisma.store.findUnique({ where: { id: claims.storeId }, select: { status: true } });
  if (!store || store.status === "UNINSTALLED") throw new UnauthorizedError();
  return claims;
}

/** Rejects cross-site state-changing requests (see isSameOriginRequest). */
export function assertSameOrigin(request: Request): void {
  if (!isSameOriginRequest(request.headers, env().APP_URL)) {
    throw new ForbiddenError("CROSS_SITE_REQUEST", "Cross-site requests are not allowed.");
  }
}

/** Reads an optional JSON body; malformed JSON is a client error (400), not a server error. */
export async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError("Request body must be valid JSON.");
  }
}
