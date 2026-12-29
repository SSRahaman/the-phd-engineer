import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PG_SKIP, PG_URL, freshSchema } from "./pgHarness";

/*
  The whole way of a backup onto another computer (#card1353): a dashboard with something of everything makes
  its two files, `npm run backup:restore` loads them, and the new dashboard is asked through the app's own
  routes. Every dashboard and every run of the command is a process of its own, with a secret of its own.
*/
delete process.env.PHD_TEST_DB_BACKEND; // this file chooses its own stores (see test/backend-override.mjs)
const root = path.join(import.meta.dirname, ".."), dir = await mkdtemp(path.join(os.tmpdir(), "phd-restore-"));
const PASSPHRASE = "müde Lampe klettert 47 Stufen", PASSWORD = "correct horse battery", CODE = "ABCD-EFGH-JKLM-NPQR", SITE = "https://mac.example.com";
const RESTORE = "scripts/backup-restore.mjs", DASHBOARD = "test/backupDashboard.ts", LONG_AGO = "2026-01-01T00:00:00.000Z";

type Env = Record<string, string>;
interface Ran { code: number | null; out: string }
const only = (env: Env) => ({ PATH: process.env.PATH!, HOME: dir, ...env }) as unknown as NodeJS.ProcessEnv;
/** A program with this environment and nothing of ours. */
function start(env: Env, script: string, args: string[], input?: string): Promise<Ran> {
  const child: ChildProcess = spawn(process.execPath, ["--no-warnings", "--import", "./test/resolve-ts.mjs", script, ...args], { cwd: root, env: only(env) });
  let out = "";
  for (const from of [child.stdout!, child.stderr!]) from.setEncoding("utf8").on("data", (t: string) => { out += t; });
  child.stdin!.on("error", () => {}).end(input ?? "");
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, out })));
}
/** Where a dashboard on SQLite and a folder keeps its things. */
const at = (name: string, more: Env = {}): Env => ({
  PHD_DB_BACKEND: "sqlite", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: path.join(dir, name), PHD_AUTH: "required", PHD_PUBLIC_URL: SITE,
  PHD_SECRET: `the secret of ${name}, made up for this test`, PHD_SETUP_CODE: CODE, ...more,
});
async function dashboard<T>(env: Env, what: string, arg: string, input?: string): Promise<T> {
  const { code, out } = await start(env, DASHBOARD, [what, arg], input);
  assert.equal(code, 0, out);
  return JSON.parse(out.trimEnd().split("\n").at(-1)!) as T;
}
interface Read { signedIn: number; claimed: boolean; answers: Record<string, [number, unknown]>; git: Record<string, string | null> }
const read = (env: Env, email = "owner@example.com", password = PASSWORD) => dashboard<Read>(env, "read", email, password);

/** Every file below a folder with its checksum. */
function everyFile(folder: string): Record<string, string> {
  if (!existsSync(folder)) return {};
  return Object.fromEntries((readdirSync(folder, { recursive: true }) as string[]).filter((f) => statSync(path.join(folder, f)).isFile()).sort()
    .map((f) => [f, createHash("sha256").update(readFileSync(path.join(folder, f))).digest("hex")]));
}
/** All that a dashboard has. The database is compared by its rows: SQLite rearranges its own files when somebody has looked into them. */
async function everything(env: Env) {
  const files = Object.entries(everyFile(env.PHD_DATA_DIR)).filter(([name]) => !name.startsWith("phd-store.sqlite"));
  return { rows: await content(env), files: Object.fromEntries(files) };
}
/** The lines of a data file with their fields in one order: PostgreSQL gives them back in an order of its own. */
const inOrder = (v: unknown): unknown => Array.isArray(v) ? v.map(inOrder)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, inOrder(x)])) : v;
const sameOrder = (lines: Buffer) => Buffer.from(lines.toString("utf8").replace(/^.+$/gm, (l) => JSON.stringify(inOrder(JSON.parse(l)))));

