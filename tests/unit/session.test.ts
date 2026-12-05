import { describe, expect, it } from "vitest";
import { signOAuthState, signSession, verifyOAuthState, verifySession } from "@/lib/security/session";

const secret = "s".repeat(48);

describe("session tokens", () => {
  it("round-trips session claims", async () => {
    const token = await signSession({ storeId: "store-1", shop: "a.myshopify.com" }, secret);
    expect(await verifySession(token, secret)).toEqual({ storeId: "store-1", shop: "a.myshopify.com" });
  });

  it("rejects a token signed with a different secret or modified", async () => {
    const token = await signSession({ storeId: "store-1", shop: "a.myshopify.com" }, secret);
    expect(await verifySession(token, "x".repeat(48))).toBeNull();
    const [h, , s] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "store-2", shop: "b.myshopify.com" })).toString("base64url");
    expect(await verifySession(`${h}.${forged}.${s}`, secret)).toBeNull();
  });

  it("does not accept an OAuth state token as a session (audience separation) and vice versa", async () => {
    const state = await signOAuthState({ nonce: "n", shop: "a.myshopify.com" }, secret);
    expect(await verifySession(state, secret)).toBeNull();
    const session = await signSession({ storeId: "store-1", shop: "a.myshopify.com" }, secret);
    expect(await verifyOAuthState(session, secret)).toBeNull();
    expect(await verifyOAuthState(state, secret)).toEqual({ nonce: "n", shop: "a.myshopify.com" });
  });
});
