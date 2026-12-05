import { safeEqual } from "./compare";

/**
 * Validates `Authorization: Bearer <CRON_SECRET>` in constant time.
 * Vercel Cron sends exactly this header when CRON_SECRET is set; the GitHub Actions workflow
 * sends it explicitly. Any other scheme, a missing header or an empty token is rejected.
 */
export function isAuthorizedCronRequest(authorization: string | null, secret: string): boolean {
  if (!authorization || !secret) return false;
  const match = /^Bearer (.+)$/.exec(authorization);
  if (!match) return false;
  return safeEqual(match[1], secret);
}
