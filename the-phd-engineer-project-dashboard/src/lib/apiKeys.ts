import "server-only";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { getStore } from "./store";
import { loadConfig } from "./config";

/**
 * API-key minting + verification.
 *
 * >>> RESTRICTION (secrets): the raw key is generated here, returned to the caller
 * ONCE, and only its SHA-256 hash is persisted. There is no way back from hash to
 * key, so a leaked database never yields a usable key. Verification hashes the
 * presented token and looks the hash up — never compares raw strings against
 * storage.
 */

const PREFIX = "phd_";

/** Mint a new key. Returns the RAW key (show once) + the stored record. */
export async function mintApiKey(name: string) {
  const raw = PREFIX + randomBytes(24).toString("hex"); // phd_<48 hex>
  const keyHash = hash(raw);
  const record = await (await getStore()).createApiKey({
    name: name.slice(0, 80) || "CLI key",
    keyHash,
    prefix: raw.slice(0, 12), // phd_ + 8 hex, enough to recognise, not to use
  });
  return { raw, record };
}

export function hash(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/**
 * Verify a presented bearer token. Passes if it matches the optional config
 * bootstrap token (constant-time) OR an active stored key (by hash). Touches the
 * matched key's last-used stamp (a command, kept out of the pure find — CQS).
 */
export async function verifyToken(presented: string | null): Promise<boolean> {
  const token = presented?.replace(/^Bearer\s+/i, "").trim();
  if (!token) return false;

  const bootstrap = loadConfig().security.apiToken;
  if (bootstrap && safeEqual(token, bootstrap)) return true;

  const store = await getStore();
  const found = await store.findApiKeyByHash(hash(token));
  if (found) { store.touchApiKey(found.id).catch(() => {}); return true; }
  return false;
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
