#!/usr/bin/env node
/**
 * Vendor the tree-sitter runtime and grammars for the code map (§3.3). MAINTAINER-RUN ONLY: never
 * at install time, never at run time, never by phd itself.
 *
 *   node scripts/vendor-grammars.mjs --init    write lib/codemap/grammars/pins.json from TABLE below,
 *                                             reading each package's dist.integrity from the registry
 *                                             (metadata only); review it before the next step
 *   node scripts/vendor-grammars.mjs           fetch each pinned tarball, check its SRI sha512, extract
 *                                             ONLY the listed *.wasm, queries/*.scm and LICENSE files,
 *                                             and write each file's sha256 into pins.json
 *   node scripts/vendor-grammars.mjs --check   no network: every vendored file against its sha256 pin
 *
 * >>> RESTRICTION (§3.3, §16): no package script ever runs (nothing is installed; tarballs are read
 * as data); a pin whose licence is not MIT, ISC, Apache-2.0, BSD-2-Clause or BSD-3-Clause is
 * refused; a destination must stay inside lib/codemap/grammars/; a tarball whose sha512 differs
 * from its pin is refused before anything is written; a listed file missing from its tarball stops
 * the run. Sources from `tree-sitter-wasm` (Swift's and Dart's wasm) need their per-file sigstore
 * bundle checked, which this script cannot do without a dependency, so they are REFUSED: those two
 * languages stay on the regex tier until that check exists.
 * >>> WHY TABLE carries no integrity: nothing here was downloaded when it was written (the owner
 * had not approved it), so no hash is claimed that was not checked. `--init` reads them, and a
 * person reviews pins.json before the files are fetched.
 * >>> NOTE: Node's fetch does not use HTTPS_PROXY; behind a proxy, run this where the registry is
 * reachable.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const GRAMMARS = path.join(HERE, "..", "lib", "codemap", "grammars");
export const ALLOWED = ["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause"];
const REGISTRY = "https://registry.npmjs.org";
const REFUSED_PACKAGES = new Set(["tree-sitter-wasm"]);

/**
 * §3.3's table. Paths inside the tarballs are as npm packs them (`package/…`); a path that turns
 * out wrong stops the run with its name (they were not checked against a download).
 */
export const TABLE = {
  runtime: { pkg: "web-tree-sitter", version: "0.27.3", license: "MIT", files: { "package/web-tree-sitter.js": "web-tree-sitter.js", "package/web-tree-sitter.wasm": "web-tree-sitter.wasm", "package/LICENSE": "LICENSES/web-tree-sitter.LICENSE" } },
  grammars: {
    typescript: { license: "MIT", sources: [{ pkg: "tree-sitter-typescript", version: "0.23.2", files: { "package/tree-sitter-typescript.wasm": "tree-sitter-typescript.wasm", "package/tree-sitter-tsx.wasm": "tree-sitter-tsx.wasm", "package/queries/tags.scm": "queries/ts-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-typescript.LICENSE" } }] },
    javascript: { license: "MIT", sources: [{ pkg: "tree-sitter-javascript", version: "0.25.0", files: { "package/tree-sitter-javascript.wasm": "tree-sitter-javascript.wasm", "package/queries/tags.scm": "queries/js-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-javascript.LICENSE" } }] },
    python: { license: "MIT", sources: [{ pkg: "tree-sitter-python", version: "0.25.0", files: { "package/tree-sitter-python.wasm": "tree-sitter-python.wasm", "package/queries/tags.scm": "queries/python-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-python.LICENSE" } }] },
    go: { license: "MIT", sources: [{ pkg: "tree-sitter-go", version: "0.25.0", files: { "package/tree-sitter-go.wasm": "tree-sitter-go.wasm", "package/queries/tags.scm": "queries/go-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-go.LICENSE" } }] },
    rust: { license: "MIT", sources: [{ pkg: "tree-sitter-rust", version: "0.24.0", files: { "package/tree-sitter-rust.wasm": "tree-sitter-rust.wasm", "package/queries/tags.scm": "queries/rust-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-rust.LICENSE" } }] },
    java: { license: "MIT", sources: [{ pkg: "tree-sitter-java", version: "0.23.5", files: { "package/tree-sitter-java.wasm": "tree-sitter-java.wasm", "package/queries/tags.scm": "queries/java-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-java.LICENSE" } }] },
    c_sharp: { license: "MIT", sources: [{ pkg: "tree-sitter-c-sharp", version: "0.24.0", files: { "package/tree-sitter-c_sharp.wasm": "tree-sitter-c_sharp.wasm", "package/queries/tags.scm": "queries/c_sharp-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-c-sharp.LICENSE" } }] },
    cpp: { license: "MIT", sources: [{ pkg: "tree-sitter-cpp", version: "0.23.4", files: { "package/tree-sitter-cpp.wasm": "tree-sitter-cpp.wasm", "package/queries/tags.scm": "queries/cpp-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-cpp.LICENSE" } }] },
    c: { license: "MIT", sources: [{ pkg: "tree-sitter-c", version: "0.24.1", files: { "package/tree-sitter-c.wasm": "tree-sitter-c.wasm", "package/queries/tags.scm": "queries/c-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-c.LICENSE" } }] },
    php: { license: "MIT", sources: [{ pkg: "tree-sitter-php", version: "0.24.2", files: { "package/tree-sitter-php.wasm": "tree-sitter-php.wasm", "package/queries/tags.scm": "queries/php-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-php.LICENSE" } }] },
    ruby: { license: "MIT", sources: [{ pkg: "tree-sitter-ruby", version: "0.23.1", files: { "package/tree-sitter-ruby.wasm": "tree-sitter-ruby.wasm", "package/queries/tags.scm": "queries/ruby-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-ruby.LICENSE" } }] },
    kotlin: { license: "MIT", sources: [{ pkg: "@tree-sitter-grammars/tree-sitter-kotlin", version: "1.1.0", files: { "package/tree-sitter-kotlin.wasm": "tree-sitter-kotlin.wasm", "package/LICENSE": "LICENSES/tree-sitter-kotlin.LICENSE" } }] },
    // Swift and Dart: the wasm comes from tree-sitter-wasm@2.0.5, whose sigstore bundles this script
    // cannot check; both rows are refused at run time and stay on regex (see the header)
    swift: { license: "MIT", sources: [{ pkg: "tree-sitter-wasm", version: "2.0.5", files: { "package/out/tree-sitter-swift.wasm": "tree-sitter-swift.wasm" } }, { pkg: "tree-sitter-swift", version: "0.7.1", files: { "package/queries/tags.scm": "queries/swift-tags.scm", "package/LICENSE": "LICENSES/tree-sitter-swift.LICENSE" } }] },
    dart: { license: "MIT", sources: [{ pkg: "tree-sitter-wasm", version: "2.0.5", files: { "package/out/tree-sitter-dart.wasm": "tree-sitter-dart.wasm" } }, { pkg: "tree-sitter-dart", version: "1.0.0", files: { "package/LICENSE": "LICENSES/tree-sitter-dart.LICENSE" } }] },
  },
};

