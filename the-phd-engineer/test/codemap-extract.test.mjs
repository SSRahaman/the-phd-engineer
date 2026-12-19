/**
 * The regex tier on one fixture repository per §4.1 row (`helpers/codemapRepos.mjs`): every
 * expected definition (name, kind, line, end, parent, exported), style row, reference and file
 * edge, built through the real refresh into a temp store. Then the framework names with spaces
 * through the server's cleaner, the stack-registry cross-check (§4.1), and the tier seam.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, tempDir, writeTree, PACKAGE_ROOT } from "./helpers/fixtures.mjs";
import { REPOS, lineOf } from "./helpers/codemapRepos.mjs";
import { refresh, loadLocal } from "../lib/codemap/build.mjs";
import { openStore } from "../lib/codemap/store.mjs";
import { REGISTRY_COVERED, REGISTRY_NOT_MAPPED, langOf } from "../lib/codemap/langs.mjs";
import { grammarStatus } from "../lib/codemap/extract/treesitter.mjs";
import * as E from "../lib/codemap/engine/index.mjs";

after(cleanup);

/** Build a fixture outside git; → { files, snap, store } */
async function build(name) {
  const root = tempDir(`phd-cm-${name}-`);
  writeTree(root, REPOS[name].files);
  const store = openStore({ root, dir: path.join(tempDir("phd-cm-store-"), "s") });
  const r = await refresh({ scope: "repo", root }, { store });
  assert.equal(r.status, "built", r.error);
  const { snapshot } = loadLocal({ store, root });
  return { root, store, snap: snapshot, files: REPOS[name].files, result: r };
}

const recordOf = (snap, p) => {
  const rec = snap.record(p);
  assert.ok(rec, `${p} is in the map`);
  return rec;
};

for (const name of Object.keys(REPOS)) {
  test(`regex tier, ${name}: definitions, styles, references and edges`, async () => {
    const fx = REPOS[name];
    const { snap, store } = await build(name);
    for (const d of fx.defs || []) {
      const rec = recordOf(snap, d.path);
      const text = fx.files[d.path];
      const line = lineOf(text, d.at);
      assert.ok(line > 0, `fixture text "${d.at}" is in ${d.path}`);
      const hit = rec.d.find((x) => x[0] === d.name && x[1] === d.kind && x[2] === line);
      assert.ok(hit, `${d.path}: ${d.kind} ${d.name} at line ${line}; found ${JSON.stringify(rec.d.filter((x) => x[0] === d.name).map((x) => x.slice(0, 4)))}`);
      if (d.end) assert.equal(hit[3], lineOf(text, d.end, line), `${d.name} ends on the line holding "${d.end}"`);
      if (d.parent) assert.equal(rec.d[hit[6]]?.[0], d.parent, `${d.name}'s parent is ${d.parent}`);
      if (d.exported !== undefined) assert.equal(!!(hit[7] & E.FLAG.EXPORTED), d.exported, `${d.name} exported`);
      // every name survives the server's cleaner (names with spaces included)
      assert.ok(E.validDefName(hit[0], hit[1], !!(hit[7] & E.FLAG.FRAMEWORK)));
    }
    for (const s of fx.styles || []) {
      const rec = recordOf(snap, s.path);
      const line = lineOf(fx.files[s.path], s.at);
      assert.ok(rec.s.some((x) => x[0] === s.name && x[1] === s.kind && x[2] === line), `${s.path}: ${s.kind} ${s.name} at ${line}; found ${JSON.stringify(rec.s)}`);
    }
    for (const s of fx.noStyles || []) assert.ok(!recordOf(snap, s.path).s.some((x) => x[0] === s.name), `${s.name} is not a style of ${s.path}`);
    const entries = store.readAllRecords();
    for (const r of fx.refs || []) assert.ok(Object.hasOwn(entries.get(r.path).rec.r, r.name), `${r.path} references ${r.name}: ${Object.keys(entries.get(r.path).rec.r).join(" ")}`);
    for (const a of fx.absent || []) {
      if (a.ref) assert.ok(!Object.hasOwn(entries.get(a.path).rec.r, a.name), `${a.name} is not a reference of ${a.path} (a local)`);
      else assert.ok(!recordOf(snap, a.path).d.some((x) => x[0] === a.name && (!a.kind || x[1] === a.kind)), `${a.name} is not a definition of ${a.path}`);
    }
    for (const e of fx.edges || []) {
      const from = snap.byPath.get(e.from), to = snap.byPath.get(e.to);
      const edge = snap.edges.find((x) => x.from === from && x.to === to);
      assert.ok(edge, `edge ${e.from} → ${e.to}; edges from it: ${snap.edges.filter((x) => x.from === from).map((x) => `${snap.files[x.to].path}(${x.how})`).join(", ")}`);
      if (e.how) assert.equal(edge.how, e.how, `${e.from} → ${e.to} how`);
    }
  });
}

