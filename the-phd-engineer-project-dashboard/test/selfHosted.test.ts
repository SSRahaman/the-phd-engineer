import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  A dashboard on a machine of the owner's own (a Mac mini, a rented server): the database is one
  SQLite file on that machine's disk and the files are in a folder beside it. No cloud account.

  What is held here:
  1. the SETTING — `PHD_DB_BACKEND=sqlite`, `PHD_SQLITE_FILE`, `PHD_DISK_DURABLE` — and the rules
     that keep a hosted dashboard from putting its only copy of the data where it will vanish;
  2. the FACTORY — the rows and the documents land in ONE file, on ONE handle, and are still
     there after the process's stores are dropped and built again (a restart);
  3. Settings -> Cloud — a healthy self-hosted dashboard reads healthy, and is never told to run
     the Google Cloud deploy script.

  The drivers themselves are held by store.sqlite.test.ts and docstore.sqlite.test.ts.
*/

const NAMES = [
  "PHD_MODE", "K_SERVICE", "PHD_DB_BACKEND", "PHD_SQLITE_FILE", "PHD_DATA_DIR", "PHD_DISK_DURABLE",
  "PHD_OBJECTS_BACKEND", "PHD_OBJECTS_DIR", "PHD_GCS_BUCKET", "PHD_S3_BUCKET", "PHD_S3_ENDPOINT", "PHD_S3_REGION",
  "AWS_REGION", "AWS_DEFAULT_REGION", "PHD_AUTH", "PHD_SECRET", "PHD_PUBLIC_URL", "PHD_CRON_SECRET", "PHD_SETUP_CODE",
  "FIRESTORE_EMULATOR_HOST", "STORAGE_EMULATOR_HOST", "PHD_GCP_PROJECT", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "PHD_PLATFORM", "PHD_BACKUP_DIR",
  "PHD_DATABASE_URL", "PHD_PG_SCHEMA", "PHD_DATABASE_ELSEWHERE",
];
// This file is about the choice of database itself, so `npm run test:sqlite` must not rewrite
// the choices it makes (test/backend-override.mjs).
delete process.env.PHD_TEST_DB_BACKEND;
const saved = new Map(NAMES.map((n) => [n, process.env[n]]));
for (const n of NAMES) delete process.env[n];
process.env.PHD_MODE = "local";

const { loadConfig, resetConfigCache } = await import("../src/lib/config");
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { DEFAULT_SQLITE_FILE, sharedSqlite } = await import("../src/lib/store/sqlite/db");
const { SETTINGS } = await import("../src/lib/store/collections");
const { cloudStatus } = await import("../src/lib/cloudStatus");
const { diskIsDurable, redeployHint } = await import("../src/lib/runtime");
const { setUpHint } = await import("../src/lib/auth/signInSettings");

// Every folder a test makes is removed when the file is done (it used to leave about ten per run in the temp folder).
const made: string[] = [];
const tmp = (name: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `phd-self-${name}-`)); made.push(d); return d; };

/** Run `fn` with exactly these settings (every other one named above is unset), on fresh stores. */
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

