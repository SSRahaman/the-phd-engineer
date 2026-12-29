import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  A dashboard on a machine of the owner's own whose database is a PostgreSQL server
  (`PHD_DB_BACKEND=postgres`): the setting, the factory and Settings -> Cloud, as selfHosted.test.ts
  holds them for SQLite.

  The setting and the self-check's wording are held everywhere. What needs a server runs when
  PHD_TEST_DATABASE_URL names a throwaway database, and is skipped with the reason otherwise.
*/

const NAMES = [
  "PHD_MODE", "K_SERVICE", "PHD_DB_BACKEND", "PHD_SQLITE_FILE", "PHD_DATA_DIR", "PHD_DISK_DURABLE", "PHD_DATABASE_URL", "PHD_PG_SCHEMA",
  "PHD_OBJECTS_BACKEND", "PHD_OBJECTS_DIR", "PHD_GCS_BUCKET", "PHD_S3_BUCKET", "PHD_S3_ENDPOINT", "PHD_S3_REGION",
  "AWS_REGION", "AWS_DEFAULT_REGION", "PHD_AUTH", "PHD_SECRET", "PHD_PUBLIC_URL", "PHD_CRON_SECRET", "PHD_SETUP_CODE",
  "FIRESTORE_EMULATOR_HOST", "STORAGE_EMULATOR_HOST", "PHD_GCP_PROJECT", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "PHD_PLATFORM", "PHD_BACKUP_DIR", "PHD_DATABASE_ELSEWHERE",
];
// This file is about the choice of database itself (test/backend-override.mjs).
delete process.env.PHD_TEST_DB_BACKEND;
const PG_URL = process.env.PHD_TEST_DATABASE_URL?.trim() || "";
const SKIP = PG_URL ? undefined : "PHD_TEST_DATABASE_URL is not set — point it at a throwaway PostgreSQL database to run the Postgres data-store tests";
const saved = new Map(NAMES.map((n) => [n, process.env[n]]));
for (const n of NAMES) delete process.env[n];
process.env.PHD_MODE = "local";

const { loadConfig, resetConfigCache } = await import("../src/lib/config");
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { SETTINGS } = await import("../src/lib/store/collections");
const { cloudStatus, pgDurableCheck } = await import("../src/lib/cloudStatus");
const { freshSchema } = await import("./pgHarness");

// Every folder a test makes is removed when the file is done.
const made: string[] = [];
const tmp = (name: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `phd-selfpg-${name}-`)); made.push(d); return d; };

async function withEnv<T>(vars: Record<string, string>, fn: () => T | Promise<T>): Promise<T> {
  for (const n of NAMES) delete process.env[n];
  Object.assign(process.env, vars);
  resetConfigCache(); resetStores();
  try { return await fn(); }
  finally {
    resetStores(); resetConfigCache();
    for (const n of NAMES) delete process.env[n];
    process.env.PHD_MODE = "local";
  }
}
const configOf = (vars: Record<string, string>) => withEnv(vars, () => loadConfig());
const refused = (vars: Record<string, string>, why: RegExp, message: string) =>
  withEnv(vars, () => { assert.throws(() => loadConfig(), why, message); });