/** A destination inside the grammars folder, of an allowed kind. */
export function safeDest(dest) {
  if (typeof dest !== "string" || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(dest) || dest.split("/").some((s) => s === "." || s === "..")) return false;
  return /\.wasm$/.test(dest) || /^queries\/[\w.-]+\.scm$/.test(dest) || /^LICENSES\/[\w.-]+$/.test(dest) || dest === "web-tree-sitter.js";
}
/** A path inside a tarball that may be extracted: wasm, queries/*.scm, LICENSE*, the runtime js. */
const allowedSource = (p) => /^package\/(?:[\w.-]+\/)*[\w.-]+\.wasm$/.test(p) || /^package\/queries\/[\w.-]+\.scm$/.test(p) || /^package\/LICEN[CS]E[\w.-]*$/i.test(p) || p === "package/web-tree-sitter.js";

/**
 * Problems with a pins object (an empty list when it may be used).
 * @param {object} pins
 */
export function checkPins(pins) {
  const out = [];
  if (!pins || typeof pins !== "object") return ["pins.json is not an object"];
  const entries = [["runtime", { license: pins.runtime?.license, sources: pins.runtime ? [pins.runtime] : [] }], ...Object.entries(pins.grammars || {})];
  for (const [id, g] of entries) {
    if (!ALLOWED.includes(g?.license)) out.push(`${id}: licence ${String(g?.license)} is not allowed (${ALLOWED.join(", ")})`);
    for (const s of g?.sources || []) {
      if (REFUSED_PACKAGES.has(s.pkg)) out.push(`${id}: ${s.pkg} needs its sigstore bundles checked, which this script cannot do`);
      if (s.integrity !== undefined && !/^sha512-[A-Za-z0-9+/]+=*$/.test(s.integrity)) out.push(`${id}: ${s.pkg} integrity is not an SRI sha512`);
      for (const [from, dest] of Object.entries(s.files || {})) {
        if (!allowedSource(from)) out.push(`${id}: ${from} is not a file this script extracts`);
        if (!safeDest(dest)) out.push(`${id}: destination ${dest} is not allowed`);
      }
    }
  }
  return out;
}

/** Does `buf` match the SRI string `sha512-<base64>`? */
export const sriMatches = (buf, integrity) => typeof integrity === "string" && integrity === `sha512-${createHash("sha512").update(buf).digest("base64")}`;

