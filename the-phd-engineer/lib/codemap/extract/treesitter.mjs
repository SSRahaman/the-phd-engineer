/**
 * Tier 1, the tree-sitter seam (§3.1, §3.3).
 *
 * >>> RESTRICTION (the owner has not approved any download): no `web-tree-sitter`, no grammar
 * `.wasm` and no `.scm` query copied from another project is vendored in this version, and
 * `scripts/vendor-grammars.mjs` has never been run. So tier 1 reports "not available" and the
 * builder uses the regex tier (`regex.mjs`) for every language — the design's own fallback (§3) —
 * and records which tier it used (`state.json` `extractor`, the manifest's `tiers`).
 *
 * What this module does today, so a vendored set can be checked the moment it lands:
 *   · reads `grammars/pins.json` (written by `scripts/vendor-grammars.mjs`, format in
 *     `grammars/README.md`);
 *   · refuses a pin whose licence is not in the allowed list (§16);
 *   · checks every pinned file's SHA-256 (§3.3 "Run-time check": a wasm whose hash differs is
 *     refused and its language goes to regex);
 *   · reports per language whether its files verified, and why not.
 * The parse itself (worker-side `Parser.init`, `Language.load`, `new Query`, the 3 s
 * `progressCallback` budget, `tree.delete()`) is not written yet: it lands with the grammars and
 * the phd-authored queries, so that it is built and tested against the real runtime, not guessed.
 * Until then `available` is false even when every file verifies.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readBytes } from "../files.mjs";

export const GRAMMARS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "grammars");
/** §16: `scripts/vendor-grammars.mjs` and this check refuse any other licence. */
export const ALLOWED_LICENCES = Object.freeze(["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause"]);
const MAX_WASM = 16 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** A pinned destination path: inside the grammars folder, no climbing out, no link followed. */
const safeDest = (dest) => typeof dest === "string" && /^[\w.-]+(?:\/[\w.-]+)*$/.test(dest) && !dest.split("/").some((s) => s === "." || s === "..");

/** Check one entry's `sha256` map against the files on disk. → problems (empty when verified) */
function verify(dir, entry) {
  const problems = [];
  const hashes = entry && typeof entry.sha256 === "object" && entry.sha256 ? entry.sha256 : {};
  if (!Object.keys(hashes).length) problems.push("no sha256 pins");
  for (const [dest, want] of Object.entries(hashes)) {
    if (!safeDest(dest) || !SHA256.test(String(want))) { problems.push(`bad pin for ${dest}`); continue; }
    const bytes = readBytes(path.join(dir, ...dest.split("/")), MAX_WASM);
    if (!bytes) { problems.push(`${dest} is missing or not a regular file`); continue; }
    if (sha256(bytes) !== want) problems.push(`${dest} does not match its sha256 pin`);
  }
  if (!ALLOWED_LICENCES.includes(entry?.license)) problems.push(`licence ${String(entry?.license)} is not allowed`);
  return problems;
}

/**
 * What tier 1 could use on this machine.
 * @param {{ dir?: string }} [o] the grammars folder (tests point it at a temp folder)
 * @returns {{ available: boolean, reason: string, runtime: { ok: boolean, problems: string[] } | null,
 *   languages: Record<string, { ok: boolean, problems: string[] }> }}
 */
export function grammarStatus({ dir = GRAMMARS_DIR } = {}) {
  const pinsFile = path.join(dir, "pins.json");
  if (!existsSync(pinsFile)) {
    return { available: false, reason: "no grammars are vendored (lib/codemap/grammars/pins.json is absent): every language uses the regex extractor", runtime: null, languages: {} };
  }
  let pins;
  try { pins = JSON.parse(readFileSync(pinsFile, "utf8")); } catch { pins = null; }
  if (!pins || typeof pins !== "object" || typeof pins.grammars !== "object" || !pins.grammars) {
    return { available: false, reason: "lib/codemap/grammars/pins.json cannot be read: every language uses the regex extractor", runtime: null, languages: {} };
  }
  const runtimeProblems = verify(dir, pins.runtime);
  const languages = {};
  for (const [id, entry] of Object.entries(pins.grammars)) {
    const problems = verify(dir, entry);
    languages[id] = { ok: problems.length === 0, problems };
  }
  const reason = runtimeProblems.length
    ? `the tree-sitter runtime did not verify (${runtimeProblems[0]}): every language uses the regex extractor`
    : "the tree-sitter extraction pass is not built in this version: every language uses the regex extractor";
  return { available: false, reason, runtime: { ok: runtimeProblems.length === 0, problems: runtimeProblems }, languages };
}

/** Does tier 1 parse `lang` now? (Never, in this version; see the header.) */
export const tier1For = (lang, status) => !!(status?.available && status.languages?.[lang]?.ok);
