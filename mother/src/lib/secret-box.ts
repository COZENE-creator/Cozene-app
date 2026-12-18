import crypto from "crypto";

/**
 * Encrypt secrets kept in the database (Square access tokens, webhook keys).
 * AES-256-GCM; the key comes from SETTINGS_SECRET, else ADMIN_SESSION_SECRET.
 * Changing that secret makes saved tokens unreadable: re-enter them in Mother.
 */

function key(): Buffer {
  const s = process.env.SETTINGS_SECRET || process.env.ADMIN_SESSION_SECRET;
  if (!s) throw new Error("SETTINGS_SECRET (or ADMIN_SESSION_SECRET) is not set");
  return crypto.createHash("sha256").update(`cozene-settings:${s}`).digest();
}

export function seal(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(":");
}

/** null when the secret changed or the value is damaged. */
export function open(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  const [v, iv, tag, ct] = sealed.split(":");
  if (v !== "v1" || !iv || !tag || !ct) return null;
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