/** What a backup of this dashboard holds: every row, document and file, without the time it was made. */
async function content(env: Env): Promise<Map<string, string>> {
  const { checkBackup } = await import("../src/lib/backup/check");
  const folder = await mkdtemp(path.join(dir, "again-")), found = new Map<string, string>();
  const { backup } = await dashboard<{ backup: string }>(env, "backup", folder);
  await checkBackup((async function* () { yield readFileSync(backup); })(), async (name, _size, body) => {
    const parts: Uint8Array[] = [];
    for await (const chunk of body) parts.push(chunk);
    const whole = Buffer.concat(parts);
    found.set(name, (name.startsWith("data/") ? sameOrder(whole) : whole).toString("base64"));
  });
  return found;
}
/** The same, with the one document that the restore itself writes taken out. */
function withoutNote(found: Map<string, string>): Map<string, string> {
  return new Map([...found].flatMap(([name, body]) => {
    if (!name.startsWith("data/docs/settings/")) return [[name, body] as const];
    const left = Buffer.from(body, "base64").toString("utf8").split("\n").filter((l) => !l || (JSON.parse(l) as { id: string }).id !== "restored").join("\n");
    return left ? [[name, Buffer.from(left).toString("base64")] as const] : [];
  }));
}

interface Filled { backup: string; credentials: string; secrets: Record<string, string>; gitTokens: Record<string, string>; projectId: string }
let old: Filled, before_: Read, whole: Map<string, string>;
const source = at("old", { PHD_PUBLIC_URL: "https://cloud.example.com" });
before(async () => {
  await mkdir(path.join(dir, "download"));
  old = await dashboard<Filled>(source, "fill", path.join(dir, "download"), PASSPHRASE);
  whole = await content(source);
  before_ = await read(source);
  assert.equal(before_.signedIn, 200);
  assert.ok(Object.keys(before_.answers).length > 10);
});
after(() => rm(dir, { recursive: true, force: true }));

