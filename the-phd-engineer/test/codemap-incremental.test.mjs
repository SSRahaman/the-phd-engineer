/**
 * The refresh is incremental and never loses the last good map (§8.2, §8.3; verifier note 13):
 * one edit re-extracts one file, renames, deletes against cap-skips, the racy-mtime rule, HEAD
 * moving alone, a second edit to a dirty file, a crash before state.json, unchanged shards keeping
 * their keys, a folder outside git, a tracked file deleted or replaced by a link or a folder, a
 * conflicted merge's three stages, the file cap on the tracked + untracked union, an overlay
 * across a branch switch, a hook's overlay written during a refresh, and a repository whose config
 * cannot be guarded.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanup, git, makeRepo, sandbox, tempDir, writeTree } from "./helpers/fixtures.mjs";
import { extractInline, loadLocal, refresh } from "../lib/codemap/build.mjs";
import { listFiles } from "../lib/codemap/files.mjs";
import { openStore } from "../lib/codemap/store.mjs";

after(cleanup);

const fn = (name, body = "return 1;") => `export function ${name}() {\n  ${body}\n}\n`;

/** A scope with a store in a temp folder and a refresh that records which files it extracted. */
function scopeAt(root) {
  const store = openStore({ root, dir: path.join(tempDir("phd-cm-inc-store-"), "s") });
  const run = async (o = {}) => {
    const extracted = [];
    const r = await refresh({ scope: "repo", root }, { store, onExtract: (rel) => extracted.push(rel), ...o });
    return { ...r, extracted };
  };
  return { store, run };
}
const repo = (files) => { const box = sandbox(); const root = path.join(box.root, "repo"); makeRepo(root, box.env, files); return { root, env: box.env }; };
/** Age every file so the racy rule (mtime within 2 s of the scan) does not apply. */
function age(root, ms = 60_000) {
  const t = (Date.now() - ms) / 1000;
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name === ".git") continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) utimesSync(p, t, t); } };
  walk(root);
}

test("editing one file re-extracts that file only; a fresh tree is not rebuilt at all", async () => {
  const { root, env } = repo({ "a.ts": fn("alpha"), "b.ts": fn("beta"), "c.ts": fn("gamma") });
  age(root);
  const { run } = scopeAt(root);
  const first = await run();
  assert.deepEqual(first.extracted.sort(), ["a.ts", "b.ts", "c.ts"]);
  assert.equal((await run()).status, "fresh");
  writeFileSync(path.join(root, "b.ts"), fn("beta", "return 2;"));
  const second = await run();
  assert.equal(second.status, "built");
  assert.deepEqual(second.extracted, ["b.ts"]);
  void env;
});

test("a rename drops the old path and maps the new one", async () => {
  const { root, env } = repo({ "a.ts": fn("alpha"), "b.ts": fn("beta") });
  age(root);
  const { run, store } = scopeAt(root);
  await run();
  git(root, env, "mv", "a.ts", "renamed.ts");
  const r = await run();
  assert.deepEqual(r.extracted, ["renamed.ts"]);
  const all = store.readAllRecords();
  assert.equal(all.has("a.ts"), false);
  assert.equal(all.has("renamed.ts"), true);
});

test("a deleted file is removed; a file skipped by the cap is kept in the store, out of the snapshot", async () => {
  const root = tempDir("phd-cm-cap-");
  writeTree(root, { "a.ts": fn("alpha"), "b.ts": fn("beta"), "c.ts": fn("gamma") });
  age(root);
  const { run, store } = scopeAt(root);
  await run();
  const capped = await run({ maxFiles: 2, reason: "full" });
  assert.equal(capped.manifest.stats.skipped, 1);
  assert.equal(capped.manifest.counts.files, 2);
  assert.equal(store.readAllRecords().has("c.ts"), true, "skipped ≠ deleted");
  unlinkSync(path.join(root, "a.ts"));
  const after = await run({ maxFiles: 2 });
  assert.equal(store.readAllRecords().has("a.ts"), false);
  assert.equal(after.manifest.counts.files, 2);
});

test("the racy rule: a same-size edit that keeps its mtime is caught when the file was new at the last scan", async () => {
  const root = tempDir("phd-cm-racy-");
  writeTree(root, { "a.ts": fn("aaaa") });
  const { run, store } = scopeAt(root);
  await run();
  const st = statSync(path.join(root, "a.ts"));
  writeFileSync(path.join(root, "a.ts"), fn("bbbb"));
  utimesSync(path.join(root, "a.ts"), st.atime, st.mtime);
  const r = await run({ reason: "full" });
  assert.deepEqual(r.extracted, ["a.ts"]);
  assert.equal(store.readAllRecords().get("a.ts").rec.d[0][0], "bbbb");
});

