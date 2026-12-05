import "server-only";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { SESSION_COOKIE, verifySession, type SessionClaims } from "@/lib/security/session";

/** For server components: returns the verified session or null (no throw). */
export async function getCurrentSession(): Promise<SessionClaims | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? verifySession(token, env().SESSION_SECRET) : null;
}
