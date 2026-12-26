/**
 * The extraction worker and its pool (§3.1): the real worker gives the same records as the
 * in-process path; a worker that hangs is killed by the watchdog and the file goes to regex
 * in-process; a crash is followed by a new worker; workers are recycled after N files and above
 * the RSS limit; a grammar whose SHA-256 differs from its pin is refused (its language uses regex).
 * The workers that misbehave are written at test time into a temp folder.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PACKAGE_ROOT, cleanup, tempDir, writeTree } from "./helpers/fixtures.mjs";
import { createPool } from "../lib/codemap/pool.mjs";
import { extractFile } from "../lib/codemap/worker.mjs";
import { refresh } from "../lib/codemap/build.mjs";
import { openStore } from "../lib/codemap/store.mjs";
import { grammarStatus } from "../lib/codemap/extract/treesitter.mjs";

after(cleanup);

const WORKER_URL = pathToFileURL(path.join(PACKAGE_ROOT, "lib", "codemap", "worker.mjs")).href;

/** For a file that hangs. The pool counts the start of a new worker as well, and on a busy computer that alone took over 300 ms. */
const LIMIT_MS = 3000;

/** A worker that behaves like the real one except on files whose names say otherwise. */
function fakeWorker({ rss = 0 } = {}) {
  const dir = tempDir("phd-cm-worker-");
  const file = path.join(dir, "fake-worker.mjs");
  writeFileSync(file, [
    `import { extractFile } from ${JSON.stringify(WORKER_URL)};`,
    "process.on(\"message\", (m) => {",
    "  if (!m || m.type === \"exit\") process.exit(0);",
    "  const rel = m.job.rel;",
    "  if (rel.includes(\"hang\")) return;",
    "  if (rel.includes(\"crash\")) process.exit(3);",
    `  process.send({ id: m.id, ...extractFile(m.job), rss: ${rss} || process.memoryUsage().rss, pid: process.pid });`,
    "});",
    "",
  ].join("\n"));
  return file;
}

function files(n, extra = {}) {
  const root = tempDir("phd-cm-wfiles-");
  const map = { ...extra };
  for (let i = 0; i < n; i++) map[`f${i}.ts`] = `export function f${i}() {\n  return ${i};\n}\n`;
  writeTree(root, map);
  return root;
}
const job = (root, rel) => ({ rel, abs: path.join(root, rel), lang: "typescript", project: { deps: [], frappe: null } });

test("the real worker gives exactly the in-process record", async () => {
  const root = files(3);
  const pool = createPool();
  try {
    for (const rel of ["f0.ts", "f1.ts", "f2.ts"]) {
      const a = await pool.run(job(root, rel));
      const b = extractFile(job(root, rel));
      assert.equal(a.ok, true);
      assert.deepEqual({ rec: a.rec, x: a.x, blob: a.blob }, { rec: b.rec, x: b.x, blob: b.blob });
    }
    assert.equal(pool.stats.spawned, 1);
  } finally { pool.close(); }
});

test("a worker that hangs is killed at the deadline; the next file gets a new worker", async () => {
  const root = files(1, { "hang.ts": "export const x = 1;\n" });
  const pool = createPool({ workerPath: fakeWorker(), fileTimeoutMs: LIMIT_MS });
  try {
    const t = Date.now();
    const hung = await pool.run(job(root, "hang.ts"));
    assert.deepEqual([hung.ok, hung.error], [false, "timeout"]);
    assert.ok(Date.now() - t < 10_000, "this pool's limit, not the default of 10 s");
    const next = await pool.run(job(root, "f0.ts"));
    assert.equal(next.ok, true);
    assert.equal(pool.stats.timedOut, 1);
    assert.equal(pool.stats.spawned, 2);
  } finally { pool.close(); }
});

