/**
 * The code map's limits (§10.5, §7.1): the values themselves, the two that repeat
 * `lib/index/walk.mjs`'s private constants, and the caps holding on big inputs (chunks closed by
 * bytes, headings trimmed deepest first, a manifest within 1,024 keys).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as E from "../lib/codemap/engine/index.mjs";

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("MAX_FILES and MAX_PARSE_SIZE equal walk.mjs's own (module-private) constants", () => {
  const walk = readFileSync(path.join(PKG, "lib", "index", "walk.mjs"), "utf8");
  const value = (name) => {
    const m = walk.match(new RegExp(`const ${name}\\s*=\\s*([\\d_]+)`));
    assert.ok(m, `${name} is still declared in walk.mjs`);
    return Number(m[1].replace(/_/g, ""));
  };
  assert.equal(E.LIMITS.MAX_FILES, value("MAX_PARSE_FILES"));
  assert.equal(E.LIMITS.MAX_PARSE_SIZE, value("MAX_PARSE_SIZE"));
});

test("§10.5 values, exactly", () => {
  const want = {
    MAX_FILES: 30_000, MAX_PARSE_SIZE: 1_500_000, MAX_DEFS: 400_000, MAX_DEFS_PER_FILE: 2_000, MAX_EDGES: 400_000,
    MAX_REF_NAMES_PER_FILE: 5_000, MAX_REF_LINES_PER_NAME: 20, MAX_REFS_PER_NAME: 200,
    MAX_NAME: 200, MAX_PATH: 512, MAX_SIG: 180, MAX_SHORT: 60, MAX_DOC: 160, MAX_HEADING: 120,
    MAX_DOCS: 5_000, MAX_HEADINGS_PER_DOC: 200, MAX_OBJECT_BYTES: 6_000_000, MAX_CHUNK_BYTES: 4_000_000,
    MAX_CHUNK_ROWS: 50_000, MAX_HEADINGS: 50_000, MAX_RECORD_BYTES: 262_144, MAX_MANIFEST_KEYS: 1_024,
    MAX_HISTORY: 3, MAX_BRANCHES: 20, MAX_SCOPES: 50, MAX_IMPORTS: 500, MAX_EXT: 200, MAX_STYLES_PER_FILE: 2_000, MAX_DIRTY_PATHS: 500,
  };
  for (const [k, v] of Object.entries(want)) assert.equal(E.LIMITS[k], v, k);
  assert.equal(E.ENGINE_VERSION, 1);
  assert.equal(Object.isFrozen(E.LIMITS), true);
  const b = E.BUDGETS;
  assert.deepEqual([b.SESSION_CHARS, b.SESSION_CHARS_MAX, b.PROMPT_CHARS, b.PROMPT_ROWS, b.SUBAGENT_CHARS, b.IMPACT_CHARS], [4000, 9000, 1000, 8, 1500, 600]);
  assert.deepEqual([b.MAP_TOKENS_MIN, b.MAP_TOKENS_DEFAULT, b.MAP_TOKENS_MAX, b.CHARS_PER_TOKEN, b.MAP_HARD_CAP, b.TOOL_CHARS], [256, 1500, 7500, 3, 23_000, 20_000]);
  assert.ok(b.MAP_HARD_CAP + 905 < 25_000, "with the hosted SOP footer the result stays under the externalisation point");
  assert.ok(b.SESSION_CHARS_MAX < 10_000, "under the per-hook additionalContext cut");
  assert.deepEqual(E.W_RES, { scip: 1, import: 1, string: 1, dir: 0.5, unique: 0.5, name: 0.25 });
  assert.equal(E.SCOPE_RE.test("repo"), true);
  assert.equal(E.SCOPE_RE.test("app.custom_app"), true);
  for (const bad of ["app.", "app.Custom", "app.1x", "repo2", "app.a/b", `app.${"a".repeat(64)}`]) assert.equal(E.SCOPE_RE.test(bad), false, bad);
});

test("chunks close on bytes before rows: 120,000 defs rows never make an object over the caps", () => {
  const rows = Array.from({ length: 120_000 }, (_, i) => [i % 30_000, `definitionNumber${i}`, "function", 10, 40, `definitionNumber${i}(alpha, beta, gamma)`, -1, 1, 0]);
  const chunks = E.chunkRows(rows, (r, part) => ({ kind: "defs", v: 1, part, rows: r }));
  assert.ok(chunks.length >= 3);
  for (const c of chunks) {
    assert.ok(c.rows.length <= E.LIMITS.MAX_CHUNK_ROWS);
    assert.ok(E.encodeObject(c).bytes <= E.LIMITS.MAX_CHUNK_BYTES);
  }
  assert.equal(chunks.reduce((n, c) => n + c.rows.length, 0), 120_000);
});

test("headings over 50,000: level 4 and deeper go first, then level 3, counted as trimmed", () => {
  const docs = Array.from({ length: 300 }, (_, i) => ({ p: `docs/d${String(i).padStart(3, "0")}.md`, headings: Array.from({ length: 200 }, (_, k) => [k + 1, (k % 5) + 1, `Heading ${k}`]) }));
  const built = E.assembleSnapshot({ scope: "repo", commit: null, branch: "main", builtAt: "2026-12-14T09:30:00.000Z", agent: "test", records: [], docs });
  const kept = [...built.objects.values()].filter((o) => o.kind === "docs").flatMap((o) => o.docs.flatMap(([, h]) => h));
  assert.ok(kept.length <= E.LIMITS.MAX_HEADINGS);
  assert.equal(kept.some((h) => h[1] >= 4), false, "levels 4 and 5 dropped");
  assert.equal(kept.filter((h) => h[1] === 3).length, 300 * 40, "level 3 kept: dropping 4 and 5 was enough");
  assert.equal(built.manifest.stats.trimmed, 60_000 - kept.length);
  for (const o of built.objects.values()) assert.ok(E.encodeObject(o).bytes <= E.LIMITS.MAX_OBJECT_BYTES);
});

test("a manifest at the shard caps stays within 1,024 keys; a larger one is refused", () => {
  const key = (i) => E.sha256(String(i));
  const m = {
    kind: "manifest", v: 1, scope: "repo", commit: null, branch: "main", dirty: 0, dirtyPaths: [], builtAt: "2026-12-14T09:30:00.000Z", agent: "test",
    tiers: { ts: 0, rx: 0, json: 0, scip: 0 }, langs: {}, counts: { files: 0, defs: 0, refs: 0, edges: 0, docs: 0, styles: 0 }, stats: { skipped: 0, dropped: 0, trimmed: 0 },
    engine: 1, graph: key(0), docs: [1, 2, 3, 4].map(key), defs: Array.from({ length: 9 }, (_, i) => key(10 + i)), edges: Array.from({ length: 8 }, (_, i) => key(30 + i)),
    files: { n: 256, keys: Array.from({ length: 256 }, (_, i) => key(100 + i)) }, refs: { n: 256, keys: Array.from({ length: 256 }, (_, i) => key(400 + i)) },
  };
  assert.equal(E.cleanObject(m).ok, true, "1 + 4 + 9 + 8 + 256 + 256 = 534 keys");
  assert.match(E.cleanObject({ ...m, defs: Array.from({ length: 600 }, (_, i) => key(1000 + i)) }).error, /at most 1024/);
});

test("after installing, the grammars pass their pins (skipped until grammars are vendored)", (t) => {
  // >>> The grammars (CM2) are a download the owner has not approved yet. Until
  // lib/codemap/grammars/pins.json exists there is nothing to check.
  const pins = path.join(PKG, "lib", "codemap", "grammars", "pins.json");
  if (!existsSync(pins)) { t.skip("no lib/codemap/grammars/pins.json: grammars are not vendored yet"); return; }
  assert.fail("grammars are vendored: write the installed-copy pin check here (CM2)");
});