/** What must be the same on the new dashboard, whatever its database and its file store are. */
async function assertSameWorkspace(env: Env) {
  assert.deepEqual(withoutNote(await content(env)), whole, "every row, every document and every file");
  const now = await read(env);
  assert.deepEqual([now.signedIn, now.claimed], [200, true], "the owner signs in with the old password, and nobody can claim it again");
  assert.deepEqual(now.answers, before_.answers, "what the pages are given");
  assert.match(JSON.stringify(now.answers), /"appAccounts":\{"sales_app":\{"repoUrl":"https:\/\/github\.com\/demo-work\/sales_app"/, "the account of an app came along");
  assert.match(JSON.stringify(now.answers), /"deletedBy":"you"[^}]*"person":"Max Member"/, "and who deleted something (#card1676)");
  assert.deepEqual(now.git, before_.git, "the tokens of the git sign-ins open with the new secret");
}
const both = (extra: string[] = []) => [old.backup, "--credentials", old.credentials, "--passphrase-on-stdin", ...extra];
function saysNothingSecret(out: string) {
  for (const [what, value] of Object.entries({ ...old.secrets, passphrase: PASSPHRASE, password: PASSWORD, "setup code": CODE })) assert.ok(!out.includes(value), `${what} was printed`);
}

test("a backup and its credentials file make an empty dashboard the same as the old one", async () => {
  const env = at("empty"), { code, out } = await start(env, RESTORE, both(), PASSPHRASE);
  assert.equal(code, 0, out);
  assert.match(out, /This backup is complete\.[^]*Made .*from https:\/\/cloud\.example\.com[^]*2 git sign-ins and 1 password[^]*This dashboard is empty\.[^]*The backup is loaded\./);
  assert.match(out, /table cards +(\d+) +\1\n/, "the counts are printed side by side");
  assert.match(out, /Everything that is in the backup is here\.\n[^]*sign in the way you did before[^]*Open Access\. Everybody who had access on the day of the backup has it again[^]*Open the Bin today[^]*phd login --url https:\/\/mac\.example\.com[^]*Settings, Cloud/);
  saysNothingSecret(out);
  await assertSameWorkspace(env);
  assert.deepEqual(readdirSync(env.PHD_DATA_DIR).filter((f) => /restoring|replaced/.test(f)), [], "nothing is left lying around");
});

test("a dashboard with data is replaced after a clear yes only, and what it had is kept", async () => {
  const env = at("full"), folder = env.PHD_DATA_DIR;
  await dashboard(env, "small", "Garden");
  const untouched = await everything(env);
  const { code, out } = await start(env, RESTORE, both(), PASSPHRASE);
  assert.equal(code, 2, out);
  assert.match(out, /This dashboard has: 1 project, 0 cards, 0 documentation pages, 0 Claude sessions, 1 person, 2 files \(\d+ B\)\.\nThe backup takes the place of all of it\. Nothing is merged\.[^]*Nothing was changed\. Add --replace/);
  assert.deepEqual(await everything(env), untouched, "without a yes nothing changes");

  const yes = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
  assert.equal(yes.code, 0, yes.out);
  await assertSameWorkspace(env);
  const kept = [...yes.out.matchAll(/^ {2}(\/.*replaced-.*)$/gm)].map((m) => m[1]);
  assert.equal(kept.length, 2, yes.out);
  // The old database and the old files, put back as the text says, are the old dashboard.
  const again = at("again", { PHD_SECRET: env.PHD_SECRET, PHD_SQLITE_FILE: kept[0], PHD_OBJECTS_DIR: kept[1] });
  assert.deepEqual([...(await content(again)).keys()].filter((k) => k.startsWith("objects/")), ["objects/drive/one.txt", "objects/drive/only-in-Garden.txt"]);
  assert.equal(readFileSync(path.join(kept[1], "drive/one.txt"), "utf8"), "a file of Garden");
  assert.equal(existsSync(path.join(folder, "objects/drive/only-in-Garden.txt")), false, "a file that the backup does not have is not among the new ones");
});

test("without the credentials file an owner signs in with the setup code, and the text says what is missing", async () => {
  const env = at("without"), { code, out } = await start(env, RESTORE, [old.backup]);
  assert.equal(code, 0, out);
  assert.match(out, /sign in as owner@example\.com\. Your password is the setup code now[^]*Add these git sign-ins again under Settings, Git credentials: (GitHub work, GitLab old|GitLab old, GitHub work)\./);
  assert.match(out, /cannot sign in yet: member@example\.com/);
  saysNothingSecret(out);
  assert.deepEqual([(await read(env)).signedIn, (await read(env, "owner@example.com", CODE)).signedIn], [401, 200]);
  const none = await start({ ...at("nocode"), PHD_SETUP_CODE: "" }, RESTORE, [old.backup]);
  assert.equal(none.code, 1);
  assert.match(none.out, /No owner in this backup can sign in here yet[^]*It is not set/);
  assert.deepEqual(everyFile(path.join(dir, "nocode")), {}, "it is said before anything is written");
});

test("a backup of a dashboard without sign-in has no owner, and the text says how to become one", async () => {
  const laptop = at("laptop", { PHD_AUTH: "" }), folder = path.join(dir, "from-laptop");
  await mkdir(folder);
  await dashboard(laptop, "small", "Laptop");
  const { backup } = await dashboard<{ backup: string }>(laptop, "backup", folder), env = at("claims");
  const first = async (to: Env) => {
    const { code, out } = await start(to, RESTORE, [backup]);
    assert.equal(code, 0, out);
    assert.ok(!out.includes("Open Access") && !out.includes("Open the Bin"), "there is nobody else to look at, and nothing in the Bin");
    return /What to do now:\n(?: {2}1\. Start the dashboard\.\n {2}2| {2}1)\. (.*)\n/.exec(out)?.[1];
  };
  assert.equal(await first(env), "Open https://mac.example.com/setup and type the setup code (PHD_SETUP_CODE). The backup has no owner, so you become the owner now.");
  assert.equal((await read(env)).claimed, false, "/setup is open");
  // setup.sh reads the name of the command in this line, and shows the code at its end.
  assert.match((await first(at("claims-mac", { PHD_PLATFORM: "macmini" })))!, /\/setup and type the setup code \(sudo \/opt\/phd\/bin\/phdctl setup-code shows it\)/);
  assert.equal(await first(at("laptop-too", { PHD_AUTH: "" })), "Open https://mac.example.com.", "where nobody signs in, nobody has to");
});

test("a wrong passphrase, a wrong file and a wrong place stop the command before it writes", async () => {
  const env = at("wrong"), other = path.join(dir, "download", "notes.txt");
  writeFileSync(other, "a letter");
  const cloud = { ...env, PHD_DB_BACKEND: "firestore", PHD_GCP_PROJECT: "a-project" };
  for (const [e, args, input, exit, says] of [
    [env, both(), "another passphrase", 1, /^It cannot be opened: the passphrase is not right, or the file was changed\.\nNothing was changed\.\n$/],
    [env, [old.backup, "--credentials", other], "", 2, /notes\.txt is not a credentials file/],
    [env, [old.credentials], "", 1, /This is not a backup of PhD Engineer/],
    [env, [path.join(dir, "nothing.tar.gz")], "", 2, /There is no file/],
    [env, [], "", 2, /^Usage: npm run backup:restore/],
    [env, [old.backup, "--merge"], "", 2, /^Usage: npm run backup:restore/],
    [cloud, [old.backup], "", 1, /A backup is not loaded into Google Cloud\. Say where the new dashboard keeps its data/],
    [{ ...env, PHD_DB_BACKEND: "memory" }, [old.backup], "", 1, /keeps nothing after this command ends/],
  ] as const) {
    const { code, out } = await start(e, RESTORE, [...args], input);
    assert.deepEqual([code, says.test(out)], [exit, true], out);
    saysNothingSecret(out);
  }
  assert.deepEqual(everyFile(env.PHD_DATA_DIR), {});
});

test("in a terminal the person types the passphrase, which is not shown, and the word", { skip: process.platform !== "darwin" && "a check for a Mac's own expect" }, async () => {
  const env = at("typed");
  await dashboard(env, "small", "Garden");
  const untouched = await everything(env);
  const command = `spawn -noecho ${process.execPath} --no-warnings --import ./test/resolve-ts.mjs ${RESTORE} ${old.backup} --credentials ${old.credentials}`;
  const talk = (word: string) => spawnSync("/usr/bin/expect", ["-c", `set timeout 60; ${command}; expect "Passphrase"; send "$env(TYPED)\\r"; expect "Type the word"; send "${word}\\r"; expect eof; exit [lindex [wait] 3]`],
    { cwd: root, encoding: "utf8", env: only({ LC_ALL: "en_US.UTF-8", TERM: "dumb", TYPED: PASSPHRASE, ...env }) });
  const no = talk("yes");
  assert.equal(no.status, 2, no.stdout);
  assert.match(no.stdout, /Stopped\. Nothing was changed\./);
  assert.deepEqual(await everything(env), untouched);
  const yes = talk("Replace");
  assert.equal(yes.status, 0, yes.stdout);
  assert.match(yes.stdout, /The backup is loaded\./);
  for (const { stdout } of [no, yes]) saysNothingSecret(stdout);
  // As the Mac's setup calls it: the passphrase comes through a pipe, what is said goes to a log, the word is typed.
  const log = path.join(dir, "log.txt"), piped = (then: string) => spawnSync("/usr/bin/expect", ["-c", `set timeout 60; spawn -noecho /bin/sh -c {printf '%s\\n' "$TYPED" | ${process.execPath} --no-warnings --import ./test/resolve-ts.mjs ${RESTORE} ${old.backup} --credentials ${old.credentials} --passphrase-on-stdin --ask-on-terminal 2>&1 | cat > ${log}}; expect "Type the word"; ${then}; expect eof; exit [lindex [wait] 3]`],
    { cwd: root, encoding: "utf8", timeout: 40_000, env: only({ LC_ALL: "en_US.UTF-8", TERM: "dumb", TYPED: PASSPHRASE, ...env }) });
  // Ctrl+C at that question. The Mac's setup has stopped the dashboard meanwhile, so nothing may go on waiting. It also
  // ends the program that writes the log, so the last words of the restore go nowhere.
  const had = readdirSync(env.PHD_DATA_DIR);
  assert.equal(piped('after 300; send "\\x03"').signal, null, "it still waits for the word");
  assert.match(readFileSync(log, "utf8"), /This dashboard has: /);
  assert.deepEqual(readdirSync(env.PHD_DATA_DIR), had, "nothing is left lying around");
  const { stdout } = piped('send "replace\\r"');
  assert.match(readFileSync(log, "utf8"), /This dashboard has: [^]*The backup is loaded\./, stdout);
});

test("a dashboard that still runs is noticed, and nothing is changed", async () => {
  const env = at("running");
  await dashboard(env, "small", "Garden");
  const { openSqlite } = await import("../src/lib/store/sqlite/db");
  const db = await openSqlite(path.join(env.PHD_DATA_DIR, "phd-store.sqlite"));
  try {
    const { code, out } = await start(env, RESTORE, [old.backup, "--replace"]);
    assert.equal(code, 1, out);
    assert.match(out, /The dashboard is using this database now\. Stop the dashboard, then run the command again\. Nothing was changed\.\n$/);
  } finally { db.close(); }
  assert.deepEqual((await read(env, "before@example.com", "nothing")).claimed, true);
});

test("files that cannot be put in their place yet are said as such, and the next run puts them there", async () => {
  const env = at("waits"), old_ = path.join(env.PHD_DATA_DIR, "objects/drive");
  await dashboard(env, "small", "Garden");
  chmodSync(old_, 0o555);   // a folder that may not be changed cannot be moved
  const first = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
  assert.equal(first.code, 3, first.out);
  assert.match(first.out, /The data is loaded, but not all files are in their place yet: EACCES[^]*Run the same command again\. It goes on from here\.\n$/);
  const still = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
  assert.deepEqual([still.code, /not all files are in their place yet/.test(still.out), /Nothing was changed/.test(still.out)], [3, true, false], still.out);
  // Somebody puts that right much later. For a day after a restore no visit deletes anything, and the day begins now (#card2088).
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (file: string) => { prepare(sql: string): { get(): { at: string } }; close(): void } };
  const restored = (sql: string) => { const db = new DatabaseSync(path.join(env.PHD_DATA_DIR, "phd-store.sqlite")); try { return db.prepare(sql).get().at; } finally { db.close(); } };
  restored(`UPDATE docs SET data = json_set(data, '$.at', '${LONG_AGO}') WHERE coll = 'settings' AND id = 'restored' RETURNING id AS at`);
  chmodSync(old_, 0o755);
  const then = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
  assert.equal(then.code, 0, then.out);
  assert.match(then.out, /They are there now, so the backup of .* is loaded\./);
  assert.ok(Date.now() - Date.parse(restored("SELECT json_extract(data, '$.at') AS at FROM docs WHERE coll = 'settings' AND id = 'restored'")) < 120_000);
  await assertSameWorkspace(env);
});

