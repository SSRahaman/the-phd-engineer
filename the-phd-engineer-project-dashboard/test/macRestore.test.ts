import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PG_SKIP, PG_URL, freshSchema } from "./pgHarness";

/*
  The two scripts of the Mac mini kit that make a nightly copy and put one back (#card2003, #card2007), with the data of a
  real dashboard and beside the app's own restore, on SQLite and on a real PostgreSQL. What `phdctl restore` does around them
  (root, launchd, the questions, Ctrl+C) is tried by deploy/macmini/test/run.sh, on SQLite only.
*/
delete process.env.PHD_TEST_DB_BACKEND; // this file chooses its own stores (see test/backend-override.mjs)
const root = path.join(import.meta.dirname, ".."), dir = mkdtempSync(path.join(os.tmpdir(), "phd-mac-restore-"));
after(() => rmSync(dir, { recursive: true, force: true }));
type Env = Record<string, string>;
const only = (env: Env) => ({ PATH: process.env.PATH!, HOME: dir, ...env }) as unknown as NodeJS.ProcessEnv;
const NOT_A_MAC = process.platform !== "darwin" && "the kit is for macOS";
/** Where PostgreSQL's own programs are, when this computer has them. */
const PROGRAMS = (process.env.PATH ?? "").split(":").find((p) => ["psql", "pg_dump", "pg_restore"].every((f) => existsSync(path.join(p, f))));