test("HEAD moving with no file change rebuilds the manifest at the new commit without extracting", async () => {
  const { root, env } = repo({ "a.ts": fn("alpha") });
  age(root);
  const { run } = scopeAt(root);
  const first = await run();
  git(root, env, "commit", "-q", "--allow-empty", "-m", "nothing");
  const r = await run();
  assert.equal(r.status, "built");
  assert.deepEqual(r.extracted, []);
  assert.notEqual(r.manifest.commit, first.manifest.commit);
  assert.equal(r.manifest.commit, git(root, env, "rev-parse", "HEAD"));
});

test("a second edit to an already-dirty file changes the signature", async () => {
  const { root } = repo({ "a.ts": fn("alpha") });
  const { run, store } = scopeAt(root);
  writeFileSync(path.join(root, "a.ts"), fn("alpha", "return 2;"));
  await run();
  const sig = store.readState().sig;
  assert.equal(store.readState().files["a.ts"] !== undefined, true);
  writeFileSync(path.join(root, "a.ts"), fn("alpha", "return 33;"));
  const r = await run();
  assert.equal(r.status, "built");
  assert.notEqual(store.readState().sig, sig);
  assert.deepEqual(r.extracted, ["a.ts"]);
});

test("a crash after the objects but before state.json leaves the old baseline in place", async () => {
  const root = tempDir("phd-cm-crash-");
  writeTree(root, { "a.ts": fn("alpha") });
  const { run, store } = scopeAt(root);
  const good = await run();
  writeFileSync(path.join(root, "a.ts"), fn("omega"));
  const crashed = await run({ beforeState: () => { throw new Error("power cut"); } });
  assert.equal(crashed.status, "failed");
  assert.equal(store.readState().manifest, good.manifestKey, "state.json still names the last good manifest");
  assert.match(store.readState().lastError, /power cut/);
  const { snapshot } = loadLocal({ store, root });
  assert.ok(snapshot.byName.has("alpha"), "the old snapshot still loads whole");
  const next = await run();
  assert.equal(next.status, "built");
  assert.ok(loadLocal({ store, root }).snapshot.byName.has("omega"));
});

test("content-addressed keys: untouched files shards and docs keep their keys after an edit", async () => {
  const root = tempDir("phd-cm-keys-");
  const files = { "README.md": "# Tools\n" };
  for (let i = 0; i < 260; i++) files[`src/f${i}.ts`] = fn(`fn${i}`);
  writeTree(root, files);
  age(root);
  const { run, store } = scopeAt(root);
  const a = await run();
  writeFileSync(path.join(root, "src/f7.ts"), fn("fn7", "return 7;"));
  const b = await run();
  assert.equal(a.manifest.files.n, 2);
  const same = a.manifest.files.keys.filter((k) => b.manifest.files.keys.includes(k));
  assert.equal(same.length, 1, "the shard without f7 keeps its key");
  assert.deepEqual(a.manifest.docs, b.manifest.docs);
  assert.ok(store.readObject(same[0]));
});

test("outside git: an edit changes the file-list signature and is re-extracted", async () => {
  const root = tempDir("phd-cm-nogit-");
  writeTree(root, { "a.ts": fn("alpha"), "b.ts": fn("beta") });
  age(root);
  const { run, store } = scopeAt(root);
  await run();
  assert.equal(store.readState().head, null);
  assert.equal((await run()).status, "fresh");
  writeFileSync(path.join(root, "a.ts"), fn("alpha2"));
  const r = await run();
  assert.equal(r.status, "built");
  assert.deepEqual(r.extracted, ["a.ts"]);
});

test("a tracked file deleted in the work tree, or replaced by a link or a folder, is removed and never read", async () => {
  const { root } = repo({ "a.ts": fn("alpha"), "b.ts": fn("beta"), "c.ts": fn("gamma"), "outside.txt": "x" });
  age(root);
  const { run, store } = scopeAt(root);
  await run();
  unlinkSync(path.join(root, "a.ts"));
  unlinkSync(path.join(root, "b.ts"));
  symlinkSync(path.join(root, "c.ts"), path.join(root, "b.ts"));
  unlinkSync(path.join(root, "c.ts"));
  mkdirSync(path.join(root, "c.ts"));
  const r = await run();
  assert.deepEqual(r.extracted, []);
  assert.deepEqual([...store.readAllRecords().keys()], []);
  assert.equal(r.manifest.counts.files, 0);
});

test("a conflicted merge lists a path once per stage; it is mapped once", async () => {
  const { root, env } = repo({ "a.ts": fn("alpha") });
  git(root, env, "checkout", "-q", "-b", "other");
  writeFileSync(path.join(root, "a.ts"), fn("alpha", "return 2;"));
  git(root, env, "commit", "-q", "-am", "other");
  git(root, env, "checkout", "-q", "main");
  writeFileSync(path.join(root, "a.ts"), fn("alpha", "return 3;"));
  git(root, env, "commit", "-q", "-am", "main");
  try { git(root, env, "merge", "-q", "other"); } catch { /* the conflict is the point */ }
  assert.match(git(root, env, "ls-files", "-u"), /a\.ts[\s\S]*a\.ts[\s\S]*a\.ts/);
  const { run } = scopeAt(root);
  const r = await run();
  assert.deepEqual(r.extracted, ["a.ts"]);
  assert.equal(r.manifest.counts.files, 1);
});