test.after(() => {
  resetStores();
  for (const [n, v] of saved) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

// ── 1. the setting ───────────────────────────────────────────────────────────

test("sqlite is a database you can choose; on your own computer it needs nothing else", async () => {
  const cfg = await configOf({ PHD_MODE: "local", PHD_DB_BACKEND: "sqlite" });
  assert.deepEqual(cfg.db, { backend: "sqlite", file: undefined }, "no Google project, no prefix: those are Firestore's");
  assert.equal(cfg.objects.backend, "fs");
  assert.equal((await configOf({ PHD_MODE: "local", PHD_DB_BACKEND: "sqlite", PHD_SQLITE_FILE: "other.sqlite" })).db.file, "other.sqlite");
  assert.equal((await configOf({ PHD_MODE: "local", PHD_DB_BACKEND: "SQLite" })).db.backend, "sqlite", "the name is not case-sensitive, like the others");
  // Nothing changed for anyone who did not ask: Firestore is still the default.
  assert.equal((await configOf({ PHD_MODE: "local" })).db.backend, "firestore");
  await refused({ PHD_MODE: "local", PHD_DB_BACKEND: "sqlite3" }, /PHD_DB_BACKEND="sqlite3" is not a known backend \(firestore, memory, sqlite, postgres\)/, "a typo is refused and the four names are listed");
});

test("a hosted dashboard on sqlite must be told the disk lasts, and where the data goes", async () => {
  const dir = tmp("cfg");
  await refused({ PHD_MODE: "hosted", PHD_DB_BACKEND: "sqlite", PHD_DATA_DIR: dir }, /PHD_DISK_DURABLE=1/, "without the durable-disk statement the file could be on an instance whose disk is memory");
  await refused({ K_SERVICE: "phd", PHD_DB_BACKEND: "sqlite", PHD_DATA_DIR: dir }, /On Cloud Run use firestore/, "the same on a real Cloud Run revision");
  await refused({ PHD_MODE: "hosted", PHD_DB_BACKEND: "sqlite", PHD_DISK_DURABLE: "0", PHD_DATA_DIR: dir }, /PHD_DISK_DURABLE=1/, "0 is a no");
  await refused({ PHD_MODE: "hosted", PHD_DB_BACKEND: "sqlite", PHD_DISK_DURABLE: "1" }, /PHD_DATA_DIR is not set/, "the default folder is under /tmp");
  await refused({ PHD_MODE: "hosted", PHD_DB_BACKEND: "sqlite", PHD_DISK_DURABLE: "1", PHD_GCS_BUCKET: "files-are-in-a-bucket" }, /PHD_DATA_DIR is not set/, "the database file needs a named folder even when the files are in a bucket");

  const cfg = await configOf({ PHD_MODE: "hosted", PHD_DB_BACKEND: "sqlite", PHD_DISK_DURABLE: "1", PHD_DATA_DIR: dir });
  assert.equal(cfg.db.backend, "sqlite");
  assert.equal(cfg.dataDir, dir);
  assert.equal(cfg.objects.backend, "fs", "with a durable disk and no bucket, the files stay on the machine too");
});

test("PHD_DISK_DURABLE changes where a hosted dashboard keeps files, and only when it is exactly 1", async () => {
  const dir = tmp("durable");
  // Unchanged for Cloud Run: hosted with no bucket named still means Cloud Storage.
  assert.equal((await configOf({ PHD_MODE: "hosted" })).objects.backend, "gcs");
  assert.equal((await configOf({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "0" })).objects.backend, "gcs");
  assert.equal((await configOf({ PHD_MODE: "hosted" })).dataDir, "/tmp/phd-data", "and its scratch folder is where it was");
  // A durable disk: the folder, in a place the owner named.
  assert.equal((await configOf({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1", PHD_DATA_DIR: dir })).objects.backend, "fs");
  await refused({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1" }, /PHD_DATA_DIR is not set/, "files on a durable disk need a named folder as much as the database does");
  // A bucket still wins: a Mac mini may keep its files in S3 or Cloud Storage.
  assert.equal((await configOf({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1", PHD_S3_BUCKET: "b", PHD_S3_REGION: "ap-south-1" })).objects.backend, "s3");
  assert.equal((await configOf({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1", PHD_GCS_BUCKET: "b" })).objects.backend, "gcs");
  // A typo is neither yes nor no.
  for (const typo of ["true", "yes", "on", "2", "TRUE"]) {
    await refused({ PHD_MODE: "local", PHD_DISK_DURABLE: typo }, /PHD_DISK_DURABLE="[^"]+" is not 1 or 0/, `"${typo}" is refused`);
  }
  await withEnv({ PHD_DISK_DURABLE: "1" }, () => { assert.equal(diskIsDurable(), true); });
  await withEnv({ PHD_DISK_DURABLE: " 1 " }, () => { assert.equal(diskIsDurable(), true, "spaces around the value are forgiven, as for every setting"); });
  await withEnv({ PHD_DISK_DURABLE: "true" }, () => { assert.equal(diskIsDurable(), false, "the reader alone never takes a typo for a yes"); });
  await withEnv({}, () => { assert.equal(diskIsDurable(), false); });
});

test("what to do about a wrong setting names the Google script only on Google Cloud", async () => {
  await withEnv({ K_SERVICE: "phd-engineer" }, () => { assert.match(redeployHint(), /^Run \.\/deploy\/deploy\.sh again/); });
  // Without its name the script would make, or change, the dashboard with the usual name (#card1999).
  await withEnv({ K_SERVICE: "second" }, () => {
    assert.match(redeployHint(), /^Run \.\/deploy\/deploy\.sh --service second again/);
    assert.match(setUpHint("github"), / as second-github-oauth-secret, then run \.\/deploy\/deploy\.sh --service second again with GITHUB_OAUTH_CLIENT_ID set /);
  });
  await withEnv({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1" }, () => { assert.doesNotMatch(redeployHint(), /deploy\.sh/); assert.match(redeployHint(), /restart the dashboard/); });
  await withEnv({ PHD_MODE: "hosted" }, () => { assert.doesNotMatch(redeployHint(), /deploy\.sh/); });
  await withEnv({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1", PHD_PLATFORM: "macmini" }, () => {
    assert.match(redeployHint(), /deploy\/macmini\/setup\.sh/, "a Mac set up by the kit is told to run the kit again");
    assert.doesNotMatch(redeployHint(), /deploy\/deploy\.sh/);
  });
});

test("the nightly backup: the first night to come, never one, fresh, stale; only finished folders count, and a bad folder is a warning", () => withEnv({ PHD_PLATFORM: "macmini" }, async () => {
  const { backupCheck, BACKUP_STALE_MS } = await import("../src/lib/cloudStatus");
  const dir = tmp("backups"), made = fs.statSync(dir).birthtimeMs;
  // The setup makes the folder and no copy, so a new Mac is not warned (#card1918).
  const first = await backupCheck(dir, made + 3600_000);
  assert.deepEqual([first.state, first.detail, first.fix], ["ok", "The first backup is made in the coming night.", undefined]);
  fs.mkdirSync(path.join(dir, "20261219T031700Z.partial"));   // a night that failed half way
  fs.mkdirSync(path.join(dir, "not-a-backup"));
  fs.writeFileSync(path.join(dir, "20261219T031700Z"), "a file, not a folder");
  const never = await backupCheck(dir, made + BACKUP_STALE_MS + 60_000);
  assert.equal(never.state, "warn"); assert.match(never.detail, /^No backup has ever been finished/); assert.match(never.fix!, /phdctl logs backup.*phdctl backup-now/);
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  fs.mkdirSync(path.join(dir, "20261218T031700Z"));
  const fresh = await backupCheck(dir, now);
  assert.equal(fresh.state, "ok"); assert.match(fresh.detail, /33 hours old \(1 kept\)/);
  const stale = await backupCheck(dir, now + BACKUP_STALE_MS);
  assert.equal(stale.state, "warn"); assert.match(stale.detail, /has stopped being made/); assert.equal(stale.fix, never.fix);
  assert.equal((await backupCheck(path.join(dir, "missing"), now)).state, "warn");
  // On a server without the Mac kit the owner made the job, and phdctl is not there.
  await withEnv({ PHD_PLATFORM: "" }, async () => {
    assert.equal((await backupCheck(dir, now + BACKUP_STALE_MS)).fix, "Look at the job on this server that makes the copies in the folder of PHD_BACKUP_DIR, and start it once by hand.");
  });
}));

/*
  phd-store-backup.sh can copy only the Mac's own PostgreSQL. With a database elsewhere the line said Working, and every kept
  copy held the unused one (#card1919). No warning: whether the other server makes backups cannot be seen from here.
*/
test("the nightly backup beside a database elsewhere promises the files only, in its name too", async () => {
  const { backupCheck, BACKUP_STALE_MS } = await import("../src/lib/cloudStatus");
  const dir = tmp("backups-elsewhere"), now = Date.UTC(2026, 11, 19, 12, 0, 0);
  fs.mkdirSync(path.join(dir, "20261218T031700Z"));
  await withEnv({ PHD_DATABASE_ELSEWHERE: "1", PHD_PLATFORM: "macmini" }, async () => {
    const fresh = await backupCheck(dir, now);
    assert.deepEqual([fresh.state, fresh.label], ["ok", "Nightly backup of the files"]);
    assert.match(fresh.detail, /^The newest backup is 33 hours old \(1 kept\)\. The database is not in it, .*Only backups made where that database runs hold it\.$/);
    const stale = await backupCheck(dir, now + BACKUP_STALE_MS);
    assert.equal(stale.state, "warn", "the files are still to be copied every night"); assert.match(stale.fix!, /phdctl logs backup/);
    const nothing = await backupCheck(path.join(dir, "missing"), now, false);
    assert.equal(nothing.state, "ok", "with the files in a bucket this Mac keeps nothing, so nothing is missing");
    assert.match(nothing.detail, /^There is nothing to copy on this Mac/);
  });
  // Back on the Mac's own database, the newest copy is still one of the nights without it.
  const files = path.join(dir, "20261218T031700Z");
  for (const f of ["SHA256SUMS", "objects.tar.gz"]) fs.writeFileSync(path.join(files, f), "");
  const back = await backupCheck(dir, now);
  assert.deepEqual([back.label, back.state, back.detail], ["Nightly backup", "ok",
    "The newest backup is 33 hours old and holds the files only, because the dashboard used a database elsewhere then. The first one with the database is made in the coming night."]);
  for (const f of ["phd.dump", "phd-store.sqlite"]) {
    fs.writeFileSync(path.join(files, f), "");
    assert.equal((await backupCheck(dir, now)).detail, "The newest backup is 33 hours old (1 kept).", f);
    fs.rmSync(path.join(files, f));
  }
});

// ── 2. the factory ───────────────────────────────────────────────────────────

test("projects and sign-in documents land in one file, on one handle, and outlive a restart", async () => {
  const dir = tmp("store");
  const file = path.join(dir, DEFAULT_SQLITE_FILE);
  await withEnv({ PHD_MODE: "local", PHD_DB_BACKEND: "sqlite", PHD_DATA_DIR: dir }, async () => {
    const store = await getStore();
    await store.ping();
    const project = await store.createProject({ name: "Bench on the Mac mini", slug: "bench" });
    const docs = await getDocStore();
    await docs.set(SETTINGS, "workspace", { name: "home" });
    // Both at once, many times: two handles on one file would wait on each other's lock.
    await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? docs.set(SETTINGS, `k${i}`, { i }) : store.createProject({ name: `p${i}`, slug: `p${i}` }))));

    assert.ok(fs.existsSync(file), "the default file name, under the data folder");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, "private to the user the dashboard runs as");
    const handles = (globalThis as unknown as { __phdSqlite?: Map<string, unknown> }).__phdSqlite;
    assert.deepEqual([...(handles?.keys() ?? [])], [file], "one handle, for that one file");
    const db = await sharedSqlite(file);
    assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM r_projects")?.n, 11);
    assert.equal(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM docs WHERE coll = ?", SETTINGS)?.n, 11);

    resetStores(); // what a restart does to the process's stores
    assert.equal((globalThis as unknown as { __phdSqlite?: unknown }).__phdSqlite, undefined, "dropping the stores lets go of the file");
    const again = await getStore();
    assert.equal((await again.getProject(project.id))?.name, "Bench on the Mac mini");
    assert.equal((await again.listProjects()).length, 11);
    assert.deepEqual(await (await getDocStore()).get(SETTINGS, "workspace"), { id: "workspace", name: "home" });
  });
});

test("PHD_SQLITE_FILE: a bare name goes under the data folder, a full path is used as it is", async () => {
  const dir = tmp("named");
  await withEnv({ PHD_MODE: "local", PHD_DB_BACKEND: "sqlite", PHD_DATA_DIR: dir, PHD_SQLITE_FILE: "work.sqlite" }, async () => {
    await (await getStore()).createProject({ name: "a", slug: "a" });
    assert.ok(fs.existsSync(path.join(dir, "work.sqlite")));
    assert.ok(!fs.existsSync(path.join(dir, DEFAULT_SQLITE_FILE)));
  });
  const elsewhere = path.join(tmp("abs"), "deep", "store.sqlite");
  await withEnv({ PHD_MODE: "local", PHD_DB_BACKEND: "sqlite", PHD_DATA_DIR: dir, PHD_SQLITE_FILE: elsewhere }, async () => {
    await (await getDocStore()).set(SETTINGS, "x", { v: 1 });
    assert.ok(fs.existsSync(elsewhere), "the folder is made if it is missing");
    assert.equal(fs.statSync(path.dirname(elsewhere)).mode & 0o777, 0o700);
  });
});

// ── 3. Settings -> Cloud ─────────────────────────────────────────────────────

const byId = (s: Awaited<ReturnType<typeof cloudStatus>>) => Object.fromEntries(s.checks.map((c) => [c.id, c]));

test("the self-check on your own computer: SQLite and a folder are healthy, and no folder path leaves the server", async () => {
  const dir = tmp("status");
  await withEnv({ PHD_MODE: "local", PHD_DB_BACKEND: "sqlite", PHD_DATA_DIR: dir }, async () => {
    const status = await cloudStatus();
    const checks = byId(status);
    assert.equal(status.ok, true);
    assert.equal(checks.db.state, "ok", checks.db.detail);
    assert.match(checks.db.detail, /^SQLite answered in \d+ ms \(the file phd-store\.sqlite, on this machine's disk\)\.$/);
    assert.equal(checks["db-write"].state, "ok", checks["db-write"].detail);
    assert.equal(checks.indexes, undefined, "composite indexes are a Firestore matter");
    assert.deepEqual(status.indexes, { declared: [], missing: [] });
    assert.equal(checks.bucket.state, "ok");
    assert.deepEqual(status.database, { backend: "sqlite", project: null, databaseId: "", prefix: "", emulator: false, file: "phd-store.sqlite", schema: null });
    assert.ok(!JSON.stringify(status).includes(dir), "the data folder's place on the server is not in the answer");
    assert.ok(!JSON.stringify(status).includes("deploy.sh"));
  });
});

test("the self-check on a hosted machine with a durable disk passes; without one, a folder is still a failure", async () => {
  const dir = tmp("hosted");
  const secret = `self-hosted-${Date.now().toString(36)}-status`; // made here; not a real secret
  await withEnv({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1", PHD_DB_BACKEND: "sqlite", PHD_DATA_DIR: dir, PHD_SECRET: secret, PHD_PUBLIC_URL: "https://phd.example.test", PHD_SETUP_CODE: "setup-code-for-this-test" }, async () => {
    const status = await cloudStatus();
    const checks = byId(status);
    assert.equal(status.ok, true, JSON.stringify(status.checks.filter((c) => c.state === "fail")));
    assert.equal(status.mode, "hosted");
    assert.equal(checks.db.state, "ok");
    assert.equal(checks.bucket.state, "ok", checks.bucket.detail);
    assert.match(checks.bucket.detail, /PHD_DISK_DURABLE=1/);
    assert.equal(checks.owner.state, "warn", "nobody has claimed it yet");
    assert.match(checks.owner.fix ?? "", /PHD_SETUP_CODE/);
    const all = JSON.stringify(status);
    assert.ok(!all.includes("deploy.sh") && !all.includes("deploy script"), "a self-hosted owner is never sent to the Google Cloud script");
    assert.ok(!all.includes(secret) && !all.includes(dir));
  });
  // The old rule is intact where it matters: hosted, files in a folder, and nobody said the disk lasts.
  await withEnv({ PHD_MODE: "hosted", PHD_DB_BACKEND: "memory", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: dir, PHD_SECRET: secret }, async () => {
    const status = await cloudStatus();
    const checks = byId(status);
    assert.equal(status.ok, false);
    assert.equal(checks.bucket.state, "fail");
    assert.match(checks.bucket.fix ?? "", /PHD_DISK_DURABLE=1/, "the fix now names the way out for a real machine");
    assert.equal(checks.db.state, "fail", "and the in-memory database is still a failure when hosted");
    assert.match(checks.db.fix ?? "", /PHD_DB_BACKEND=sqlite/);
  });
});

test("an in-memory SQLite file is called what it is: nothing is saved", async () => {
  await withEnv({ PHD_MODE: "local", PHD_DB_BACKEND: "sqlite", PHD_SQLITE_FILE: ":memory:", PHD_DATA_DIR: tmp("mem") }, async () => {
    const status = await cloudStatus();
    assert.equal(byId(status).db.state, "warn");
    assert.match(byId(status).db.detail, /nothing is saved/);
    assert.equal(status.database.file, ":memory:");
  });
  // Hosted, it is the same failure the in-memory database is: the deploy's last step stops on it.
  await withEnv({ PHD_MODE: "hosted", PHD_DISK_DURABLE: "1", PHD_DB_BACKEND: "sqlite", PHD_SQLITE_FILE: ":memory:", PHD_DATA_DIR: tmp("mem-hosted"), PHD_SECRET: `in-memory-${Date.now().toString(36)}-check` }, async () => {
    const status = await cloudStatus();
    assert.equal(byId(status).db.state, "fail");
    assert.equal(status.ok, false);
  });
});
