import { NextResponse } from "next/server";
import { assertSameOrigin, withApi } from "@/lib/api/handler";
import { SESSION_COOKIE } from "@/lib/security/session";

/** Ends the browser session. Does not uninstall the app or delete store data. */
export const POST = withApi(async (request: Request) => {
  assertSameOrigin(request);
  const res = new NextResponse(null, { status: 204 });
  res.cookies.delete(SESSION_COOKIE);
  return res;
});
