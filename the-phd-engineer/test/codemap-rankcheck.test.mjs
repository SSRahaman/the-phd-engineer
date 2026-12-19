/**
 * The name-prior decision of §5.2 (spike M8): rank a real corpus with this spec's ×1.7 prior and
 * with aider's ×10, compare each top 20 with the top 20 of a reference graph (the TypeScript
 * checker's), and print both. ×1.7 ships unless ×10 beats it by at least 1.0 mean overlap.
 *
 * The corpus run is skipped unless PHD_RANKCHECK_DIR names a folder holding:
 *   records.json  — `[FileRecord with r]`, as the builder writes them locally
 *   truth.json    — `{ "edges": [[fromPath, toPath, weight], …] }` from the type checker
 *   seeds.json    — `["src/lib/api.ts", …]`, the seed files (the spike used four)
 * The decision rule and the overlap measure are always checked, on a hand graph.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as E from "../lib/codemap/engine/index.mjs";

/** |top-k of a ∩ top-k of b|, each ranking without the seed itself. */
function overlapAt(a, b, seed, k = 20) {
  const top = (r) => [...r.keys()].filter((i) => i !== seed).sort((x, y) => r[y] - r[x] || x - y).slice(0, k);
  const tb = new Set(top(b));
  return top(a).filter((i) => tb.has(i)).length;
}
/** §5.2: ×1.7 ships unless ×10 beats it by ≥ 1.0 mean overlap. */
const decide = (mean17, mean10) => (mean10 - mean17 >= 1 ? "x10" : "x1.7");

/** Edges of a corpus under a given `specific` prior. */
function edgesWith(records, specific) {
  const paths = records.map((r) => r.p);
  const idx = new Map(paths.map((p, i) => [p, i]));
  const byName = new Map();
  let row = 0;
  records.forEach((r, fi) => {
    for (const d of r.d) {
      if (!byName.has(d[0])) byName.set(d[0], []);
      byName.get(d[0]).push({ row: row++, file: fi, kind: d[1] });
    }
  });
  const edges = [];
  records.forEach((r, fi) => {
    const refs = Object.entries(r.r || {}).map(([name, v]) => ({ name, count: v[0], member: v[2] === 1 }));
    const imports = new Set((r.imp || []).map((p) => idx.get(p)).filter((x) => x !== undefined));
    edges.push(...E.linkFile(fi, refs, { definitionsOf: (n) => byName.get(n) || [], imports, folderOf: (i) => E.folderOf(paths[i]), secondClass: E.isSecondClass(r.l) }, { specific }).edges);
  });
  return edges.sort((a, b) => a.from - b.from || a.to - b.to);
}

test("the decision rule and the overlap measure", () => {
  assert.equal(decide(16.25, 16.5), "x1.7", "the verifier's pre-check: 0.25 < 1.0");
  assert.equal(decide(14, 15), "x10");
  const r = Float64Array.from([0.9, 0.5, 0.4, 0.3, 0.2]);
  assert.equal(overlapAt(r, r, 0, 3), 3);
  assert.equal(overlapAt(r, Float64Array.from([0.9, 0.1, 0.2, 0.3, 0.4]), 0, 2), 0);
});

test("the prior reaches the edges: ×10 weighs a specific name's edge more than ×1.7", () => {
  const records = [
    { p: "a.ts", l: "typescript", d: [], r: { loadUserSettings: [1, [1], 0], json: [1, [2], 0] }, imp: [] },
    { p: "b.ts", l: "typescript", d: [["loadUserSettings", "function"]], imp: [] },
    { p: "c.ts", l: "typescript", d: [["json", "function"]], imp: [] },
  ];
  const w = (specific) => Object.fromEntries(edgesWith(records, specific).map((e) => [records[e.to].p, e.w]));
  assert.equal(w(1.7)["b.ts"], 0.5 * 1.7);
  assert.equal(w(10)["b.ts"], 0.5 * 10);
  assert.equal(w(10)["c.ts"], 0.5, "a short name is untouched");
});

test("overlap@20 on a real corpus, ×1.7 against ×10 (set PHD_RANKCHECK_DIR)", (t) => {
  const dir = process.env.PHD_RANKCHECK_DIR;
  if (!dir) { t.skip("PHD_RANKCHECK_DIR is not set"); return; }
  const read = (f) => JSON.parse(readFileSync(path.join(dir, f), "utf8"));
  const records = read("records.json").sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
  const idx = new Map(records.map((r, i) => [r.p, i]));
  const truth = read("truth.json").edges.map(([f, to, w]) => ({ from: idx.get(f), to: idx.get(to), w })).filter((e) => e.from !== undefined && e.to !== undefined && e.from !== e.to).sort((a, b) => a.from - b.from || a.to - b.to);
  const seeds = read("seeds.json").map((p) => idx.get(p)).filter((i) => i !== undefined);
  assert.ok(seeds.length, "at least one seed is in the corpus");
  const n = records.length;
  const means = {};
  for (const [label, specific] of [["x1.7", 1.7], ["x10", 10]]) {
    const edges = edgesWith(records, specific);
    const per = seeds.map((s) => {
      const p = E.teleport(n, new Map([[s, 1]]));
      return overlapAt(E.pagerank(n, edges, p), E.pagerank(n, truth, p), s);
    });
    means[label] = per.reduce((a, b) => a + b, 0) / per.length;
    t.diagnostic(`${label}: overlap@20 ${per.join("/")} mean ${means[label].toFixed(2)}`);
  }
  t.diagnostic(`decision: ${decide(means["x1.7"], means.x10)} ships`);
});
