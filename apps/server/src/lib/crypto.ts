import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const CIPHER_PREFIX = "enc:v1:";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

function deriveKey(secret: string): Uint8Array {
  return new Bun.CryptoHasher("sha256").update(secret).digest();
}

export function encryptJsonPayload(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const key = deriveKey(secret);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const combined = Buffer.concat([iv, authTag, encrypted]);
  return `${CIPHER_PREFIX}${combined.toString("base64")}`;
}

export function decryptJsonPayload(
  ciphertext: string,
  secret: string,
): Record<string, unknown> {
  if (!ciphertext.startsWith(CIPHER_PREFIX)) {
    throw new Error("Unsupported encrypted credential payload format.");
  }
  const raw = Buffer.from(ciphertext.slice(CIPHER_PREFIX.length), "base64");
  if (raw.length < IV_BYTES + AUTH_TAG_BYTES) {
    throw new Error("Encrypted credential payload is truncated.");
  }
  const iv = raw.subarray(0, IV_BYTES);
  const authTag = raw.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES);
  const encrypted = raw.subarray(IV_BYTES + AUTH_TAG_BYTES);
  const key = deriveKey(secret);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]).toString("utf8");
  const parsed: unknown = JSON.parse(plaintext);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decrypted credential payload must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}