const byId = (s: Awaited<ReturnType<typeof cloudStatus>>) => Object.fromEntries(s.checks.map((c) => [c.id, c]));
/** Drop a test schema through a pool of its own. */
async function dropSchema(schema: string) {
  const { openPg } = await import("../src/lib/store/postgres/pool");
  const db = await openPg(PG_URL, schema);
  try { await db.run(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await db.close(); }
}

test.after(() => {
  resetStores();
  for (const [n, v] of saved) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

// ── the setting ──────────────────────────────────────────────────────────────

test("postgres is a database you can choose; its schema is phd unless named, and a bad name is refused", async () => {
  assert.deepEqual((await configOf({ PHD_DB_BACKEND: "postgres" })).db, { backend: "postgres", schema: "phd" }, "no Google project, no file, and the URL is not in the config");
  assert.equal((await configOf({ PHD_DB_BACKEND: "PostgreS", PHD_PG_SCHEMA: "work_2" })).db.schema, "work_2");
  for (const bad of ["Phd", "1phd", "phd-x", "phd;drop", "a".repeat(42), "\"phd\""]) {
    await refused({ PHD_DB_BACKEND: "postgres", PHD_PG_SCHEMA: bad }, /PHD_PG_SCHEMA=".*" is not a schema name/, `"${bad.slice(0, 12)}" is refused`);
  }
  const cfg = await configOf({ PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: "postgresql://phd:not-a-real-password@db.example.test/phd" });
  assert.ok(!JSON.stringify(cfg).includes("not-a-real-password") && !JSON.stringify(cfg).includes("db.example.test"), "the address, a secret, is never copied into the config");
});

test("a hosted dashboard on postgres needs no durable-disk statement and no data folder: the server keeps the data", async () => {
  const cfg = await configOf({ PHD_MODE: "hosted", PHD_DB_BACKEND: "postgres" });
  assert.equal(cfg.db.backend, "postgres");
  assert.equal(cfg.objects.backend, "gcs", "files still follow the old rule: hosted with no durable disk means a bucket");
  assert.equal((await configOf({ K_SERVICE: "phd", PHD_DB_BACKEND: "postgres" })).db.backend, "postgres", "on Cloud Run too (a managed PostgreSQL)");
  const dir = tmp("cfg");
  const mac = await configOf({ PHD_MODE: "hosted", PHD_DB_BACKEND: "postgres", PHD_DISK_DURABLE: "1", PHD_DATA_DIR: dir });
  assert.equal(mac.objects.backend, "fs", "a Mac mini on postgres keeps its files in a folder on its disk, as it does on sqlite");
  await refused({ PHD_MODE: "hosted", PHD_DB_BACKEND: "postgres", PHD_DISK_DURABLE: "1" }, /PHD_DATA_DIR is not set/, "but that folder still has to be named");
});

test("the durability check: ok with fsync_writethrough, a warning that names the fix otherwise", async () => {
  const ok = (await pgDurableCheck(async () => ({ walSyncMethod: "fsync_writethrough" })))!;
  assert.equal(ok.state, "ok");
  const warn = (await pgDurableCheck(async () => ({ walSyncMethod: "open_datasync" })))!;
  assert.equal(warn.state, "warn");
  assert.match(warn.detail, /power cut.*wal_sync_method is open_datasync/);
  assert.match(warn.fix ?? "", /deploy\/macmini\/setup\.sh again/);
  const unreadable = (await pgDurableCheck(async () => { throw new Error("permission denied"); }))!;
  assert.equal(unreadable.state, "warn", "a failure to read is a warning, never a failure of the deployment");
});

test("a server that does not answer is said in words, also when its name has two addresses (#card1921)", async () => {
  const { openPg, reachable } = await import("../src/lib/store/postgres/pool");
  const said = /^the PostgreSQL server did not answer \(ECONNREFUSED\)\. Check that it is running/;
  // "localhost" is 127.0.0.1 and ::1 on most computers: Node then fails with one error that holds both, and its own text is empty.
  for (const host of ["127.0.0.1", "localhost"]) await assert.rejects(openPg(`postgresql://phd@${host}:1/phd?connect_timeout=3`, "phd"), { message: said }, host);
  const refused = Object.assign(new Error("connect ECONNREFUSED ::1:5432"), { code: "ECONNREFUSED", syscall: "connect" });
  assert.match((reachable(new AggregateError([refused, refused])) as Error).message, said);
  const other = new AggregateError([]);
  assert.equal(reachable(other), other, "what is no failure to connect stays as it is");
});

test("the self-check when the server cannot be reached: a failure with the PostgreSQL fix, never the Google script, never the address", async () => {
  const secret = `pw-${Date.now().toString(36)}-unused`; // made here; no server has it
  await withEnv({ PHD_MODE: "local", PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: `postgresql://phd:${secret}@127.0.0.1:1/phd?connect_timeout=3`, PHD_DATA_DIR: tmp("down") }, async () => {
    const status = await cloudStatus();
    const checks = byId(status);
    assert.equal(status.ok, false);
    assert.equal(checks.db.state, "fail");
    assert.match(checks.db.detail, /^Could not reach PostgreSQL: /);
    assert.match(checks.db.fix ?? "", /PostgreSQL server is running and that PHD_DATABASE_URL points at it/);
    const all = JSON.stringify(status);
    assert.ok(!all.includes(secret) && !all.includes("127.0.0.1:1"), "neither the password nor the address is in the answer");
    assert.ok(!all.includes("deploy.sh"));
  });
  await withEnv({ PHD_MODE: "local", PHD_DB_BACKEND: "postgres", PHD_DATA_DIR: tmp("nourl") }, async () => {
    await assert.rejects(getStore(), /PHD_DATABASE_URL is not set/);
    const checks = byId(await cloudStatus());
    assert.match(checks.db.detail, /PHD_DATABASE_URL is not set/);
  });
  await withEnv({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1", PHD_PLATFORM: "macmini", PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: "postgresql:///phd?host=/nonexistent-socket-dir", PHD_DATA_DIR: tmp("macdown"), PHD_SECRET: `x-${Date.now().toString(36)}-y` }, async () => {
    const checks = byId(await cloudStatus());
    assert.equal(checks.db.state, "fail");
    assert.match(checks.db.fix ?? "", /phdctl logs postgres/, "on the Mac mini the fix names the database's log");
  });
});

// ── the factory and the self-check, on a real server ─────────────────────────

test("projects and sign-in documents land in one schema, on one pool, and outlive a restart", { skip: SKIP }, async () => {
  const schema = freshSchema("factory");
  try {
    await withEnv({ PHD_MODE: "local", PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: PG_URL, PHD_PG_SCHEMA: schema, PHD_DATA_DIR: tmp("factory") }, async () => {
      const store = await getStore();
      const project = await store.createProject({ name: "Bench on the Mac mini", slug: "bench" });
      const docs = await getDocStore();
      await docs.set(SETTINGS, "workspace", { name: "home" });
      await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? docs.set(SETTINGS, `k${i}`, { i }) : store.createProject({ name: `p${i}`, slug: `p${i}` }))));
      const pools = (globalThis as unknown as { __phdPg?: Map<string, unknown> }).__phdPg;
      assert.equal(pools?.size, 1, "one pool for the rows and the documents");

      resetStores(); // what a restart does to the process's stores
      assert.equal((globalThis as unknown as { __phdPg?: unknown }).__phdPg, undefined, "dropping the stores lets go of the pool");
      const again = await getStore();
      assert.equal((await again.getProject(project.id))?.name, "Bench on the Mac mini");
      assert.equal((await again.listProjects()).length, 11);
      assert.deepEqual(await (await getDocStore()).get(SETTINGS, "workspace"), { id: "workspace", name: "home" });
    });
  } finally { await dropSchema(schema); }
});

