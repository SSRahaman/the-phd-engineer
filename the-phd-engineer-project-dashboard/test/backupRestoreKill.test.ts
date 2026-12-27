import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { startFakeS3 } from "./fakeS3";
import { PG_SKIP, PG_URL } from "./pgHarness";

/*
  A restore that ends in the middle, as by a power cut (#card1353). It is stopped with SIGKILL just before each
  kind of change that it makes. Then two things must hold:
    - the dashboard has all of its old data, or all of the new data, and never something of both;
    - the same command, run again, comes to the same end as one that was never stopped, and the old data is kept.
*/
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (file: string) => { prepare(sql: string): { get(): Record<string, unknown> | undefined }; close(): void } };
const root = path.join(import.meta.dirname, ".."), dir = await mkdtemp(path.join(os.tmpdir(), "phd-stopped-"));
type Env = Record<string, string>;
const base: Env = { PATH: process.env.PATH!, HOME: dir, PHD_DB_BACKEND: "sqlite", PHD_OBJECTS_BACKEND: "fs", PHD_AUTH: "required", PHD_PUBLIC_URL: "https://mac.example.com", PHD_SETUP_CODE: "ABCD-EFGH-JKLM", PHD_SECRET: "a secret made up for this test" };

function start(env: Env, args: string[], more: string[] = []): { child: ChildProcess; done: Promise<{ code: number | null; out: string }> } {
  const child: ChildProcess = spawn(process.execPath, ["--no-warnings", "--import", "./test/resolve-ts.mjs", ...more, ...args], { cwd: root, env: { ...base, ...env } as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  for (const from of [child.stdout!, child.stderr!]) from.setEncoding("utf8").on("data", (t: string) => { out += t; });
  return { child, done: new Promise((resolve) => child.on("close", (code) => resolve({ code, out }))) };
}
async function run(env: Env, args: string[], more?: string[]) {
  const { code, out } = await start(env, args, more).done;
  assert.equal(code, 0, out);
  return out;
}
const DASHBOARD = "test/backupDashboard.ts", backup = path.join(dir, "phd-backup-2026-12-27.tar.gz"), RESTORE = ["scripts/backup-restore.mjs", backup, "--replace"];

/** The name of the one project in a database: it says whose data this is. */
function whose(file: string): string {
  const db = new DatabaseSync(file);
  try { return JSON.parse(String(db.prepare("SELECT data FROM r_projects").get()!.data)).name; } finally { db.close(); }
}
/** Is this among what the restores have put aside? One that was stopped can leave an empty folder. */
const kept = (folder: string, name: string) => readdirSync(folder).filter((f) => f.startsWith("replaced-")).map((f) => path.join(folder, f, name)).filter((f) => existsSync(f));

/** At most this many at the same time. After a failure it begins no other, and waits for those that have begun: the caller tidies up. */
async function eachOf<T>(list: T[], atOnce: number, does: (item: T) => Promise<void>) {
  const left = [...list], failed: unknown[] = [];
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await does(item).catch((e) => { failed.push(e); left.length = 0; });
  }));
  if (failed.length) throw failed[0];
}

before(async () => {
  await run({ PHD_DATA_DIR: path.join(dir, "new") }, [DASHBOARD, "small", "New"]);
  await run({ PHD_DATA_DIR: path.join(dir, "new") }, [DASHBOARD, "backup", dir]);
  await run({ PHD_DATA_DIR: path.join(dir, "garden") }, [DASHBOARD, "small", "Garden"]);
});
after(() => rm(dir, { recursive: true, force: true }));

/** A dashboard with the project "Garden", to load the backup with the project "New" into. */
interface Place {
  env: Env;
  whose(): Promise<string>;
  /** Whose data the restores have put aside in the database. */
  aside(): Promise<string[]>;
  /** What an unfinished restore has left in the database. */
  begun(): Promise<string[]>;
}

