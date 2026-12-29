import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";
const IV_LEN = 12;
const TAG_LEN = 16;
const keyOf = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest();

export function encryptJsonPayload(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const iv = randomBytes(IV_LEN);
  const c = createCipheriv("aes-256-gcm", keyOf(secret), iv);
  const enc = Buffer.concat([
    c.update(Buffer.from(JSON.stringify(payload), "utf8")),
    c.final(),
  ]);
  return `${PREFIX}${Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64")}`;
}

export function decryptJsonPayload(
  ciphertext: string,
  secret: string,
): Record<string, unknown> {
  if (!ciphertext.startsWith(PREFIX)) {
    throw new Error("Unsupported encrypted credential payload format.");
  }
  const raw = Buffer.from(ciphertext.slice(PREFIX.length), "base64");
  if (raw.length < IV_LEN + TAG_LEN) {
    throw new Error("Encrypted credential payload is truncated.");
  }
  const d = createDecipheriv(
    "aes-256-gcm",
    keyOf(secret),
    raw.subarray(0, IV_LEN),
  );
  d.setAuthTag(raw.subarray(IV_LEN, IV_LEN + TAG_LEN));
  const parsed: unknown = JSON.parse(
    Buffer.concat([
      d.update(raw.subarray(IV_LEN + TAG_LEN)),
      d.final(),
    ]).toString("utf8"),
  );
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decrypted credential payload must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}
