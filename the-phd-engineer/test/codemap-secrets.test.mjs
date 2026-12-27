/**
 * Secrets in the code map (§15.2, §2.3, §2.5): what looks like a credential, where each test
 * applies, and that the cleaner never lets one through. Pure engine calls; nothing is read or sent.
 *
 * >>> RULE (test/README.md, COMMON.md rule 5): every credential-shaped value here is fake and
 * assembled from pieces at run time, so no file in this repository holds one whole.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { cleanObject, cleanRecord, cleanSig, cleanShort, validExt } from "../lib/codemap/engine/clean.mjs";
import { hasHighEntropyRun, validDefName, validRefName, validStyleName, validBranch } from "../lib/codemap/engine/names.mjs";
import { isNeverRead, looksSecret, looksTokenShaped, scrubLiterals, scrubProse } from "../lib/codemap/engine/secrets.mjs";

const j = (...parts) => parts.join("");
const fill = (n, alphabet = "aB3dE5gH7jK9mN1pQ2sT4vW6yZ8") => Array.from({ length: n }, (_, i) => alphabet[(i * 7) % alphabet.length]).join("");

const TOKENS = {
  aws: j("AK", "IA", "ABCDEFGHIJKLMNOP"),
  awsTemp: j("AS", "IA", "QRSTUVWXYZ234567"),
  github: j("gh", "p_", fill(36)),
  githubPat: j("github", "_pat_", fill(30)),
  gitlab: j("glp", "at-", fill(24)),
  slack: j("xo", "xb-", "1234567890-", fill(12)),
  openaiStyle: j("s", "k-", fill(32)),
  anthropicStyle: j("sk-", "ant-", fill(30)),
  google: j("AI", "za", fill(35)),
  googleOauth: j("ya", "29.", fill(24)),
  npm: j("np", "m_", fill(36)),
  sendgrid: j("SG", ".", fill(20), ".", fill(20)),
  huggingface: j("h", "f_", fill(32)),
  pem: j("-----BEGIN ", "RSA PRIVATE ", "KEY-----"),
  jwt: j("ey", "J", fill(16), ".", "ey", "J", fill(16), ".", fill(16)),
  urlCreds: j("https", "://deploy:", "hunter2", "@example.invalid/repo"),
};

test("every token shape of §15.2 is recognised, as a name and inside prose", () => {
  for (const [label, t] of Object.entries(TOKENS)) {
    assert.equal(looksTokenShaped(t), true, label);
    assert.equal(looksSecret(`the key is ${t} here`), true, label);
    assert.equal(looksTokenShaped(`const k = "${t}"`), true, `${label} inside code`);
  }
});

test("the left boundary: CSS and identifier text containing sk- or ghp_ is not a token", () => {
  for (const s of ["task-list-item-checkbox-wrapper", "disk-usage-meter-component-x", "mask-image-gradient-overlay-style", "risk-assessment-summary-panel-v2", "x_ghp_abcdefghijklmnopqrstuvwx", "MyAKIAABCDEFGHIJKLMNOP"]) {
    assert.equal(looksTokenShaped(s), false, s);
  }
});

test("the entropy rule never drops a name: identifiers that pass it are kept (verifier note 10)", () => {
  for (const name of ["handleOAuth2Callback_internal", "getUserAccountSettingsById_v2", "MAX_JSON_BODY_8MB_LIMIT_v2"]) {
    assert.equal(hasHighEntropyRun(name), true, `${name} does pass the entropy rule — the reason it must not apply to names`);
    assert.equal(validDefName(name, "function", false), true, name);
    assert.equal(validRefName(name), true, name);
    const rec = cleanRecord({ p: "src/a.ts", l: "typescript", b: "a".repeat(40), d: [[name, "function", 1, 2, `function ${name}()`, null, -1, 1, 0]], r: { [name]: [1, [3], 0] } }, { local: true });
    assert.equal(rec.d.length, 1, `${name} kept as a definition`);
    assert.equal(rec.d[0][4], `function ${name}()`, "and its signature is not blanked");
    assert.deepEqual(Object.keys(rec.r), [name], "and as a reference");
    assert.equal(cleanShort(`${name}()`), `${name}()`);
  }
});

test("a name that is a credential is dropped everywhere a name goes", () => {
  const t = TOKENS.github;
  assert.equal(validDefName(t, "constant", false), false);
  assert.equal(validRefName(t), false);
  assert.equal(validStyleName(`--${t}`), false);
  assert.equal(validBranch(`feature/${t}`), false);
  assert.equal(validExt(TOKENS.npm), false);
  const rec = cleanRecord({ p: "src/a.ts", l: "typescript", b: "a".repeat(40), d: [[t, "constant", 1, 1, "const x", null, -1, 0, 0]], r: { [t]: [1, [2], 0] }, ext: [TOKENS.npm, "react"] }, { local: true });
  assert.deepEqual(rec.d, []);
  assert.deepEqual(rec.r, {});
  assert.deepEqual(rec.ext, ["react"]);
});

test("prose: doc lines and headings lose a secret; the cleaner makes the whole line … (§10.4)", () => {
  const doc = `Calls the API with ${TOKENS.slack} as the bot token.`;
  assert.equal(scrubProse(doc), "Calls the API with … as the bot token.");
  assert.equal(scrubProse(scrubProse(doc)), scrubProse(doc), "idempotent");
  const random = j("Zq8", "Lm2", "Xv9", "Pw4", "Rt7", "Yk3", "Hn6", "Bc1");
  assert.equal(looksSecret(`set it to ${random}`), true, "a random run in prose");
  assert.equal(scrubProse(`set it to ${random}`), "set it to …");
  assert.equal(looksSecret("Read a JSON body under the cap, then call fn."), false, "ordinary prose");
  const rec = cleanRecord({ p: "src/a.ts", l: "typescript", b: "a".repeat(40), doc: { p: "README.md", ln: 3, h: `Keys: ${TOKENS.aws}` }, d: [["f", "function", 1, 2, "function f()", doc, -1, 0, 0]] });
  assert.equal(rec.d[0][5], "…");
  assert.equal(rec.doc.h, "…");
  const docs = cleanObject({ kind: "docs", v: 1, part: 0, docs: [[0, [[1, 1, `Token ${TOKENS.google}`], [4, 2, "Setup"]]]] });
  assert.deepEqual(docs.value.docs[0][1], [[1, 1, "…"], [4, 2, "Setup"]]);
});

// ---- signatures (§2.3): the extractor cuts bodies and values; these are the cases the design names.
// The cuts belong to the extractor (CM2, `extract/sig.mjs`); what the engine owns is the literal rule
// and the cleaner's backstop, so both are checked here on the design's examples.

test("every literal in a signature becomes \"…\"; a short type literal that is not secret stays", () => {
  assert.equal(scrubLiterals('function f(url = "https://example.invalid/x?k=1")', "function"), 'function f(url = "…")');
  assert.equal(scrubLiterals("@Get('/users/:id')", "method"), '@Get("…")', "decorator argument");
  assert.equal(scrubLiterals("const t = `Bearer ${x}`", "constant"), 'const t = "…"', "template literal");
  assert.equal(scrubLiterals('type Mode = "read" | "write"', "type"), 'type Mode = "read" | "write"', "string-union members kept");
  assert.equal(scrubLiterals(`type K = "${TOKENS.npm.slice(0, 20)}"`, "type"), 'type K = "…"', "a secret-looking member is not kept");
  assert.equal(scrubLiterals('type Long = "this literal is longer than 24 chars"', "type"), 'type Long = "…"');
  assert.equal(scrubLiterals('enum Mode { Read = "read" }', "enum"), 'enum Mode { Read = "…" }', "enum initialisers are not type literals");
  assert.equal(scrubLiterals("fn f<'a>(x: &'a str) -> u8", "function", "rust"), "fn f<'a>(x: &'a str) -> u8", "a Rust lifetime is not a quote");
  assert.equal(scrubLiterals("const MAX = 8_000_000", "constant"), "const MAX = 8_000_000", "numbers are kept");
});

test("the cleaner's backstop: a signature carrying a credential, or a secret literal, becomes …", () => {
  assert.equal(cleanSig(`const API_KEY = "${TOKENS.openaiStyle}"`), "…");
  assert.equal(cleanSig(`private apiKey = ${TOKENS.anthropicStyle}`), "…");
  assert.equal(cleanSig(`def f(x="${j("Zq8Lm2Xv9", "Pw4Rt7Yk3Hn6")}")`), "…", "a high-entropy literal");
  assert.equal(cleanSig("function f(a)"), "function f(a)", "the design's one-line body cut result passes");
  assert.equal(cleanSig("def f(x)"), "def f(x)", "Python: `def f(x): return SECRET` cut at the colon");
  assert.equal(cleanSig("const handler = (req)"), "const handler = (req)", "an arrow function keeps no body");
  assert.equal(cleanSig("const API_URL"), "const API_URL", "a constant cut at =");
  assert.equal(cleanSig("private apiKey"), "private apiKey", "a field cut at =");
  assert.equal(cleanSig("x".repeat(400)).length, 180, "180 chars at most");
});

test("ext holds package names only: never a relative, absolute, URL or odd specifier (§2.5)", () => {
  for (const ok of ["react", "next", "@scope/name", "lodash.debounce", "node-fetch"]) assert.equal(validExt(ok), true, ok);
  for (const bad of ["./local", "../up", "/abs/path", "C:\\Users\\x", "https://cdn.example.invalid/x.js", "//cdn.example.invalid", "node:test", "pkg with space", "~/home", ".hidden", "@scope/name/deep", "a?token=1", ""]) {
    assert.equal(validExt(bad), false, bad);
  }
  const rec = cleanRecord({ p: "src/a.ts", l: "typescript", b: "a".repeat(40), ext: ["./x", "/home/someone/y", "react", "react"] });
  assert.deepEqual(rec.ext, ["react"]);
});

test("never-read files: secrets.json is not read, secrets.py and engine/secrets.mjs are (§15.2)", () => {
  for (const p of [".env", "config/.env.production", ".env.local", "server.pem", "tls.key", "cert.p12", "a.pfx", "release.keystore", "debug.jks", "id_rsa", "id_rsa.pub", "id_ed25519", "id_ecdsa", ".git-credentials", ".pgpass", ".htpasswd", "credentials.json", "credentials-prod.json", "app.secret", "secrets.json", "secrets.yaml", "secrets.yml", "secrets.toml", "secrets.env", "secrets.ini", "secrets.properties", "secrets.plist", "secrets.xml", "secrets.txt", "service-account-prod.json", "google-services.json", "GoogleService-Info.plist", ".npmrc", ".pypirc", ".netrc", "infra/terraform.tfstate", "prod.tfvars", "sites/site_config.json", "common_site_config.json", "SECRETS.JSON", ".ENV"]) {
    assert.equal(isNeverRead(p), true, p);
  }
  for (const p of [".env.example", ".env.sample", ".env.template", "secrets.py", "lib/codemap/engine/secrets.mjs", "secrets.ts", "keyboard.ts", "monkey.py", "src/env.ts", "credentials.ts", "README.md", "package.json"]) {
    assert.equal(isNeverRead(p), false, p);
  }
});

test("an uploaded object with a secret is changed by the cleaner, so its hash no longer matches", () => {
  const files = {
    kind: "files", v: 1, shard: 0, of: 1,
    records: { "src/a.ts": { p: "src/a.ts", l: "typescript", t: "ts", n: 3, b: "a".repeat(40), pt: null, err: 0, doc: null, imp: [], ext: [], d: [["k", "constant", 1, 1, `const k = "${TOKENS.aws}"`, null, -1, 0, 0]], s: [] } },
  };
  const out = cleanObject(files);
  assert.equal(out.ok, true);
  assert.notDeepEqual(out.value, files, "the record is rebuilt with the signature blanked");
  assert.equal(out.value.records["src/a.ts"].d[0][4], "…");
});
