/**
 * Secrets (§15.2): files the map never reads, and the test for text that looks like a credential.
 * The agent runs it before hashing; the server runs it again in `clean.mjs`.
 *
 * >>> RULE: two tests, applied by what the text is.
 * - Names (definitions, references, styles), bare code in `sig` / `short`, `ext` package names and
 *   branch names: the token shapes only. A match drops the name or the entry.
 * - Prose and literal contents (doc lines, headings, the short type literals §2.3 keeps): the token
 *   shapes AND the entropy rule. The literal or run becomes "…".
 * >>> WHY the split: the entropy rule flags ordinary identifiers (`handleOAuth2Callback_internal`
 * 3.84 bits, `getUserAccountSettingsById_v2` 4.31, four character classes each; verifier note 10),
 * so applied to names it would silently drop real definitions. A false positive in prose costs one
 * "…" and nothing else.
 */
import { TOKEN_SHAPES, hasHighEntropyRun, isHighEntropyRun, looksTokenShaped } from "./names.mjs";

export { looksTokenShaped };

/** True when `s` holds a credential shape or, being prose or a literal, a high-entropy run. */
export const looksSecret = (s) => looksTokenShaped(s) || hasHighEntropyRun(s);

const DATA_EXT = "(?:json|yaml|yml|toml|env|ini|cfg|conf|properties|plist|xml|txt)";
const NEVER_READ = [
  /^\.env$/i,
  /^\.env\.(?!(?:example|sample|template)$).+$/i,
  /\.(?:pem|key|p12|pfx|keystore|jks)$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/i,
  /^credentials.*\.json$/i, /\.secret$/i,
  new RegExp(`^secrets\\.${DATA_EXT}$`, "i"),
  /^service-account.*\.json$/i,
  /^google-services\.json$/i, /^GoogleService-Info\.plist$/i,
  /^\.npmrc$/i, /^\.pypirc$/i, /^\.netrc$/i, /^\.git-credentials$/i, /^\.pgpass$/i, /^\.htpasswd$/i,
  /\.tfstate$/i, /\.tfvars$/i,
  /^site_config\.json$/i, /^common_site_config\.json$/i,
];

/**
 * A file the map never opens, by its base name (case-insensitive, §15.2). `secrets.py` and
 * `engine/secrets.mjs` are code and are read like any file; `secrets.json` is data and is not.
 */
export function isNeverRead(pathOrName) {
  const base = String(pathOrName ?? "").split("/").pop();
  return NEVER_READ.some((re) => re.test(base));
}

const TOKEN_GLOBAL = TOKEN_SHAPES.map((re) => new RegExp(re.source, "g"));
const RUN_GLOBAL = /[A-Za-z0-9+/=_-]{20,}/g;

/**
 * Prose (a doc line, a heading) with every credential shape and high-entropy run replaced by "…".
 * Idempotent: "…" matches neither rule, so cleaning twice changes nothing (the server's re-hash
 * depends on that).
 */
export function scrubProse(s) {
  let out = String(s ?? "");
  for (const re of TOKEN_GLOBAL) out = out.replace(re, "…");
  return out.replace(RUN_GLOBAL, (run) => (isHighEntropyRun(run) ? "…" : run));
}

const LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
// >>> WHY: in Rust `'a` is a lifetime, not a quote; `fn f<'a>(x: &'a str)` holds no literal.
const LITERAL_RUST = /"(?:[^"\\\n]|\\.)*"/g;

/**
 * Every string or template literal in a signature becomes `"…"` (§2.3), except, inside a `type` or
 * `interface` definition, a literal of at most 24 chars that does not look secret (string-union
 * members such as `"read" | "write"`). Numbers are kept.
 */
export function scrubLiterals(sig, kind, lang) {
  const typeLike = kind === "type" || kind === "interface";
  return String(sig ?? "").replace(lang === "rust" ? LITERAL_RUST : LITERAL, (lit) => {
    const inner = lit.slice(1, -1);
    if (typeLike && lit.length <= 26 && inner.length <= 24 && !looksSecret(inner) && !/[`$]/.test(lit)) return lit;
    return '"…"';
  });
}
