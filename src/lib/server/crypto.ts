import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { requiredSecret } from "@/lib/server/env";

function encode(value: Uint8Array | string): string {
  return Buffer.from(value).toString("base64url");
}

function decode(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error("Invalid base64url value");
  const decoded = Buffer.from(value, "base64url");
  // Node deliberately accepts non-canonical trailing bits. Rejecting aliases
  // keeps an authenticated token to one byte-for-byte representation.
  if (encode(decoded) !== value) throw new Error("Non-canonical base64url value");
  return decoded;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashOpaqueToken(token: string): string {
  return createHmac("sha256", requiredSecret("TOKEN_HASH_SECRET")).update(token).digest("base64url");
}

export function signPayload(payload: object): string {
  const body = encode(JSON.stringify(payload));
  const signature = createHmac("sha256", requiredSecret("SESSION_SECRET")).update(body).digest();
  return `${body}.${encode(signature)}`;
}

export function verifySignedPayload<T>(token: string): T | null {
  const [body, encodedSignature, extra] = token.split(".");
  if (!body || !encodedSignature || extra) return null;
  try {
    const expected = createHmac("sha256", requiredSecret("SESSION_SECRET")).update(body).digest();
    const actual = decode(encodedSignature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    return JSON.parse(decode(body).toString("utf8")) as T;
  } catch {
    return null;
  }
}

function encryptionKey(): Buffer {
  return createHash("sha256").update(requiredSecret("SESSION_SECRET")).digest();
}

export function encryptPayload(payload: object): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${encode(iv)}.${encode(encrypted)}.${encode(tag)}`;
}

export function decryptPayload<T>(token: string): T | null {
  const [encodedIv, encodedBody, encodedTag, extra] = token.split(".");
  if (!encodedIv || !encodedBody || !encodedTag || extra) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), decode(encodedIv));
    decipher.setAuthTag(decode(encodedTag));
    const decrypted = Buffer.concat([decipher.update(decode(encodedBody)), decipher.final()]);
    return JSON.parse(decrypted.toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function verifyScryptPassword(password: string, encodedHash: string): boolean {
  const [algorithm, saltText, digestText, extra] = encodedHash.split(":");
  if (algorithm !== "scrypt" || !saltText || !digestText || extra) return false;
  try {
    const salt = decode(saltText);
    const expected = decode(digestText);
    if (expected.length !== 64) return false;
    const actual = scryptSync(password, salt, 64);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
