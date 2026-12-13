import "server-only";
import { randomBytes, createCipheriv, createDecipheriv, createHash, hkdfSync } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dataPath } from "./config";
import { runtimeMode } from "./mode";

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
 *
 * >>> HOSTED: the key file is NOT an option there. A Cloud Run instance has a private,
 * memory-backed disk — every instance (and every cold start) would mint a DIFFERENT random key,
 * so a token saved through instance A would silently fail to decrypt on instance B and the user
 * would watch stored credentials "vanish". Hosted therefore REQUIRES `PHD_SECRET` (the deploy
 * script creates it in Secret Manager) and fails loudly without it.
 *
 * The same master secret also keys everything that must be verifiable on every instance — see
 * `deriveKey()`.
 */

let cachedKey: Buffer | null = null;
function key(): Buffer {
  if (cachedKey) return cachedKey;
  const env = process.env.PHD_SECRET;
  if (env) return (cachedKey = createHash("sha256").update(env).digest());
  if (runtimeMode() === "hosted") {
    throw new Error("PHD_SECRET is not set — the hosted dashboard needs it to protect stored credentials and sign sessions (the deploy script creates it in Secret Manager)");
  }
  const f = dataPath("forge.key");
  if (existsSync(f)) return (cachedKey = Buffer.from(readFileSync(f, "utf8").trim(), "hex"));
  const k = randomBytes(32);
  writeFileSync(f, k.toString("hex"), { mode: 0o600 });
  return (cachedKey = k);
}

/** True when the master secret is available (hosted: PHD_SECRET is set). Never throws — for health checks. */
export function hasMasterSecret(): boolean {
  try { key(); return true; } catch { return false; }
}

const derived = new Map<string, Buffer>();
/**
 * A 32-byte key for ONE purpose, derived (HKDF-SHA256) from the master secret.
 *
 * >>> WHY derive instead of reusing the vault key: a key used for two jobs lets a weakness in one
 * (say, an HMAC that leaks through an oracle) become a weakness in the other (decrypting the
 * token vault). Each purpose gets its own key; they are unrelated without the master secret.
 * Purposes in use: "principal" (the header proxy.ts signs for route handlers), "csrf",
 * "oauth-state". Add a new label for a new job — never share one.
 */
export function deriveKey(purpose: string): Buffer {
  let k = derived.get(purpose);
  if (!k) {
    k = Buffer.from(hkdfSync("sha256", key(), Buffer.alloc(0), `phd:${purpose}`, 32));
    derived.set(purpose, k);
  }
  return k;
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