test("a worker crash fails only its file and a new worker takes the next one", async () => {
  const root = files(2, { "crash.ts": "export const x = 1;\n" });
  const pool = createPool({ workerPath: fakeWorker() });
  try {
    const a = await pool.run(job(root, "f0.ts"));
    const crashed = await pool.run(job(root, "crash.ts"));
    const b = await pool.run(job(root, "f1.ts"));
    assert.equal(a.ok, true);
    assert.equal(crashed.ok, false);
    assert.equal(b.ok, true);
    assert.notEqual(a.pid, b.pid);
    assert.equal(pool.stats.crashed, 1);
  } finally { pool.close(); }
});

test("workers are recycled after N files, and when they report an RSS over the limit", async () => {
  const root = files(5);
  const byCount = createPool({ workerPath: fakeWorker(), recycleFiles: 2 });
  try {
    const pids = [];
    for (let i = 0; i < 5; i++) pids.push((await byCount.run(job(root, `f${i}.ts`))).pid);
    assert.equal(new Set(pids).size, 3);
    assert.equal(byCount.stats.recycled, 2);
  } finally { byCount.close(); }
  const byRss = createPool({ workerPath: fakeWorker({ rss: 700 * 1024 * 1024 }) });
  try {
    const a = await byRss.run(job(root, "f0.ts"));
    const b = await byRss.run(job(root, "f1.ts"));
    assert.notEqual(a.pid, b.pid);
    assert.equal(byRss.stats.recycled >= 1, true);
  } finally { byRss.close(); }
});

test("a refresh through misbehaving workers still maps every file, with regex in-process", async () => {
  const root = files(3, { "hang.ts": "export function hung() {}\n", "crash.ts": "export function crashed() {}\n" });
  const store = openStore({ root, dir: path.join(tempDir("phd-cm-wstore-"), "s") });
  const r = await refresh({ scope: "repo", root }, { store, useWorker: true, pool: { workerPath: fakeWorker(), fileTimeoutMs: LIMIT_MS } });
  assert.equal(r.status, "built", r.error);
  assert.equal(r.manifest.counts.files, 5);
  assert.equal(r.state.stats.workerFailures, 2);
  const recs = store.readAllRecords();
  assert.equal(recs.get("hang.ts").rec.d[0][0], "hung");
  assert.equal(recs.get("crash.ts").rec.t, "rx");
});

test("a grammar whose SHA-256 differs from its pin is refused, and the build uses regex", async () => {
  const dir = tempDir("phd-cm-grammars-");
  mkdirSync(path.join(dir, "LICENSES"));
  writeFileSync(path.join(dir, "web-tree-sitter.wasm"), "not really wasm");
  writeFileSync(path.join(dir, "tree-sitter-typescript.wasm"), "tampered");
  const sha = "0".repeat(64);
  writeFileSync(path.join(dir, "pins.json"), JSON.stringify({
    v: 1,
    runtime: { license: "MIT", sha256: { "web-tree-sitter.wasm": sha } },
    grammars: { typescript: { license: "MIT", sha256: { "tree-sitter-typescript.wasm": sha } }, ruby: { license: "GPL-3.0", sha256: { "x.wasm": sha } } },
  }));
  const st = grammarStatus({ dir });
  assert.equal(st.available, false);
  assert.equal(st.languages.typescript.ok, false);
  assert.match(st.languages.typescript.problems.join(" "), /does not match its sha256 pin/);
  assert.match(st.languages.ruby.problems.join(" "), /licence GPL-3\.0 is not allowed/);
  const root = files(1);
  const store = openStore({ root, dir: path.join(tempDir("phd-cm-gstore-"), "s") });
  const r = await refresh({ scope: "repo", root }, { store, grammarsDir: dir });
  assert.equal(r.manifest.tiers.ts, 0);
  assert.equal(r.manifest.tiers.rx, 1);
  assert.match(r.state.extractor.reason, /runtime did not verify/);
});

test("tree.delete after every parse (spy)", { skip: "tier 1 is not built: no web-tree-sitter runtime or grammar is vendored (see lib/codemap/grammars/README.md)" }, () => {});