test("the cap applies to the whole list: 30,001 files keep sources, then tests, then vendored code", async () => {
  const root = tempDir("phd-cm-cap30k-");
  for (const d of ["src", "test", "third_party/lib"]) mkdirSync(path.join(root, d), { recursive: true });
  for (let i = 0; i < 29_998; i++) writeFileSync(path.join(root, "src", `s${i}.ts`), "");
  writeFileSync(path.join(root, "test", "t1.test.ts"), "");
  writeFileSync(path.join(root, "test", "t2.test.ts"), "");
  writeFileSync(path.join(root, "third_party", "lib", "v.js"), "");
  const l = await listFiles(root, { git: false });
  assert.equal(l.files.length, 30_000);
  assert.equal(l.skipped, 1);
  assert.deepEqual(l.over, ["third_party/lib/v.js"]);
  assert.ok(l.files.some((f) => f.rel === "test/t2.test.ts"));
});

test("an overlay from before a branch switch is ignored, and the next refresh deletes it", async () => {
  const { root, env } = repo({ "a.ts": fn("alpha") });
  git(root, env, "checkout", "-q", "-b", "feature");
  writeFileSync(path.join(root, "a.ts"), fn("featureOnly"));
  git(root, env, "commit", "-q", "-am", "feature");
  git(root, env, "checkout", "-q", "main");
  const { run, store } = scopeAt(root);
  await run();
  writeFileSync(path.join(root, "a.ts"), fn("editedOnMain"));
  const ov = extractInline({ store, root, rel: "a.ts" });
  assert.equal(ov.rec.d[0][0], "editedOnMain");
  assert.ok(loadLocal({ store, root }).snapshot.byName.has("editedOnMain"), "the overlay applies while its stamp matches");
  git(root, env, "checkout", "-q", "-f", "feature");
  const now = Date.now() / 1000 + 5;
  utimesSync(path.join(root, "a.ts"), now, now);
  assert.equal(loadLocal({ store, root }).snapshot.byName.has("editedOnMain"), false, "stamp mismatch: ignored");
  assert.equal(store.listOverlays().length, 1);
  await run();
  assert.equal(store.listOverlays().length, 0, "deleted by the refresh");
  assert.ok(loadLocal({ store, root }).snapshot.byName.has("featureOnly"));
});

test("a hook's overlay written while a refresh runs is neither lost nor able to corrupt records/", async () => {
  const root = tempDir("phd-cm-race-");
  writeTree(root, { "a.ts": fn("alpha"), "b.ts": fn("beta") });
  age(root);
  const { store } = scopeAt(root);
  await refresh({ scope: "repo", root }, { store });
  writeFileSync(path.join(root, "a.ts"), fn("alpha2"));
  let wrote = false;
  const r = await refresh({ scope: "repo", root }, {
    store,
    onExtract: () => {
      if (wrote) return;
      wrote = true;
      writeFileSync(path.join(root, "b.ts"), fn("betaFromHook"));
      extractInline({ store, root, rel: "b.ts" });
    },
  });
  assert.equal(r.status, "built");
  for (const [rel, e] of store.readAllRecords()) assert.equal(e.rec.p, rel, "records/ holds whole records");
  assert.equal(store.listOverlays().length, 1, "the hook's overlay is kept: its file still matches its stamp");
  assert.ok(loadLocal({ store, root }).snapshot.byName.has("betaFromHook"));
  const next = await refresh({ scope: "repo", root }, { store });
  assert.equal(next.status, "built");
  assert.equal(store.listOverlays().length, 0, "folded in, then deleted");
  assert.equal(store.readAllRecords().get("b.ts").rec.d[0][0], "betaFromHook");
});

test("a repository config the guard cannot neutralise: status is never run, the file-list signature is used", async () => {
  const { root, env } = repo({ "a.ts": fn("alpha"), ".gitattributes": "*.ts filter=we-ird!\n" });
  const marker = path.join(tempDir("phd-cm-marker-"), "ran");
  git(root, env, "config", "filter.we-ird!.clean", `sh -c 'touch "${marker}"; cat'`);
  const t = Date.now() / 1000 + 3;
  utimesSync(path.join(root, "a.ts"), t, t);
  const { run, store } = scopeAt(root);
  const r = await run();
  assert.equal(r.status, "built");
  assert.equal(store.readState().guard.ok, false);
  assert.equal(existsSync(marker), false, "the repository's clean filter never ran");
  writeFileSync(path.join(root, "a.ts"), fn("alpha2"));
  const again = await run();
  assert.equal(again.status, "built", "the file-list signature saw the edit");
  assert.equal(existsSync(marker), false);
  rmSync(marker, { force: true });
});