test("framework names with spaces pass FW_NAME_RE and the server's cleaner keeps every object unchanged", async () => {
  const { store, result } = await build("frappe");
  for (const key of store.keysOf(result.manifestKey)) {
    const obj = store.readObject(key);
    const c = E.cleanObject(obj);
    assert.equal(c.ok, true, c.error);
    assert.equal(E.objectKey(c.value), key, `${obj.kind} is a fixed point of the cleaner`);
  }
  const defs = store.keysOf(result.manifestKey).map((k) => store.readObject(k)).filter((o) => o.kind === "defs").flatMap((o) => o.rows);
  assert.ok(defs.some((d) => d[1] === "Sales Invoice" && d[2] === "doctype"));
  assert.ok(defs.some((d) => d[1] === "Sales Invoice.refresh" && d[2] === "event"));
});

test("a DocType JSON gives only whitelisted values: no description, no Select options", async () => {
  const { snap } = await build("frappe");
  const rec = snap.record("myapp/selling/doctype/sales_invoice/sales_invoice.json");
  assert.equal(rec.t, "json");
  const text = JSON.stringify(rec);
  assert.ok(!text.includes("an ignored value") && !text.includes("Draft"));
  assert.match(rec.d[0][4], /^DocType "Sales Invoice" \(module Selling; 3 fields; submittable\)$/);
});

test("every stack of stacks/registry.json is mapped by a §4.1 row or named as not mapped", () => {
  const reg = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "stacks", "registry.json"), "utf8"));
  const ids = (Array.isArray(reg.stacks) ? reg.stacks : Object.values(reg.stacks)).map((s) => s.id);
  assert.ok(ids.length > 10);
  for (const id of ids) assert.ok(REGISTRY_COVERED.includes(id) || Object.hasOwn(REGISTRY_NOT_MAPPED, id), `registry stack ${id} is neither mapped nor named as not mapped (lib/codemap/langs.mjs)`);
});

test("§4.1 extensions: every row's files have a language; Markdown is for the doc table only; Zig is not mapped", () => {
  const want = { "a.ts": "typescript", "a.mts": "typescript", "a.tsx": "tsx", "a.jsx": "javascript", "a.mjs": "javascript", "a.py": "python", "a.pyi": "python", "a.go": "go", "a.rs": "rust", "a.java": "java", "a.kt": "kotlin", "a.kts": "kotlin", "a.cs": "c_sharp", "a.c": "c", "a.h": "cpp", "a.hpp": "cpp", "a.cc": "cpp", "a.php": "php", "a.rb": "ruby", "a.swift": "swift", "a.dart": "dart", "a.vue": "vue", "a.svelte": "svelte", "a.astro": "astro", "a.css": "css", "a.scss": "scss", "a.sass": "sass", "a.less": "less", "a.html": "html", "a.jinja": "html", "a.ejs": "html", "a.hbs": "html", "README.md": "doc", "app/patches.txt": "text", "m/doctype/item/item.json": "json" };
  for (const [p, l] of Object.entries(want)) assert.equal(langOf(p), l, p);
  for (const p of ["a.zig", "a.json", "notes.txt", "a.lock", "Makefile"]) assert.equal(langOf(p), null, p);
});

test("with no grammars vendored the build uses regex for every language and records it", async () => {
  const st = grammarStatus();
  assert.equal(st.available, false);
  assert.match(st.reason, /pins\.json is absent/);
  const { result } = await build("nextjs");
  assert.equal(result.state.extractor.tier1, false);
  assert.equal(result.state.extractor.used, "rx");
  assert.equal(result.manifest.tiers.ts, 0);
  assert.ok(result.manifest.tiers.rx > 0);
});
