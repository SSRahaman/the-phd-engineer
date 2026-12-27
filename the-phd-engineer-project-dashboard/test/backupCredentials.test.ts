import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ENVIRONMENT } from "../src/lib/backup/environment";

/*
  The credentials file (#card1352): what is in it, that nobody opens it without the passphrase, and that a
  changed one is refused. Every token and password here is random and made for this run. No file is written.
*/
/** The address of the database is one of the made-up settings below, so on PostgreSQL this file stays in memory. */
if (process.env.PHD_TEST_DB_BACKEND === "postgres") delete process.env.PHD_TEST_DB_BACKEND;
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
/** The settings this "server" was started with. What the shell of the tester had set must not reach the test. */
for (const name of Object.keys(ENVIRONMENT)) if ("in" in ENVIRONMENT[name]) delete process.env[name];
const IN = ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GITHUB_TOKEN", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"], OUT = ["PHD_SECRET", "PHD_CRON_SECRET", "PHD_SETUP_CODE"];
for (const name of [...IN, ...OUT]) process.env[name] = `${name.toLowerCase()}-${randomBytes(16).toString("hex")}`;
process.env.PHD_ALLOWED_EMAILS = "  ";
const { fillCredentials, PASSWORD } = await import("./backupWorkspace");
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { credentialsFile, passphraseProblem } = await import("../src/lib/backup/credentials");
const { lock, unlock } = await import("../src/lib/backup/locked");
const { BackupError } = await import("../src/lib/backup/tar");
type Credentials = import("../src/lib/backup/locked").Credentials;

const PASSPHRASE = "müde Lampe klettert 47 Stufen";
let world: Awaited<ReturnType<typeof fillCredentials>>, made: Awaited<ReturnType<typeof credentialsFile>>, inside: Credentials;
before(async () => {
  world = await fillCredentials();
  made = await credentialsFile(PASSPHRASE, "https://phd.example.com");
  inside = await unlock(made.file, PASSPHRASE);
});
after(() => resetStores());

test("it holds the git sign-ins opened, the password hashes and the settings that connect the dashboard to others", () => {
  const signIns = inside.gitSignIns.toSorted((a, b) => a.label.localeCompare(b.label));
  assert.ok(signIns.every((s) => s.id));
  assert.deepEqual(signIns.map((s) => ({ ...s, id: "" })), [
    { id: "", label: "GitHub work", host: "github", tokenType: "pat", username: "olive", apiOrigin: "https://api.github.com", accountId: "4711", token: world.gitTokens["GitHub work"] },
    // From before the server was sealed with the token: it was only ever used with gitlab.com.
    { id: "", label: "GitLab old", host: "gitlab", tokenType: "pat", username: "olive", apiOrigin: "https://gitlab.com", accountId: null, token: world.gitTokens["GitLab old"] },
  ]);
  assert.deepEqual(inside.passwords.map((p) => [p.email, p.passwordHash]), [["owner@example.com", world.passwordHash]], "Max signs in with Google and has no password");
  assert.deepEqual(inside.settings.map((s) => [s.name, s.value]).sort(), IN.map((n) => [n, process.env[n]]).sort(), "a setting that is empty is not one");
  for (const s of inside.settings) assert.ok(s.what.length > 10, s.name);
  assert.equal(inside.dashboard, "https://phd.example.com");
  assert.deepEqual(made.holds, { gitSignIns: 2, passwords: 1, settings: IN.length });
  assert.deepEqual([made.unreadable, inside.unreadable], [[], []]);
});

test("nothing in the file can be read, and this server's own secrets are not even inside", () => {
  const values = { ...world.secrets, passphrase: PASSPHRASE, password: PASSWORD, address: "owner@example.com", ...Object.fromEntries(IN.map((n) => [n, process.env[n]!])) };
  for (const [what, value] of Object.entries(values)) {
    assert.ok(!made.file.includes(value) && !made.file.includes(Buffer.from(value).toString("base64").slice(0, -4)), `${what} can be read in the file`);
  }
  const all = JSON.stringify(inside);
  for (const name of OUT) assert.ok(!all.includes(process.env[name]!) && !all.includes(name), name);
  assert.equal(made.file.split("\n").length, 3);
  const header = JSON.parse(made.file.split("\n")[0]);
  assert.deepEqual([header.format, header.kdf.name, header.kdf.N, header.kdf.r, header.kdf.p, header.cipher.name], ["phd-credentials/1", "scrypt", 131072, 8, 1, "aes-256-gcm"]);
  assert.match(header.howToCheck, /npm run backup:check/);
  assert.match(made.name, /^phd-credentials-\d{4}-\d\d-\d\d\.txt$/);
});

test("two files of one passphrase have nothing in common", async () => {
  const [a, b] = await Promise.all([lock(inside, PASSPHRASE), lock(inside, PASSPHRASE)]);
  assert.notEqual(a.split("\n")[1].slice(0, 40), b.split("\n")[1].slice(0, 40));
  assert.notEqual(JSON.parse(a.split("\n")[0]).kdf.salt, JSON.parse(b.split("\n")[0]).kdf.salt);
});

