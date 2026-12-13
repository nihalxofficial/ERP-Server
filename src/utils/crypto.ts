import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

const PREFIX = "enc:v1:";

function getEncryptionKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error("ENCRYPTION_KEY is required to save or read secrets.");
  }
  if (raw.includes("CRON_SECRET=") || /\s/.test(raw)) {
    throw new Error(
      "ENCRYPTION_KEY is malformed (another env line may have been pasted into it). Use one random value per line.",
    );
  }
  return createHash("sha256").update(raw, "utf8").digest();
}

export function encryptSecret(plainText: string): string {
  const trimmed = plainText.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith(PREFIX)) return trimmed;

  const key = getEncryptionKey();

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(trimmed, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptSecret(value?: string | null): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  if (!raw.startsWith(PREFIX)) return raw;

  const key = getEncryptionKey();

  const parts = raw.slice(PREFIX.length).split(":");
  if (parts.length !== 3) return "";

  try {
    const [ivB64, tagB64, dataB64] = parts;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(ivB64, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}
