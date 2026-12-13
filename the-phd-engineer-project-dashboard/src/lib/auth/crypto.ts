import "server-only";
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";

/**
 * The few cryptographic primitives sign-in needs — in one file so there is one of each.
 *
 * >>> RULE: a credential is stored only as something that cannot be turned back into it.
 *   - random secrets (session cookies, tokens, codes) → SHA-256. They carry ≥ 192 bits of
 *     entropy, so a fast hash is enough: there is nothing to guess.
 *   - passwords → scrypt. People choose them, so they must be slow and memory-hard to test.
 * >>> RULE: compare secrets with `safeEqual`, never `===` (a short-circuit compare leaks, through
 * timing, how many leading characters were right).
 */

export function sha256hex(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** `bytes` random bytes as lower-case hex. */
export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

/** A short public identifier (never a secret): `prefix` + `n` characters of [a-z0-9]. */
export function publicId(prefix: string, n = 12): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < n; i++) out += alphabet[randomInt(alphabet.length)];
  return prefix + out;
}

/** Constant-time string equality. Hashing first makes the lengths equal without leaking them. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/*
  scrypt cost. N = 2^15, r = 8 needs ~32 MB for ~60 ms — out of reach of cheap bulk guessing,
  comfortable on the smallest Cloud Run instance (sign-in is throttled, so few run at once).
  The parameters are written INTO each hash, so raising them later never locks anyone out:
  old hashes verify with their own numbers.
*/
const N = 1 << 15, R = 8, P = 1, KEYLEN = 32;
const MAXMEM = 96 * 1024 * 1024;

function scryptAsync(password: string, salt: Buffer, n: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, keylen, { N: n, r, p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export const MIN_PASSWORD = 10;
/** scrypt reads the whole password; an attacker posting megabytes would buy CPU time with it. */
export const MAX_PASSWORD = 256;

/** `scrypt$N$r$p$<salt b64url>$<hash b64url>` */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, N, R, P, KEYLEN);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

/*
  A real hash of a password nobody has, verified when the account does not exist — so "no such
  user" costs the same ~60 ms as "wrong password" and the two cannot be told apart by timing.
*/
let decoy: Promise<string> | null = null;

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (typeof password !== "string" || password.length > MAX_PASSWORD) return false;
  const target = stored || (await (decoy ??= hashPassword(randomHex(16))));
  const parts = target.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) || n < 2 || n > 1 << 20 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  try {
    const want = Buffer.from(parts[5], "base64url");
    const got = await scryptAsync(password, Buffer.from(parts[4], "base64url"), n, r, p, want.length);
    const ok = got.length === want.length && timingSafeEqual(got, want);
    return ok && Boolean(stored);
  } catch {
    return false;
  }
}

/*
  The code a person reads off a terminal and types into /activate. 8 characters from an alphabet
  with no vowels (no accidental words) and none of the look-alikes 0/O, 1/I/L, so it survives being
  read aloud or typed on a phone. 20^8 ≈ 2.5e10 combinations, valid for 15 minutes, throttled.
*/
const CODE_ALPHABET = "BCDFGHJKMNPQRSTVWXZ2";
export function newUserCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
/** What the user typed → the canonical `ABCD-EFGH`, or null when it cannot be a code. */
export function normalizeUserCode(input: string): string | null {
  const s = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length !== 8 || [...s].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** RFC 7636 S256: BASE64URL(SHA256(verifier)) */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}