/** Stops a restore into such a dashboard before one step after the other. `swap` is where the new database takes the place of the old. */
async function stopEverywhere(name: string, swap: (steps: string[]) => number, place: (folder: string) => Promise<Place>) {
  const all = path.join(dir, `${name}-all`), says = path.join(dir, `${name}-steps.json`), stopAt = ["--import", "./test/stopAt.mjs"];
  const { env: whole } = await place(all);
  await run({ ...whole, PHD_DATA_DIR: all, STOP_AT: "0", STOP_SAYS: says }, RESTORE, stopAt);
  const steps = JSON.parse(readFileSync(says, "utf8")) as string[];
  // Many steps repeat: a table after a table, a row after a row, a folder after a folder. Taken are each new kind, one
  // in thirty of the others, and all of them where the new database and a folder with old files change places with the old.
  const mid = swap(steps), near = (i: number) => Math.abs(i - mid) < 3 || Math.abs(i - steps.indexOf("mkdir", mid)) < 3;
  const chosen = steps.flatMap((what, i) => ((/^(CREATE|PRAGMA|SELECT)/.test(what) ? i % 80 === 0 : !steps.slice(Math.max(0, i - 3), i).includes(what) || i % 30 === 0 || near(i)) ? [i + 1] : []));
  assert.ok(mid > 0 && chosen.length > 25 && ["rename", "rmdir", "createWriteStream"].every((w) => steps.includes(w)), `${steps}`);
  const ended = { old: 0, new: 0 };
  await eachOf(chosen, 10, async (at) => {
    const folder = path.join(dir, `${name}-${at}`), files = path.join(folder, "objects"), where = `before step ${at}, ${steps[at - 1]}`;
    const db = await place(folder), env = { ...db.env, PHD_DATA_DIR: folder };
    const { code, out } = await start({ ...env, STOP_AT: String(at) }, RESTORE, stopAt).done;
    assert.equal(code, null, `${where}: it was not stopped\n${out}`);
    const now = await db.whose();
    if (now === "Garden") {
      ended.old++;
      assert.deepEqual([readFileSync(path.join(files, "drive/one.txt"), "utf8"), existsSync(path.join(files, "drive/only-in-Garden.txt"))], ["a file of Garden", true], where);
    } else ended.new++;
    const again = await run(env, RESTORE);
    assert.match(again, /(The backup is loaded|so the backup of .* is loaded)[^]*What to do now:\n[^]*sign in as before@example\.com\. Your password is the setup code/, where);
    assert.deepEqual([await db.whose(), readFileSync(path.join(files, "drive/one.txt"), "utf8"), readdirSync(path.join(files, "drive")).sort()], ["New", "a file of New", ["one.txt", "only-in-New.txt"]], where);
    assert.deepEqual([...readdirSync(files).filter((f) => f.includes("restoring")), ...(await db.begun())], [], where);
    assert.ok((await db.aside()).includes("Garden") && kept(files, "drive/only-in-Garden.txt").length, `${where}: the old data is kept`);
    await rm(folder, { recursive: true, force: true });
  });
  assert.ok(ended.old > 5 && ended.new > 5, `it was stopped on both sides of the change: ${JSON.stringify(ended)}`);
}

test("stopped before any change of the disk, the dashboard has its old data or the new, and the next run ends well", () =>
  stopEverywhere("sqlite", (steps) => steps.indexOf("link"), async (folder) => {
    await cp(path.join(dir, "garden"), folder, { recursive: true });
    return {
      env: {}, whose: async () => whose(path.join(folder, "phd-store.sqlite")),
      aside: async () => kept(folder, "phd-store.sqlite").map(whose), begun: async () => readdirSync(folder).filter((f) => f.includes("restoring")),
    };
  }));

