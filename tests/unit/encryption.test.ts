import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, DecryptionError, encrypt } from "@/lib/security/encryption";

const key = randomBytes(32).toString("base64");

describe("AES-256-GCM token encryption", () => {
  it("round-trips a value", () => {
    const token = "shpat_" + randomBytes(16).toString("hex");
    expect(decrypt(encrypt(token, key), key)).toBe(token);
  });

  it("produces a different ciphertext each time (random IV) and never contains the plaintext", () => {
    const a = encrypt("same-token", key);
    const b = encrypt("same-token", key);
    expect(a).not.toBe(b);
    expect(a).not.toContain("same-token");
    expect(a.startsWith("v1:")).toBe(true);
  });

  it("rejects a tampered ciphertext (integrity via auth tag)", () => {
    const [v, iv, tag, data] = encrypt("secret", key).split(":");
    const flipped = Buffer.from(data, "base64");
    flipped[0] ^= 0xff;
    expect(() => decrypt([v, iv, tag, flipped.toString("base64")].join(":"), key)).toThrow(DecryptionError);
  });

  it("rejects decryption with the wrong key", () => {
    const other = randomBytes(32).toString("base64");
    expect(() => decrypt(encrypt("secret", key), other)).toThrow(DecryptionError);
  });

  it("rejects unknown formats and invalid key sizes", () => {
    expect(() => decrypt("plaintext-token", key)).toThrow(DecryptionError);
    expect(() => encrypt("x", randomBytes(16).toString("base64"))).toThrow(/32 bytes/);
  });
});
