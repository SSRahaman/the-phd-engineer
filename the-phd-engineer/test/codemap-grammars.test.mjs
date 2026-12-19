/**
 * The vendored tree-sitter runtime and grammars (§3.3, §16), and the script that vendors them.
 *
 * No grammar is vendored in this version (the owner has not approved the download), so the tests
 * of the vendored files SKIP with that reason, and switch on by themselves the day
 * `lib/codemap/grammars/pins.json` exists. The script's own checks (licences, destinations, the
 * tarball reader, the SRI check) run always and use no network.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PACKAGE_ROOT } from "./helpers/fixtures.mjs";
import { ALLOWED, TABLE, checkPins, safeDest, sriMatches, untar } from "../scripts/vendor-grammars.mjs";
import { ALLOWED_LICENCES, grammarStatus } from "../lib/codemap/extract/treesitter.mjs";

const GRAMMARS = path.join(PACKAGE_ROOT, "lib", "codemap", "grammars");
const PINS = path.join(GRAMMARS, "pins.json");
const vendored = existsSync(PINS);
const SKIP = vendored ? false : "no grammars are vendored (lib/codemap/grammars/pins.json is absent): the owner has not approved the download; see lib/codemap/grammars/README.md";

test("every vendored file's sha256 equals its pin", { skip: SKIP }, () => {
  const pins = JSON.parse(readFileSync(PINS, "utf8"));
  for (const entry of [pins.runtime, ...Object.values(pins.grammars)]) {
    for (const [dest, want] of Object.entries(entry.sha256 || {})) {
      assert.equal(createHash("sha256").update(readFileSync(path.join(GRAMMARS, dest))).digest("hex"), want, dest);
    }
  }
  assert.equal(grammarStatus().runtime.ok, true);
});

test("every pin's licence is allowed and listed in THIRD_PARTY.md", { skip: SKIP }, () => {
  const pins = JSON.parse(readFileSync(PINS, "utf8"));
  const third = readFileSync(path.join(PACKAGE_ROOT, "THIRD_PARTY.md"), "utf8");
  for (const [id, g] of Object.entries({ runtime: { license: pins.runtime.license, sources: [pins.runtime] }, ...pins.grammars })) {
    assert.ok(ALLOWED.includes(g.license), id);
    for (const s of g.sources) assert.ok(third.includes(`${s.pkg} ${s.version}`), `THIRD_PARTY.md lists ${s.pkg} ${s.version}`);
  }
});

test("all grammar files load and run their query on a three-line sample", { skip: SKIP || "the tier-1 parse pass is not built yet" }, () => {});

test("without grammars, the status says so and nothing claims tier 1", { skip: vendored ? "grammars are vendored here" : false }, () => {
  const st = grammarStatus();
  assert.equal(st.available, false);
  assert.match(st.reason, /every language uses the regex extractor/);
  assert.deepEqual(st.languages, {});
});

test("the vendoring script: licences, destinations and refused sources", () => {
  assert.deepEqual(ALLOWED, [...ALLOWED_LICENCES], "the script and the run-time check allow the same licences");
  const ok = { runtime: { pkg: "web-tree-sitter", version: "1", license: "MIT", integrity: "sha512-AAAA", files: { "package/web-tree-sitter.wasm": "web-tree-sitter.wasm" } }, grammars: {} };
  assert.deepEqual(checkPins(ok), []);
  const bad = {
    runtime: { ...ok.runtime, license: "GPL-3.0" },
    grammars: {
      x: { license: "MIT", sources: [{ pkg: "tree-sitter-x", version: "1", integrity: "md5-zz", files: { "package/../../etc/passwd": "../../escape.wasm", "package/index.js": "index.js" } }] },
      swift: TABLE.grammars.swift,
    },
  };
  const problems = checkPins(bad).join("\n");
  assert.match(problems, /licence GPL-3\.0 is not allowed/);
  assert.match(problems, /integrity is not an SRI sha512/);
  assert.match(problems, /package\/\.\.\/\.\.\/etc\/passwd is not a file this script extracts/);
  assert.match(problems, /destination \.\.\/\.\.\/escape\.wasm is not allowed/);
  assert.match(problems, /package\/index\.js is not a file this script extracts/);
  assert.match(problems, /tree-sitter-wasm needs its sigstore bundles checked/);
  for (const d of ["tree-sitter-go.wasm", "queries/go-tags.scm", "LICENSES/go.LICENSE", "web-tree-sitter.js"]) assert.equal(safeDest(d), true, d);
  for (const d of ["../x.wasm", "/abs.wasm", "queries/../../x.scm", "run.sh", "a\\b.wasm"]) assert.equal(safeDest(d), false, d);
  // TABLE has no integrity: nothing in it was downloaded when it was written
  for (const g of Object.values(TABLE.grammars)) for (const s of g.sources) assert.equal(s.integrity, undefined);
});

test("the vendoring script's tar reader and SRI check (no network)", () => {
  const header = (name, size, type = "0") => {
    const h = Buffer.alloc(512);
    h.write(name, 0, "latin1");
    h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
    h.write(size.toString(8).padStart(11, "0") + "\0", 124);
    h.write("00000000000\0", 136);
    h.write(type, 156);
    h.write("ustar\0", 257); h.write("00", 263);
    h.fill(32, 148, 156);
    const sum = h.reduce((n, b) => n + b, 0);
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "latin1");
    return h;
  };
  const body = Buffer.from("hello");
  const tar = Buffer.concat([header("package/a.wasm", body.length), body, Buffer.alloc(512 - body.length), header("package/dir", 0, "5"), Buffer.alloc(1024)]);
  const files = untar(tar);
  assert.deepEqual([...files.keys()], ["package/a.wasm"]);
  assert.equal(files.get("package/a.wasm").toString(), "hello");
  const broken = Buffer.from(tar);
  broken[0] = 0x78;
  assert.throws(() => untar(broken), /checksum/);
  const sri = `sha512-${createHash("sha512").update(body).digest("base64")}`;
  assert.equal(sriMatches(body, sri), true);
  assert.equal(sriMatches(Buffer.from("other"), sri), false);
});
