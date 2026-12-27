import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/*
  No credential is in the main file (#card1351, #card1352).

  The workspace has one of every kind, made by the app's own functions (backupWorkspace.ts). First the test
  looks that each is really in the store in the form it names. Then none may be anywhere in the archive:
  not open, not sealed, not as a hash.
*/
const dir = await mkdtemp(path.join(os.tmpdir(), "phd-backup-secrets-"));
/** The address of the database is one of the made-up settings below, so on PostgreSQL this file stays in memory. */
if (process.env.PHD_TEST_DB_BACKEND === "postgres") delete process.env.PHD_TEST_DB_BACKEND;
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
/** What the server itself is started with. None of it belongs into a file that anyone may open. */
const OF_THE_SERVER = ["PHD_SECRET", "PHD_CRON_SECRET", "PHD_SETUP_CODE", "GOOGLE_OAUTH_CLIENT_SECRET", "GITHUB_OAUTH_CLIENT_SECRET", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "PHD_DATABASE_URL"];
for (const name of OF_THE_SERVER) process.env[name] = `${name.toLowerCase()}-${randomBytes(16).toString("hex")}`;
const { fillWorkspace } = await import("./backupWorkspace");
const { getDocStore, getObjectStore, getStore, resetStores } = await import("../src/lib/store");
const { backupArchive } = await import("../src/lib/backup/export");
const { readTar } = await import("../src/lib/backup/tar");
const { COLLECTION_PLAN } = await import("../src/lib/backup/plan");
const { TABLES } = await import("../src/lib/store/rows");

let world: Awaited<ReturnType<typeof fillWorkspace>>, archive: Buffer;
const files = new Map<string, string>();
before(async () => {
  world = await fillWorkspace();
  const all: Buffer[] = [];
  for await (const c of backupArchive({ store: await getStore(), docs: await getDocStore(), objects: getObjectStore(), dashboard: "https://phd.example.com" })) all.push(c);
  archive = Buffer.concat(all);
  for await (const e of readTar((async function* () { yield archive; })())) { const parts: Buffer[] = []; for await (const c of e.body) parts.push(c); files.set(e.name, Buffer.concat(parts).toString("utf8")); }
});
after(async () => { resetStores(); await rm(dir, { recursive: true, force: true }); });
/** Whether a value is anywhere in the file, as it is or as JSON writes it. */
const has = (value: string) => archive.includes(value) || archive.includes(JSON.stringify(value).slice(1, -1));
const rows = (table: string) => files.get(`data/rows/${table}/000001.ndjson`)!.trimEnd().split("\n").map((l) => JSON.parse(l));

test("every kind of credential is in the store, and none is in the file", async () => {
  const docs = await getDocStore();
  let store = "";
  for (const table of TABLES) store += JSON.stringify(await world.store.rawReadAfter(table, null, 1000));
  for (const name of Object.keys(COLLECTION_PLAN)) store += JSON.stringify(await docs.query(name, { limit: 1000 }));
  // What is not here is known to the person only: the store has its hash or its sealed form.
  assert.deepEqual(Object.keys(world.secrets).filter((k) => store.includes(world.secrets[k])).sort(), [
    "GitHub work hash of the sealed token", "GitHub work last letters", "GitHub work sealed", "GitLab old last letters", "GitLab old sealed",
    "access token hash", "code to type", "device code hash", "invitation code hash", "old API key hash", "one-time code hash", "password hash",
    "session id", "token in a query", "token in an address", "token in an address in the bin",
  ]);
  for (const [what, value] of Object.entries(world.secrets)) assert.ok(value.length >= 4 && !has(value), `${what} is in the backup`);
  for (const name of OF_THE_SERVER) assert.ok(!has(process.env[name]!), `${name} is in the backup`);
});

test("the file says where a credential is missing, and the rest of that row is there", () => {
  const mark = { $withheld: "in the credentials file" };
  const [one, two] = rows("forge_credentials").sort((a, b) => a.label.localeCompare(b.label));
  assert.deepEqual([one.label, one.host, one.username, one.token_enc, one.token_tail], ["GitHub work", "github", "olive", mark, mark]);
  assert.deepEqual([two.label, two.token_enc], ["GitLab old", mark]);
  const people = files.get("data/docs/users/000001.ndjson")!.trimEnd().split("\n").map((l) => JSON.parse(l).d);
  assert.deepEqual(people.map((p) => [p.email, p.role, p.passwordHash]).sort(), [["member@example.com", "member", null], ["owner@example.com", "owner", mark]], "nothing is said to be missing that never was there");
});

test("a repository's address is there without the token, also in the bin", () => {
  const [project] = rows("projects");
  assert.deepEqual([project.name, project.repo_url, project.github_url], ["Bench – Übersicht 東京", "https://github.com/acme/bench.git", "https://github.com/acme/x"]);
  const [old] = JSON.parse(rows("trash").find((r) => r.kind === "project").snapshot).projects;
  assert.deepEqual([old.name, old.repo_url, old.github_url], ["Old one", "https://gitlab.example.com/acme/old", "https://github.com/acme/x"]);
});

test("a new place that seals or hashes a credential is looked at here first", async () => {
  // The rest of the app calls these. Whoever adds a caller decides in plan.ts whether a backup may hold the result.
  const calls = new Set<string>();
  const src = path.join(import.meta.dirname, "..", "src");
  for (const file of await readdir(src, { recursive: true })) {
    if (!/\.tsx?$/.test(file)) continue;
    const text = await readFile(path.join(src, file), "utf8");
    for (const [, fn] of text.matchAll(/(?<!function )\b(encryptSecret|sealForgeToken|hashPassword)\(/g)) calls.add(`${fn}: ${file}`);
  }
  assert.deepEqual([...calls].sort(), [
    "encryptSecret: lib/forgeAuth.ts",
    "hashPassword: app/api/access/password/route.ts", "hashPassword: lib/auth/crypto.ts", "hashPassword: lib/auth/signIn.ts",
    // The restore puts both back into the fields that WITHHELD names.
    "hashPassword: lib/backup/restore.ts",
    "sealForgeToken: app/api/settings/forge/route.ts", "sealForgeToken: lib/backup/restore.ts", "sealForgeToken: lib/githubCredentials.ts",
  ]);
});
