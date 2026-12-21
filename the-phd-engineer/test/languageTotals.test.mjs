import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { walkProject } from "../lib/index/walk.mjs";

test("count recognized source bytes and files before tree pruning, skip large dependency folders and minified bundles", async t => {
  const dir = await mkdtemp(join(tmpdir(), "phd-languages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const sub of ["node_modules", "a/b/c/d"]) await mkdir(join(dir, sub), { recursive: true });
  for (const [file, size] of [["a.ts", 250], ["b.TSX", 250], ["a/b/c/d/logic.py", 500], ["node_modules/big.js", 2000], ["bundle.min.js", 50], ["image.jpg", 800]]) {
    await writeFile(join(dir, file), "x".repeat(size));
  }
  const { dirTree } = await walkProject(dir);
  assert.deepEqual(dirTree.languages, [{ name: "Python", bytes: 500, files: 1 }, { name: "TypeScript", bytes: 500, files: 2 }]);
});