test("a database that cannot be read any more is not overwritten, and the text says what to do", async () => {
  const env = at("broken"), file = path.join(env.PHD_DATA_DIR, "phd-store.sqlite");
  await mkdir(env.PHD_DATA_DIR);
  writeFileSync(file, randomBytes(9000));
  const { code, out } = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
  assert.equal(code, 1, out);
  assert.match(out, /The database of this dashboard cannot be read: file is not a database\. Move \/.*\/broken\/phd-store\.sqlite and the files beside it whose names begin like that into another folder, then run the command again\. Nothing was changed\.\n$/);
  await rename(file, path.join(dir, "put-away"));
  const { code: then, out: said } = await start(env, RESTORE, both(), PASSPHRASE);
  assert.equal(then, 0, said);
});

test("the files go into a bucket of the S3 kind as well, and what was there is kept", async () => {
  const { startFakeS3 } = await import("./fakeS3");
  const key = { accessKeyId: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, secretAccessKey: randomBytes(30).toString("base64") };
  const s3 = await startFakeS3({ buckets: ["phd-files"], ...key });
  try {
    const env = at("s3", { PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "phd-files", PHD_S3_ENDPOINT: s3.endpoint, PHD_S3_REGION: s3.region, PHD_S3_ADDRESSING: "path", AWS_ACCESS_KEY_ID: key.accessKeyId, AWS_SECRET_ACCESS_KEY: key.secretAccessKey });
    await dashboard(env, "small", "Garden");
    const { code, out } = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
    assert.equal(code, 0, out);
    await assertSameWorkspace(env);
    const names = [...s3.objects("phd-files").keys()].filter((k) => /^(replaced|restoring)-/.test(k)).map((k) => k.replace(/-\w+\//, "/"));
    assert.deepEqual(names.sort(), ["replaced/drive/one.txt", "replaced/drive/only-in-Garden.txt"]);
    assert.match(out, /replaced-\w+\/ in the bucket phd-files/);
  } finally { await s3.close(); }
});

test("and into a bucket of Google Cloud Storage", async () => {
  const { startFakeGcs } = await import("./fakeGcs");
  const gcs = await startFakeGcs();
  try {
    const env = at("gcs", { PHD_OBJECTS_BACKEND: "gcs", PHD_GCS_BUCKET: "phd-test", STORAGE_EMULATOR_HOST: gcs.address });
    await dashboard(env, "small", "Garden");
    const { code, out } = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
    assert.equal(code, 0, out);
    await assertSameWorkspace(env);
    const names = [...gcs.objects.keys()].filter((k) => /^(replaced|restoring)-/.test(k)).map((k) => k.replace(/-\w+\//, "/"));
    assert.deepEqual(names.sort(), ["replaced/drive/one.txt", "replaced/drive/only-in-Garden.txt"]);
  } finally { await gcs.close(); }
});

test("PostgreSQL takes the same backup, empty and filled", { skip: !PG_URL && PG_SKIP }, async () => {
  const schema = freshSchema("restore"), env = at("pg", { PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: PG_URL, PHD_PG_SCHEMA: schema });
  const { default: pg } = await import("pg"), db = new pg.Client({ connectionString: PG_URL });
  const schemas = async () => (await db.query<{ nspname: string }>("SELECT nspname FROM pg_namespace WHERE nspname LIKE $1 ORDER BY 1", [`${schema.slice(0, 15)}%`])).rows.map((r) => r.nspname);
  await db.connect();
  try {
    const cut = path.join(dir, "cut.tar.gz");
    writeFileSync(cut, readFileSync(old.backup).subarray(0, 9000));
    assert.equal((await start(env, RESTORE, [cut])).code, 1);
    assert.deepEqual(await schemas(), [], "a backup that is not whole changes nothing, not even an empty database");
    for (const filled of [false, true]) {
      const { code, out } = await start(env, RESTORE, both(filled ? ["--replace"] : []), PASSPHRASE);
      assert.equal(code, 0, out);
      await assertSameWorkspace(env);
      assert.equal(/What was here before/.test(out), filled, out);
      assert.equal((await schemas()).length, filled ? 2 : 1, "what was there is kept, and nothing else is left");
    }
    // Files that waited, as in the test on SQLite above.
    const drive = path.join(env.PHD_DATA_DIR, "objects/drive"), restored = async (sql: string) => (await db.query<{ at: string }>(sql)).rows[0].at;
    chmodSync(drive, 0o555);
    assert.equal((await start(env, RESTORE, both(["--replace"]), PASSPHRASE)).code, 3);
    chmodSync(drive, 0o755);
    await restored(`UPDATE "${schema}".docs SET data = data || '{"at":"${LONG_AGO}"}' WHERE coll = 'settings' AND id = 'restored' RETURNING id AS at`);
    assert.equal((await start(env, RESTORE, both(["--replace"]), PASSPHRASE)).code, 0);
    assert.ok(Date.now() - Date.parse(await restored(`SELECT data->>'at' AS at FROM "${schema}".docs WHERE coll = 'settings' AND id = 'restored'`)) < 120_000);
    // One that runs is noticed, also when nobody has used it for a while: 10 seconds is what a pool waits before it lets a
    // connection go. One in another schema of the same database is another dashboard.
    const { openPg } = await import("../src/lib/store/postgres/pool");
    for (const [running, ends, says] of [[schema, 1, /is using this database now/], [`${schema}_b`, 0, /The backup is loaded/]] as const) {
      const open = await openPg(PG_URL, running);
      try {
        await Promise.all([open.get("SELECT 1"), open.get("SELECT 2")]);
        await new Promise((resolve) => setTimeout(resolve, 11_000));
        const { code, out } = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
        assert.equal(code, ends, out);
        assert.match(out, says);
      } finally { await open.close(); }
    }
  } finally {
    for (const name of await schemas()) await db.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
    await db.end();
  }
});

test("a running dashboard of an older version, which does not say its schema, is noticed too", { skip: !PG_URL && PG_SKIP }, async (t) => {
  // In a database of its own: that name counts for every schema, so it would stop the restores of the tests beside this one.
  const { default: pg } = await import("pg"), admin = new pg.Client({ connectionString: PG_URL }), name = freshSchema("older"), url = new URL(PG_URL);
  url.pathname = `/${name}`;
  await admin.connect();
  try {
    try { await admin.query(`CREATE DATABASE ${name} ENCODING 'UTF8' TEMPLATE template0`); }
    catch { t.skip("this role may not create a database"); return; }
    const env = at("pg-older", { PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: url.toString() }), older = new pg.Client({ connectionString: url.toString(), application_name: "phd-engineer" });
    await dashboard(env, "small", "Garden");
    await older.connect();
    const refused = await start(env, RESTORE, both(["--replace"]), PASSPHRASE).finally(() => older.end());
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /is using this database now/);
    const { code, out } = await start(env, RESTORE, both(["--replace"]), PASSPHRASE);
    assert.equal(code, 0, out);
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  }
});

test("the program runs from a folder that holds the app's sources and nothing that npm installs", async () => {
  // As deploy/macmini puts it into a release. With a bucket or PostgreSQL it takes the packages of the release.
  const release = path.join(dir, "release");
  for (const part of ["src/lib", "scripts/backup-check.mjs", "scripts/backup-restore.mjs", "test/resolve-ts.mjs"]) await cp(path.join(root, part), path.join(release, part), { recursive: true });
  const env = at("fromRelease"), child = spawnSync(process.execPath, ["--no-warnings", "--import", "./test/resolve-ts.mjs", RESTORE, ...both()], { cwd: release, env: only(env), input: PASSPHRASE, encoding: "utf8" });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  await assertSameWorkspace(env);
});
