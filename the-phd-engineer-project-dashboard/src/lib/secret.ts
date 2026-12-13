import "server-only";
import { randomBytes, createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dataPath } from "./config";

/**
 * Symmetric encryption for secrets that must be RECOVERED (unlike API keys, which
 * are hashed). Used for stored forge tokens (GitHub/GitLab).
 *
 * >>> RESTRICTION (secrets at rest): tokens are AES-256-GCM encrypted before they
 * ever touch the DB, so a leaked database file alone does NOT yield a usable
 * token — you also need the key. The key comes from `PHD_SECRET` (env) if set,
 * else a random 32-byte key persisted to `<dataDir>/forge.key` (chmod 600),
 * generated once. GCM's auth tag means tampered ciphertext fails to decrypt
 * rather than returning garbage. Never log a token, never return one to the
 * browser (see `tail()` for the only thing the UI may show).
 */

let cachedKey: Buffer | null = null;
function key(): Buffer {
  if (cachedKey) return cachedKey;
  const env = process.env.PHD_SECRET;
  if (env) return (cachedKey = createHash("sha256").update(env).digest());
  const f = dataPath("forge.key");
  if (existsSync(f)) return (cachedKey = Buffer.from(readFileSync(f, "utf8").trim(), "hex"));
  const k = randomBytes(32);
  writeFileSync(f, k.toString("hex"), { mode: 0o600 });
  return (cachedKey = k);
}

/** iv:tag:ciphertext, all hex. */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `${iv.toString("hex")}:${c.getAuthTag().toString("hex")}:${enc.toString("hex")}`;
}

export function decryptSecret(blob: string): string | null {
  try {
    const [ivh, tagh, ench] = blob.split(":");
    if (!ivh || !tagh || !ench) return null;
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(ivh, "hex"));
    d.setAuthTag(Buffer.from(tagh, "hex"));
    return Buffer.concat([d.update(Buffer.from(ench, "hex")), d.final()]).toString("utf8");
  } catch { return null; }
}

/** The ONLY representation of a token allowed to reach the browser. */
export const tokenTail = (raw: string): string => (raw.length <= 8 ? "••••" : "••••" + raw.slice(-4));