test("stopped before any statement for PostgreSQL, the same holds", { skip: !PG_URL && PG_SKIP }, async () => {
  const { default: pg } = await import("pg"), server = new pg.Client({ connectionString: PG_URL }), mine = `k${randomBytes(3).toString("hex")}`;
  await server.connect();
  const schemas = async (like: string) => (await server.query<{ nspname: string }>("SELECT nspname FROM pg_namespace WHERE starts_with(nspname, $1) ORDER BY 1", [like])).rows.map((r) => r.nspname);
  const project = async (schema: string) => (await server.query<{ name: string }>(`SELECT data->>'name' AS name FROM "${schema}".r_projects`)).rows[0]?.name;
  let n = 0;
  try {
    await stopEverywhere("pg", (steps) => steps.findIndex((s) => s.startsWith("ALTER SCHEMA")), async (folder) => {
      const schema = `${mine}_${++n}_`, env = { PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: PG_URL, PHD_PG_SCHEMA: schema };
      await run({ ...env, PHD_DATA_DIR: folder }, [DASHBOARD, "small", "Garden"]);
      return {
        env, whose: () => project(schema), begun: () => schemas(`${schema}_restoring`),
        aside: async () => { const names: string[] = []; for (const s of await schemas(`${schema}_replaced_`)) names.push(await project(s)); return names; },
      };
    });
  } finally {
    for (const s of await schemas(mine)) await server.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`);
    await server.end();
  }
});

/** Two commands that begin together, as from two Terminal windows. Resolves how each ended and the last thing it said. */
async function together(env: Env): Promise<[number, string][]> {
  const two = `const { main } = await import("./scripts/backup-restore.mjs");
    const run = async () => { const said = []; return [await main([process.argv[1], "--replace"], { say: (t) => said.push(t) }), said.at(-1)]; };
    console.log(JSON.stringify(await Promise.all([run(), run()])));`;
  const { code, out } = await start(env, ["--input-type=module", "-e", two, backup]).done;
  assert.equal(code, 0, out);
  return (JSON.parse(out) as [number, string][]).sort(([a], [b]) => a - b);
}
const ANOTHER = "Another restore into this dashboard is running. Wait until it has ended. This one has changed nothing.";
test("of two restores that run at the same time one goes on, and the other says so and touches nothing", async () => {
  const folder = path.join(dir, "together"), files = path.join(folder, "objects");
  await cp(path.join(dir, "garden"), folder, { recursive: true });
  const [first, second] = await together({ PHD_DATA_DIR: folder });
  assert.deepEqual([first[0], second], [0, [1, ANOTHER]], first[1]);
  assert.deepEqual([whose(path.join(folder, "phd-store.sqlite")), readdirSync(path.join(files, "drive")).sort()], ["New", ["one.txt", "only-in-New.txt"]]);
  assert.deepEqual([kept(folder, "phd-store.sqlite").map(whose), kept(files, "drive/only-in-Garden.txt").length], [["Garden"], 1]);
  assert.deepEqual([...readdirSync(folder), ...readdirSync(files)].filter((f) => f.includes("restor")), [], "nothing is left lying around");
});
test("the same on PostgreSQL", { skip: !PG_URL && PG_SKIP }, async () => {
  const { default: pg } = await import("pg"), server = new pg.Client({ connectionString: PG_URL }), schema = `k${randomBytes(3).toString("hex")}`, folder = path.join(dir, "together-pg");
  const env = { PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: PG_URL, PHD_PG_SCHEMA: schema, PHD_DATA_DIR: folder };
  const schemas = async () => (await server.query<{ nspname: string }>("SELECT nspname FROM pg_namespace WHERE starts_with(nspname, $1) ORDER BY 1", [schema])).rows.map((r) => r.nspname);
  await server.connect();
  try {
    await run(env, [DASHBOARD, "small", "Garden"]);
    const [first, second] = await together(env);
    assert.deepEqual([first[0], second], [0, [1, ANOTHER]], first[1]);
    assert.deepEqual((await schemas()).map((s) => s.replace(/\d{8}t\d{6}z$/, "TIME")), [schema, `${schema}_replaced_TIME`]);
    assert.equal((await server.query<{ name: string }>(`SELECT data->>'name' AS name FROM "${schema}".r_projects`)).rows[0].name, "New");
  } finally {
    for (const s of await schemas()) await server.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`);
    await server.end();
  }
});