/** A dashboard with its data in a folder (and a schema), the kit's scripts for it, and a look at what it has. */
function mac(name: string, app: Env, kit: Env, projects: () => Promise<string[]>, note: (time?: string) => Promise<string | undefined>) {
  const home = path.join(dir, name), data = path.join(home, "data"), copies = path.join(home, "backups"), programs = path.join(home, "pgbin");
  for (const p of ["backups", "etc", "pgbin", "data"]) mkdirSync(path.join(home, p), { recursive: true });
  for (const p of ["bin", "lib"]) cpSync(path.join(root, "deploy/macmini", p), path.join(home, p), { recursive: true });
  const script = (what: "backup" | "restore", ...args: string[]) => {
    const r = spawnSync("/bin/bash", [path.join(home, `bin/phd-store-${what}.sh`), ...args], { encoding: "utf8", env: only({
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin", PHD_DATA_DIR: data, PHD_BACKUP_DIR: copies, PHD_OBJECTS_BACKEND: "fs", PHD_PG_BIN: programs, PHD_PG_SOCKET_DIR: home, ...kit }) });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const works = (...a: Parameters<typeof script>) => { const { code, out } = script(...a); assert.equal(code, 0, out); return out; };
  return {
    home, copies, programs, script, works, note,
    /** What `phdctl restore FROM` does between the app's stop and its start. */
    load(from: string, time: string) { works("restore", "prepare", from, time); works("restore", "switch", from, time); works("restore", "discard"); },
    run(...args: string[]) {
      const r = spawnSync(process.execPath, ["--no-warnings", "--import", "./test/resolve-ts.mjs", ...args], { cwd: root, encoding: "utf8", env: only({ PHD_DATA_DIR: data, PHD_OBJECTS_BACKEND: "fs", ...app }) });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    },
    async has() { return [await projects(), readdirSync(path.join(data, "objects/drive")).filter((f) => f.startsWith("only-in-")).sort()]; },
    aside: () => [...works("restore", "list").matchAll(/^ {2}(replaced-\S+) {3}\d+ \w{3} \d{4}, \d\d:\d\d {3}(.+)$/gm)].map((m) => [m[1], m[2]]),
  };
}
type Mac = ReturnType<typeof mac>;
const FIRST = [["First"], ["only-in-First.txt"]], BOTH = [["First", "Later"], ["only-in-First.txt", "only-in-Later.txt"]];
/** When the last restore was, as the app reads it before a visit to Files may start the clean-up. */
const ofNow = async (m: Mac) => { const at = Date.parse((await m.note()) ?? ""); return Math.abs(Date.now() - at) < 120_000; };
const LONG_AGO = "2026-01-01T00:00:00.000Z";
const SMALL = "test/backupDashboard.ts", DOWNLOADED = ["scripts/backup-restore.mjs", "test/fixtures/phd-backup-1.tar.gz", "--replace"];

/** A copy, a day more of work, the copy again, a downloaded backup, and each way back. */
async function wholeWay(m: Mac) {
  m.run(SMALL, "small", "First");
  await m.note(LONG_AGO);   // from an earlier restore, and no clean-up came after it: so each copy of the night after a restore looks
  const copy = /^backup ok: (.+)$/m.exec(m.works("backup"))![1];
  m.run(SMALL, "small", "Later");
  assert.deepEqual(await m.has(), BOTH);
  assert.equal(m.works("restore", "holds", copy), "database files\n");
  assert.deepEqual(m.aside(), []);

  m.load(copy, "20260101T000000Z");
  assert.deepEqual(await m.has(), FIRST, "the copy is there, and what was saved after it is not");
  assert.equal(await ofNow(m), true, "the time of this restore is in it before the dashboard starts (#card2088)");
  assert.deepEqual(m.aside(), [["replaced-20260101T000000Z", "database and files"]]);

  m.run(...DOWNLOADED);
  assert.notDeepEqual((await m.has())[0], ["First"], "the app's own restore has put a downloaded backup there");
  const byTheApp = m.aside()[0][0];
  assert.deepEqual(m.aside(), [[byTheApp, "database and files"], ["replaced-20260101T000000Z", "database and files"]], "what the app put aside is found too: both use the same names");
  m.load(byTheApp, "20260102T000000Z");
  assert.deepEqual(await m.has(), FIRST, "back to what was there before the downloaded backup");

  m.load("replaced-20260101T000000Z", "20260103T000000Z");
  assert.deepEqual(await m.has(), BOTH, "and back to what was there before the copy");
  assert.equal(await ofNow(m), true, "the way back is a restore too");
  assert.deepEqual(m.aside().map(([name]) => name), ["replaced-20260103T000000Z", "replaced-20260102T000000Z"], "what is back is no longer aside");
  for (const [name] of m.aside()) m.works("restore", "forget", name);
  assert.deepEqual(m.aside(), []);
  assert.deepEqual(await m.has(), BOTH, "deleting what is aside takes nothing from the dashboard");
  assert.deepEqual(m.script("restore", "forget", copy), { code: 1, out: "Only what a restore put aside is deleted here, by its name replaced-<time>. The list: sudo /opt/phd/bin/phdctl restore\n" }, "a copy is not deleted here");
  m.run(SMALL, "small", "Still works");
  return copy;
}

test("a nightly copy is loaded, and each restore can be taken back, on SQLite", { skip: NOT_A_MAC }, async () => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (file: string) => { prepare(sql: string): { all(...a: string[]): { name: string }[] }; close(): void } };
  const names = (sql: string, ...a: string[]) => {
    const db = new DatabaseSync(path.join(dir, "sqlite/data/phd-store.sqlite"));
    try { return db.prepare(sql).all(...a).map((r) => r.name); } finally { db.close(); }
  };
  const m = mac("sqlite", { PHD_DB_BACKEND: "sqlite" }, { PHD_DB_BACKEND: "sqlite" }, async () => names("SELECT json_extract(data, '$.name') AS name FROM r_projects ORDER BY 1"), async (time) => (time
    ? names(`INSERT INTO docs (coll, id, data) VALUES ('settings', 'housekeeping-scheduled', json_object('at', ?)) RETURNING id AS name`, time)
    : names("SELECT json_extract(data, '$.at') AS name FROM docs WHERE coll = 'settings' AND id = 'housekeeping-scheduled'"))[0]);
  const copy = await wholeWay(m);
  // The copy of a dashboard on PostgreSQL is another one. Nobody may think that it was loaded.
  writeFileSync(path.join(copy, "phd.dump"), "");
  assert.match(m.script("restore", "prepare", copy, "20260104T000000Z").out, /^This copy holds a PostgreSQL database, and this dashboard keeps its data in SQLite\./);
});

test("the same on PostgreSQL, and a restore that breaks off changes nothing", { skip: NOT_A_MAC || (!PG_URL && PG_SKIP) || (!PROGRAMS && "psql, pg_dump and pg_restore are not in PATH") }, async () => {
  const { default: pg } = await import("pg"), server = new pg.Client({ connectionString: PG_URL }), schema = freshSchema("mac").slice(0, 13);
  await server.connect();
  const names = async (sql: string, ...a: string[]) => (await server.query<{ name: string }>(sql, a)).rows.map((r) => r.name);
  const schemas = () => names("SELECT nspname AS name FROM pg_namespace WHERE starts_with(nspname, $1) ORDER BY 1", schema);
  // The kit asks for the database phd behind the Mac's own socket. Here its programs are sent to the one for tests.
  const url = new URL(PG_URL), test: Env = { PGHOST: url.searchParams.get("host") || url.hostname, PGPORT: url.port || url.searchParams.get("port") || "5432",
    PGUSER: decodeURIComponent(url.username) || url.searchParams.get("user") || os.userInfo().username, PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1) };
  const m = mac("postgres", { PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: PG_URL, PHD_PG_SCHEMA: schema }, { PHD_DB_BACKEND: "postgres", PHD_PG_SCHEMA: schema, ...test }, () => names(`SELECT data->>'name' AS name FROM "${schema}".r_projects ORDER BY 1`), async (time) => (await (time
    ? names(`INSERT INTO "${schema}".docs (coll, id, data) VALUES ('settings', 'housekeeping-scheduled', jsonb_build_object('at', $1::text)) RETURNING id AS name`, time)
    : names(`SELECT data->>'at' AS name FROM "${schema}".docs WHERE coll = 'settings' AND id = 'housekeeping-scheduled'`)))[0]);
  const program = (name: string, last = `exec ${JSON.stringify(path.join(PROGRAMS!, name))} "\${args[@]}"`) => writeFileSync(path.join(m.programs, name),
    `#!/bin/bash\nargs=()\nwhile [ $# -gt 0 ]; do case "$1" in -h|-d) shift ;; *) args+=("$1") ;; esac; shift; done\n${last}\n`, { mode: 0o755 });
  for (const name of ["psql", "pg_dump", "pg_restore"]) program(name);
  try {
    const copy = await wholeWay(m), had = await m.has();
    assert.deepEqual(await schemas(), [schema]);
    // As when the disk goes away: half of the copy is already in the database, then the program ends with an error.
    const real = JSON.stringify(path.join(PROGRAMS!, "pg_restore"));
    program("pg_restore", `[ "\${args[0]}" != -l ] || exec ${real} "\${args[@]}"\n${real} "\${args[@]}" | head -n 400; exit 1`);
    m.works("restore", "prepare", copy, "20260105T000000Z");
    assert.equal(m.script("restore", "switch", copy, "20260105T000000Z").code, 1, "it says that nothing was loaded");
    m.works("restore", "discard");
    assert.deepEqual([await schemas(), await m.has(), m.aside()], [[schema], had, []], "all is as it was: the database, the files, and no leftover");
    // The app uses a database elsewhere now, so this Mac's own is not touched any more, and such a restore is about the files.
    program("pg_restore");
    writeFileSync(path.join(m.home, "etc/database.env"), "PHD_DATABASE_ELSEWHERE=1\n");
    assert.equal(m.works("restore", "holds", copy), "files\n");
    m.load(copy, "20260106T000000Z");
    assert.deepEqual([await m.has(), await schemas()], [[had[0], FIRST[1]], [schema]]);
  } finally {
    for (const s of await schemas()) await server.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`);
    await server.end();
  }
});
