import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { main } from "../scripts/backup-check.mjs";
import { checkBackup } from "../src/lib/backup/check";
import { unlock } from "../src/lib/backup/locked";

/*
  `npm run backup:check`, and the two files that every later version has to go on reading.

  >>> RULE: never make the two files in test/fixtures again. People keep a backup for years and need it on
  the day when everything else is gone. These were written by the first version (made-up data, 27 Dec 2026).
  A new format gets new files beside them.
*/
const fixtures = path.join(import.meta.dirname, "fixtures");
const BACKUP = path.join(fixtures, "phd-backup-1.tar.gz"), CREDENTIALS = path.join(fixtures, "phd-credentials-1.txt");
const PASSPHRASE = "a passphrase for this made-up file";

type Seams = NonNullable<Parameters<typeof main>[1]>;
async function run(args: string[], seams: Partial<Seams> = {}) {
  const said: string[] = [];
  const code = await main(args, { say: (line: string) => { said.push(line); }, ask: async () => assert.fail("nothing has to be typed"), ...seams });
  return { code, text: said.join("\n") };
}
/** The command reads this instead of what is on the disk. */
const reading = (bytes: Buffer): Partial<Seams> => ({ open: ((_file: string, o?: { end: number }) => Readable.from([o ? bytes.subarray(0, o.end + 1) : bytes])) as unknown as Seams["open"] });

test("the first version's backup is read, and the command says what is in it", async () => {
  const found = await checkBackup(Readable.from([readFileSync(BACKUP)]));
  assert.deepEqual([found.began.slice(0, 10), found.dashboard, found.rows.projects, found.rows.cards, found.rows.trash, found.docs.users, found.files["assets/"]?.count], ["2026-12-26", "https://phd.example.com", 1, 1, 2, 2, 2]);
  const { code, text } = await run([BACKUP]);
  assert.equal(code, 0);
  assert.match(text, /This backup is complete\./);
  assert.match(text, /Made {3}2\d Dec 2026, \d\d:\d\d, from https:\/\/phd\.example\.com/);
  assert.match(text, /1 project, 1 card, 3 documentation pages, 1 Claude session, 1 skill, 2 people/);
  assert.match(text, /Files {2}15 \(69 KB\)/);
});

test("a cut, a changed and a foreign file are told apart, and none passes", async () => {
  const whole = readFileSync(BACKUP), changed = Buffer.from(whole);
  changed[whole.length >> 1] ^= 1;
  for (const [bytes, says] of [
    [whole.subarray(0, whole.length >> 1), /^This backup is NOT complete\. The file ends after ".+", before the backup was finished\.\nDo not rely on it\. Download it again\.$/m],
    [whole.subarray(0, -1), /NOT complete/],
    [changed, /^This file is DAMAGED\. .+\nDo not rely on it/m],
    [Buffer.concat([whole, Buffer.from("x")]), /DAMAGED/],
    [Buffer.from("a photo or a letter ".repeat(100)), /^This is not a backup of PhD Engineer, or its start is damaged\.$/m],
    [Buffer.alloc(0), /NOT complete/],
  ] as const) {
    const { code, text } = await run([BACKUP], reading(bytes));
    assert.equal(code, 1, String(says));
    assert.match(text, says);
    assert.doesNotMatch(text, /is complete/);
  }
});

test("the first version's credentials file opens with its passphrase, and nothing of it is shown", async () => {
  const inside = await unlock(readFileSync(CREDENTIALS, "utf8"), PASSPHRASE);
  assert.deepEqual(inside.gitSignIns.map((s) => s.label).sort(), ["GitHub work", "GitLab old"]);
  let asked = 0;
  const { code, text } = await run([CREDENTIALS], { ask: async () => { asked++; return PASSPHRASE; } });
  assert.deepEqual([code, asked], [0, 1]);
  assert.match(text, /the passphrase opens it\.[^]*2 git sign-ins, 1 password, 2 settings/);
  for (const secret of [...inside.gitSignIns.map((s) => s.token), ...inside.passwords.map((p) => p.passwordHash), ...inside.settings.map((s) => s.value), PASSPHRASE]) assert.ok(!text.includes(secret));

  const wrong = await run([CREDENTIALS], { ask: async () => "another passphrase" });
  assert.equal(wrong.code, 1);
  assert.match(wrong.text, /^It cannot be opened: the passphrase is not right, or the file was changed\.$/m);
  assert.equal((await run([CREDENTIALS], { ask: async () => null })).code, 2, "Ctrl+C");
});

test("what is missing and what was left out is named, and a long list is cut", async () => {
  const { describe } = await import("../scripts/backup-check.mjs");
  const text = describe({
    began: "2026-12-27T10:00:00.000Z", ended: "2026-12-27T10:12:00.000Z", dashboard: "https://phd.example.com", rows: { projects: 2 }, docs: {}, files: {},
    missing: Array.from({ length: 12 }, (_, i) => `drive/${i}`), leftOut: [{ what: "the table odd", why: "nobody knows it" }],
  });
  assert.match(text, /Made {3}27 Dec 2026, \d\d:\d\d to \d\d:\d\d, from/);
  assert.match(text, /drive\/9\n {4}and 2 more/);
  assert.match(text, /Also not in it:\n {4}the table odd: nobody knows it/);
});

test("called in a wrong way, it says how", async () => {
  for (const args of [[], ["--help"], [BACKUP, "a second file"], [CREDENTIALS, PASSPHRASE]]) {
    const { code, text } = await run(args);
    assert.equal(code, 2);
    assert.match(text, /^Usage: npm run backup:check -- THE-DOWNLOADED-FILE/);
  }
  assert.match((await run(["no such file"])).text, /^There is no file no such file$/);
  assert.match((await run([fixtures])).text, /^This is a folder\./);
});

test("npm runs it with nothing but Node, and it asks for no passphrase outside a terminal", () => {
  const D = path.join(import.meta.dirname, "..");
  const script = (JSON.parse(readFileSync(path.join(D, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["backup:check"];
  const [node, ...args] = script.split(" ");
  assert.equal(node, "node");
  const call = (file: string) => spawnSync(process.execPath, [...args, file], { cwd: D, encoding: "utf8", input: `${PASSPHRASE}\n` });
  const good = call(BACKUP);
  assert.deepEqual([good.status, good.stderr], [0, ""]);
  assert.match(good.stdout, /This backup is complete\./);
  const locked = call(CREDENTIALS);
  assert.equal(locked.status, 2);
  assert.match(locked.stdout, /^The passphrase has to be typed\. Run this command in a terminal window\./);
});

const EXPECT = "/usr/bin/expect";   // every Mac has it; it types into a real terminal
test("a passphrase that is typed or pasted does not show on the screen", { skip: !existsSync(EXPECT) && `no ${EXPECT} on this computer` }, () => {
  const D = path.join(import.meta.dirname, "..");
  const { stdout } = spawnSync(EXPECT, ["-c", `
    set timeout 30
    spawn npm run --silent backup:check -- {${CREDENTIALS}}
    expect "not shown): "
    send -- "${PASSPHRASE}\r"
    expect eof`], { cwd: D, encoding: "utf8" });
  assert.match(stdout, /the passphrase opens it/);
  assert.ok(!stdout.includes(PASSPHRASE), stdout);
});
