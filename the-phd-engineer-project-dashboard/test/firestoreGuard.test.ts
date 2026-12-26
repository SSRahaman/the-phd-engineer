import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resetConfigCache } from "../src/lib/config";
import { closeFirestore, firestore } from "../src/lib/store/firestore/client";
import { getDocStore, getStore, resetStores } from "../src/lib/store";

/*
  A test never opens the real database (#card1432).

  >>> This file is ABOUT the choice of database, so it opts out of the runs on SQLite and PostgreSQL
  (test/backend-override.mjs), and it deletes the variable that every other test sets.
*/
delete process.env.PHD_TEST_DB_BACKEND;
const NAMES = ["PHD_DB_BACKEND", "FIRESTORE_EMULATOR_HOST", "PHD_TEST_REAL_FIRESTORE"] as const;
const before = NAMES.map((n) => [n, process.env[n]] as const);
const only = (env: Partial<Record<(typeof NAMES)[number], string>>) => {
  for (const n of NAMES) { delete process.env[n]; if (env[n]) process.env[n] = env[n]; }
  resetConfigCache();
};
afterEach(async () => {
  await closeFirestore();
  for (const [n, v] of before) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
  resetConfigCache();
  resetStores();
});

const REFUSED = /about to open the real Firestore database\. Set PHD_DB_BACKEND=memory/;

test("a test that names no database is refused, by the rows and by the documents", async () => {
  only({});
  assert.throws(() => firestore(), REFUSED);
  await assert.rejects(getStore().then((s) => s.listProjects()), REFUSED);
  await assert.rejects(getDocStore().then((d) => d.get("settings", "x")), REFUSED);
});

test("the emulator, and a test that says it means the real one, still get a client", async () => {
  only({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:1" });
  assert.equal(typeof firestore().collection, "function");
  only({ PHD_TEST_REAL_FIRESTORE: "1" });
  assert.equal(typeof firestore().collection, "function", "a client is made; nothing is asked of it here");
});

test("a program that a test starts is refused too, and an ordinary one is not", () => {
  const code = `const { firestore } = await import("./src/lib/store/firestore/client.ts"); try { firestore(); console.log("opened"); } catch (e) { console.log(e.message); }`;
  const run = (env: Record<string, string>) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", "./test/resolve-ts.mjs", "--input-type=module", "-e", code], { encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", PHD_GCP_PROJECT: "demo-phd", ...env } }).stdout.trim();
  assert.match(run({ NODE_TEST_CONTEXT: "child-v8" }), REFUSED);
  assert.equal(run({}), "opened");
});