test("two restores in one moment do not put the old data under one name", async () => {
  const folder = path.join(dir, "twice"), files = path.join(folder, "objects");
  await cp(path.join(dir, "garden"), folder, { recursive: true });
  // Both begin at the start of a second, so that they end in the same one if nothing keeps them apart.
  const twice = `const { main } = await import("./scripts/backup-restore.mjs"), run = () => main([process.argv[1], "--replace"], { say: (t) => /^The data/.test(t) && console.log(t) });
    await new Promise((r) => setTimeout(r, 1010 - (Date.now() % 1000)));
    console.log(await run(), await run());`;
  const { code, out } = await start({ PHD_DATA_DIR: folder }, ["--input-type=module", "-e", twice, backup]).done;
  assert.deepEqual([code, out], [0, "0 0\n"]);
  assert.deepEqual(kept(folder, "phd-store.sqlite").map(whose), ["Garden", "New"]);
  assert.deepEqual([kept(files, "drive/only-in-Garden.txt").length, kept(files, "drive/only-in-New.txt").length], [1, 1]);
});

test("stopped before any request that changes a bucket, the same holds", async () => {
  const key = { accessKeyId: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, secretAccessKey: randomBytes(30).toString("base64") };
  /** One dashboard with a bucket of its own. `stopAt` counts the requests of the restore that change something. */
  async function dashboard(name: string, stopAt: number) {
    const s3 = await startFakeS3({ buckets: ["phd-files"], ...key }), folder = path.join(dir, name), bucket = s3.objects("phd-files");
    const env = { PHD_DATA_DIR: folder, PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "phd-files", PHD_S3_ENDPOINT: s3.endpoint, PHD_S3_REGION: s3.region, PHD_S3_ADDRESSING: "path", AWS_ACCESS_KEY_ID: key.accessKeyId, AWS_SECRET_ACCESS_KEY: key.secretAccessKey };
    try {
      await run(env, [DASHBOARD, "small", "Garden"]);
      const text = (k: string) => bucket.get(k)?.body.toString("utf8");
      let asked = 0;
      const { child, done } = start(env, RESTORE);
      s3.before = async ({ method }) => { if (!/GET|HEAD/.test(method) && ++asked === stopAt) { child.kill("SIGKILL"); return { drop: true }; } };
      const { code, out } = await done;
      s3.before = null;
      if (!stopAt) { assert.equal(code, 0, out); return asked; }
      const file = path.join(folder, "phd-store.sqlite"), where = `before request ${stopAt}`;
      assert.equal(code, null, `${where}: it was not stopped\n${out}`);
      const now = whose(file);
      if (now === "Garden") assert.deepEqual([text("drive/one.txt"), text("drive/only-in-Garden.txt")], ["a file of Garden", "Garden"], where);
      await run(env, RESTORE);
      const names = [...bucket.keys()].sort(), mine = names.filter((n) => n.startsWith("drive/"));
      assert.deepEqual([whose(file), text("drive/one.txt"), mine], ["New", "a file of New", ["drive/one.txt", "drive/only-in-New.txt"]], where);
      assert.deepEqual(names.filter((n) => n.startsWith("restoring-")), [], where);
      assert.ok(names.some((n) => /^replaced-\w+\/drive\/only-in-Garden\.txt$/.test(n)), `${where}: the old files are kept`);
      return now === "Garden" ? 0 : 1;
    } finally { await s3.close(); await rm(folder, { recursive: true, force: true }); }
  }
  const total = await dashboard("s3-all", 0), after_ = { old: 0, new: 0 };
  assert.ok(total > 10, String(total));
  await eachOf(Array.from({ length: total }, (_, i) => i + 1), 6, async (at) => { after_[(await dashboard(`s3-${at}`, at)) ? "new" : "old"]++; });
  assert.ok(after_.old > 3 && after_.new > 3, JSON.stringify(after_));
});
