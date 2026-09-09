import { randomBytes, scryptSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { decryptPayload, encryptPayload, signPayload, verifyScryptPassword, verifySignedPayload } from "@/lib/server/crypto";

describe("server cryptography", () => {
  it("accepts the documented scrypt password format", () => {
    const salt = randomBytes(16);
    const digest = scryptSync("correct horse", salt, 64);
    const encoded = `scrypt:${salt.toString("base64url")}:${digest.toString("base64url")}`;
    expect(verifyScryptPassword("correct horse", encoded)).toBe(true);
    expect(verifyScryptPassword("wrong", encoded)).toBe(false);
    expect(verifyScryptPassword("correct horse", "not-a-hash")).toBe(false);
  });

  it("encrypts admin payloads with authenticated encryption", () => {
    process.env.SESSION_SECRET = "test-session-secret-that-is-long-enough";
    const token = encryptPayload({ role: "admin", exp: 42 });
    expect(decryptPayload(token)).toEqual({ role: "admin", exp: 42 });
    expect(decryptPayload(`${token.slice(0, -1)}x`)).toBeNull();
  });

  it("rejects malformed signed payloads without throwing", () => {
    process.env.SESSION_SECRET = "test-session-secret-that-is-long-enough";
    const token = signPayload({ kind: "upload" });
    expect(verifySignedPayload(token)).toEqual({ kind: "upload" });
    expect(verifySignedPayload("body.%%%")).toBeNull();
    expect(verifySignedPayload(`${token}.extra`)).toBeNull();
  });
});