/**
 * The regular files of a (gunzipped) tar archive: `Map<path, Buffer>`. ustar only; links,
 * folders and anything else are skipped, and a header whose checksum fails stops the read.
 */
export function untar(buf) {
  const out = new Map();
  let off = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const field = (a, n) => h.subarray(a, a + n).toString("latin1").replace(/\0.*$/s, "");
    const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    if (parseInt(field(148, 8).trim(), 8) !== sum) throw new Error("tar header checksum mismatch");
    const size = parseInt(field(124, 12).trim() || "0", 8);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const start = off + 512;
    if (type === "0" && start + size <= buf.length) out.set(name, Buffer.from(buf.subarray(start, start + size)));
    off = start + Math.ceil(size / 512) * 512;
  }
  return out;
}

const pinsFile = () => path.join(GRAMMARS, "pins.json");
const writeJson = (file, v) => { const tmp = `${file}.tmp`; writeFileSync(tmp, JSON.stringify(v, null, 2) + "\n"); renameSync(tmp, file); };
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

async function fetchBuf(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
const tarballUrl = (pkg, version) => `${REGISTRY}/${pkg}/-/${pkg.split("/").pop()}-${version}.tgz`;

async function init() {
  const pins = { v: 1, runtime: { ...TABLE.runtime }, grammars: JSON.parse(JSON.stringify(TABLE.grammars)) };
  for (const [id, g] of Object.entries(pins.grammars)) {
    if (g.sources.some((x) => REFUSED_PACKAGES.has(x.pkg))) { delete pins.grammars[id]; console.log(`${id}: left out (its wasm needs a sigstore check this script cannot make); it stays on regex`); }
  }
  const meta = async (s) => {
    const m = JSON.parse((await fetchBuf(`${REGISTRY}/${s.pkg}/${s.version}`)).toString("utf8"));
    s.integrity = m?.dist?.integrity;
    console.log(`${s.pkg}@${s.version}  ${s.integrity}`);
  };
  await meta(pins.runtime);
  for (const g of Object.values(pins.grammars)) for (const s of g.sources) await meta(s);
  mkdirSync(GRAMMARS, { recursive: true });
  writeJson(pinsFile(), pins);
  console.log(`wrote ${pinsFile()} — review every integrity above, then run without --init`);
}

async function vendor() {
  const pins = JSON.parse(readFileSync(pinsFile(), "utf8"));
  const problems = checkPins(pins);
  if (problems.length) throw new Error(`pins.json refused:\n  ${problems.join("\n  ")}`);
  const fill = async (entry, sources) => {
    entry.sha256 = {};
    for (const s of sources) {
      const tgz = await fetchBuf(tarballUrl(s.pkg, s.version));
      if (!sriMatches(tgz, s.integrity)) throw new Error(`${s.pkg}@${s.version}: the tarball does not match its pinned integrity`);
      const files = untar(gunzipSync(tgz));
      for (const [from, dest] of Object.entries(s.files)) {
        const b = files.get(from);
        if (!b) throw new Error(`${s.pkg}@${s.version}: ${from} is not in the tarball; check the pin`);
        const out = path.join(GRAMMARS, ...dest.split("/"));
        mkdirSync(path.dirname(out), { recursive: true });
        writeFileSync(out, b);
        if (dest.endsWith(".wasm") || dest.endsWith(".js") || dest.endsWith(".scm")) entry.sha256[dest] = sha256(b);
      }
    }
  };
  await fill(pins.runtime, [pins.runtime]);
  for (const g of Object.values(pins.grammars)) await fill(g, g.sources);
  writeJson(pinsFile(), pins);
  console.log("vendored; now add each package's licence and copyright lines to THIRD_PARTY.md");
}

function check() {
  if (!existsSync(pinsFile())) { console.log("no grammars are vendored (pins.json is absent)"); return 0; }
  const pins = JSON.parse(readFileSync(pinsFile(), "utf8"));
  let bad = 0;
  for (const [id, entry] of [["runtime", pins.runtime], ...Object.entries(pins.grammars || {})]) {
    for (const [dest, want] of Object.entries(entry?.sha256 || {})) {
      const file = path.join(GRAMMARS, ...dest.split("/"));
      const ok = safeDest(dest) && existsSync(file) && sha256(readFileSync(file)) === want;
      if (!ok) { bad++; console.log(`${id}: ${dest} does not match its pin`); }
    }
  }
  console.log(bad ? `${bad} file(s) do not match` : "every vendored file matches its pin");
  return bad ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = process.argv[2];
  const run = arg === "--init" ? init() : arg === "--check" ? Promise.resolve(process.exit(check())) : arg ? Promise.reject(new Error(`unknown argument ${arg}`)) : vendor();
  run.catch((e) => { console.error(String(e?.message || e)); process.exit(1); });
}