test("the self-check on postgres: healthy, named by its schema, and the address never leaves the server", { skip: SKIP }, async () => {
  const schema = freshSchema("status");
  const secret = `pg-status-${Date.now().toString(36)}`; // made here; not a real secret
  try {
    await withEnv({ PHD_MODE: "hosted", PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: PG_URL, PHD_PG_SCHEMA: schema, PHD_DISK_DURABLE: "1", PHD_DATA_DIR: tmp("status"), PHD_SECRET: secret, PHD_PUBLIC_URL: "https://phd.example.test", PHD_SETUP_CODE: "setup-code-for-this-test" }, async () => {
      const status = await cloudStatus();
      const checks = byId(status);
      assert.equal(status.ok, true, JSON.stringify(status.checks.filter((c) => c.state === "fail")));
      assert.match(checks.db.detail, new RegExp(`^PostgreSQL answered in \\d+ ms \\(schema ${schema}\\)\\.$`));
      assert.equal(checks["db-write"].state, "ok");
      assert.equal(checks.indexes, undefined, "composite indexes are a Firestore matter");
      assert.equal(checks["db-durable"], undefined, "the durability check is for the Mac mini, where the server runs beside the app");
      assert.deepEqual(status.database, { backend: "postgres", project: null, databaseId: "", prefix: "", emulator: false, file: null, schema });
      const all = JSON.stringify(status);
      assert.ok(!all.includes(PG_URL) && !all.includes(secret) && !all.includes("deploy.sh"));
    });
    await withEnv({ PHD_MODE: "hosted", PHD_PLATFORM: "macmini", PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: PG_URL, PHD_PG_SCHEMA: schema, PHD_DISK_DURABLE: "1", PHD_DATA_DIR: tmp("status-mac"), PHD_SECRET: secret }, async () => {
      const checks = byId(await cloudStatus());
      assert.ok(checks["db-durable"], "on the Mac mini the server's flushing is checked");
      assert.match(checks["db-durable"].detail, /wal_sync_method/);
    });
    // A database elsewhere has a disk of its own, and the way out would change the Mac (#card1919).
    const backups = tmp("status-mac-backups");
    await withEnv({ PHD_MODE: "hosted", PHD_PLATFORM: "macmini", PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: PG_URL, PHD_PG_SCHEMA: schema, PHD_DISK_DURABLE: "1", PHD_DATA_DIR: tmp("status-elsewhere"), PHD_SECRET: secret, PHD_BACKUP_DIR: backups, PHD_DATABASE_ELSEWHERE: "1" }, async () => {
      const checks = byId(await cloudStatus());
      assert.equal(checks["db-durable"], undefined);
      assert.deepEqual([checks.backup.state, checks.backup.label], ["ok", "Nightly backup of the files"]);
    });
  } finally { await dropSchema(schema); }
});