test("only the passphrase opens it", async () => {
  for (const wrong of ["", PASSPHRASE.slice(0, -1), PASSPHRASE.toUpperCase(), `${PASSPHRASE} `]) {
    await assert.rejects(unlock(made.file, wrong), (e: Error) => e instanceof BackupError && e.kind === "locked" && /passphrase is not right, or the file/.test(e.message) && !e.message.includes(PASSPHRASE), wrong);
  }
  // A Mac and Windows send an "ü" in two ways. It is the same letter to the person who types it.
  assert.deepEqual(await unlock(made.file, PASSPHRASE.normalize("NFD")), inside);
});

test("a changed or cut file is refused, wherever the change is", async () => {
  const [head, body] = made.file.split("\n"), change = (s: string, at: number) => s.slice(0, at) + (s[at] === "A" ? "B" : "A") + s.slice(at + 1);
  const at = (text: string) => { assert.ok(head.includes(text), text); return head.indexOf(text) + text.length; };
  const changed: Record<string, string> = {
    "when it was made": `${change(head, at('"made":"'))}\n${body}\n`,
    "what it says about itself": `${change(head, at('"howToCheck":"'))}\n${body}\n`,
    "the salt": `${change(head, at('"salt":"'))}\n${body}\n`,
    "the start value": `${change(head, at('"iv":"'))}\n${body}\n`,
    "a cheaper key": `${head.replace('"N":131072', '"N":65536')}\n${body}\n`,
    "a space in the header": `${head.replace(",", ", ")}\n${body}\n`,
    "the first byte": `${head}\n${change(body, 0)}\n`,
    "the middle": `${head}\n${change(body, body.length >> 1)}\n`,
    "the last byte": `${head}\n${change(body, body.length - 6)}\n`,
    "cut in the middle": made.file.slice(0, made.file.length >> 1),
    "cut at the end": made.file.slice(0, -5),
    "cut in the header": head.slice(0, 200),
    "only the last line break": made.file.slice(0, -1),
    "something added": `${made.file}x`,
    "a space in the text": `${head}\n${body.slice(0, 50)} ${body.slice(50)}\n`,
  };
  for (const [what, file] of Object.entries(changed)) await assert.rejects(unlock(file, PASSPHRASE), BackupError, what);
});

test("a header that asks for endless memory or for another format is refused before any work", async () => {
  const [head, body] = made.file.split("\n");
  for (const N of [2 ** 30, 2 ** 14, 131073, -1, "131072"]) await assert.rejects(unlock(`${head.replace('"N":131072', `"N":${JSON.stringify(N)}`)}\n${body}\n`, PASSPHRASE), BackupError, String(N));
  await assert.rejects(unlock(`${head.replace("phd-credentials/1", "phd-credentials/2")}\n${body}\n`, PASSPHRASE), /format phd-credentials\/2.*Update the code/);
  await assert.rejects(unlock("just text", PASSPHRASE), (e: InstanceType<typeof BackupError>) => e.kind === "other");
});

test("a weak passphrase is refused with a reason", async () => {
  for (const [weak, why] of [
    ["", /at least 10 characters/], ["short", /at least 10 characters/], [undefined, /at least 10 characters/], ["x".repeat(257), /at most 256/],
    ["aaaaaaaaaaaaaaaa", /different characters/], ["abababababab", /different characters/],
    ["1234567890", /in a row/], ["0987654321", /in a row/], ["abcdefghijkl", /in a row/], ["aabbccddeeff", /in a row/],
    // The row of numbers on a keyboard goes on with 0 after 9.
    ["12345678901234567890", /in a row/], ["0987654321098765432109", /in a row/],
    ["password123", /several words/], ["Password1!", /several words/], ["12-iloveyou-12", /several words/], ["qwertyuiop", /several words/], ["passwordpassword", /several words/],
    ["9830571246", /several words/], ["24.12.1990", /several words/], ["पासवर्ड12345", /several words/],
  ] as const) {
    assert.match(passphraseProblem(weak) ?? "it was taken", why, String(weak));
    await assert.rejects(credentialsFile(weak as string, "x"), why);
  }
  for (const good of [PASSPHRASE, "correct horse battery", "k7#Rm2!xQz", "x7Kp2mQ9vL4t", "hukvun-nyrfoq-sitcem", "48203957110384625519"]) assert.equal(passphraseProblem(good), null, good);
});

test("a git sign-in that this dashboard cannot open any more is named, not passed over", async () => {
  const store = await getStore();
  await store.createForgeCredential({ label: "Sealed elsewhere", host: "github", tokenType: "pat", tokenEnc: "00:11:22", tokenTail: "••••", username: null });
  const { file, holds, unreadable } = await credentialsFile(PASSPHRASE, "x");
  assert.deepEqual([holds.gitSignIns, unreadable, (await unlock(file, PASSPHRASE)).unreadable], [2, ["Sealed elsewhere"], ["Sealed elsewhere"]]);
});

test("everybody's password is in it, also when there are many people", async () => {
  const docs = await getDocStore();
  await Promise.all(Array.from({ length: 650 }, (_, i) => docs.set("users", `u_many${i}`, { email: `p${i}@example.com`, passwordHash: `scrypt$${i}` })));
  assert.equal((await credentialsFile(PASSPHRASE, "x")).holds.passwords, 651);
});
