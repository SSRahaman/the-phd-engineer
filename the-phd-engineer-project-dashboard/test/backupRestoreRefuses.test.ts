import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

/*
  Backups that must not be loaded (#card1353). Each one is whole and passes every checksum, as a file does that
  was made by a later version, by another program or by somebody who means harm. The command has to see that
  before its first write.
*/
delete process.env.PHD_TEST_DB_BACKEND; // this file chooses its own stores (see test/backend-override.mjs)
const dir = await mkdtemp(path.join(os.tmpdir(), "phd-refused-"));
Object.assign(process.env, { PHD_DB_BACKEND: "sqlite", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: path.join(dir, "data"), PHD_MODE: "local" });
delete process.env.PHD_AUTH;
const { main } = await import("../scripts/backup-restore.mjs");
const { COMPLETE, FORMAT, INDEX, PART, SUMMARY } = await import("../src/lib/backup/format");
const { TAR_END, tarHeader, tarPadding } = await import("../src/lib/backup/tar");
const { inspect, restore } = await import("../src/lib/backup/restore");
const { places } = await import("../src/lib/backup/target");
after(() => rm(dir, { recursive: true, force: true }));

/** Our own writer refuses a name that could do harm, so such a header is written by hand. */
function header(name: string, size: number): Buffer {
  try { return tarHeader(name, size, new Date(0)); } catch { /* by hand, then */ }
  const block = tarHeader("x".repeat(Buffer.byteLength(name)), size, new Date(0));
  block.write(name, 0);
  block.fill(" ", 148, 156);
  block.write(`${block.reduce((n, b) => n + b, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}
/** A whole backup with these files in it, whatever they are. */
function pack(list: [name: string, body: string][], format = FORMAT): Buffer {
  const files: [string, Buffer][] = [], index: string[] = [];
  const add = (name: string, text: string) => { files.push([name, Buffer.from(text)]); };
  add(PART, JSON.stringify({ format, part: 1, began: "2026-12-27T10:00:00.000Z", dashboard: "https://phd.example.com", plan: {} }));
  for (const [name, body] of list) add(name, body);
  add(SUMMARY, JSON.stringify({ ended: "2026-12-27T10:01:00.000Z", rows: {}, docs: {}, files: {}, missing: [], leftOut: [] }));
  for (const [name, body] of files) {
    const [top, kind, source] = name.split("/"), data = top === "data";
    index.push(JSON.stringify({ path: name, kind: data ? kind : top === "objects" ? "object" : "meta", source: data ? source : `${kind}/`, ...(data ? { count: body.toString().split("\n").length - 1 } : {}), bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") }));
  }
  const text = Buffer.from(index.map((l) => `${l}\n`).join(""));
  files.push([INDEX, text], [COMPLETE, Buffer.from(`${JSON.stringify({ format: FORMAT, complete: true, index: { path: INDEX, files: index.length, bytes: text.length, sha256: createHash("sha256").update(text).digest("hex") } })}\n`)]);
  return gzipSync(Buffer.concat([...files.flatMap(([name, body]) => [header(name, body.length), body, tarPadding(body.length)]), TAR_END]));
}
let made = 0;
async function load(list: [string, string][], format?: string) {
  const file = path.join(dir, `phd-backup-${++made}.tar.gz`), said: string[] = [];
  writeFileSync(file, pack(list, format));
  const code = await main([file], { say: (line: string) => { said.push(line); }, ask: async () => assert.fail("nothing has to be typed") });
  return { code, text: said.join("\n") };
}
const nothingWritten = () => assert.deepEqual(existsSync(process.env.PHD_DATA_DIR!) ? readdirSync(process.env.PHD_DATA_DIR!, { recursive: true }) : [], []);

test("what this version does not know, or what no backup may hold, is refused by name", async () => {
  const row = `${JSON.stringify({ id: "x" })}\n`, doc = `${JSON.stringify({ id: "x", d: {} })}\n`;
  for (const [name, body] of [
    ["data/rows/odd_table/000001.ndjson", row], ["data/docs/oddCollection/000001.ndjson", doc],
    // What lets somebody in is not in a backup of ours, so a file that has it is not to be trusted.
    ["data/rows/api_keys/000001.ndjson", row], ["data/docs/tokens/000001.ndjson", doc], ["data/docs/sessions/000001.ndjson", doc], ["data/docs/invites/000001.ndjson", doc],
    ["data/docs/gitSnapshots/000001.ndjson", doc], ["data/docs/users/part/000001.ndjson", doc], ["data/odd", row],
    ["objects/backups/x.txt", "x"], ["objects/odd/x.txt", "x"], ["objects/x.txt", "x"],
  ] as const) {
    const { code, text } = await load([[name, body]]);
    assert.equal(code, 1, name);
    assert.match(text, /This backup holds .+, and this version of the dashboard cannot load that\. Update the code \(git pull\) and try again\.\nNothing was changed\.$/, name);
    assert.ok(text.includes(name.replace(/^objects\//, "")), text);
  }
  const later = await load([], "phd-backup/2");
  assert.match(later.text, /has the format phd-backup\/2, and this version reads phd-backup\/1\. Update the code/);
  nothingWritten();
});

test("a name that leaves the folder is refused", async () => {
  for (const name of ["drive/../../out.txt", "drive/..", "../out.txt", "drive//x.txt", "drive/./x.txt", "/etc/x.txt", "drive/a\\..\\b.txt", "drive/x\u0000.txt", "drive/"]) {
    const { code, text } = await load([[`objects/${name}`, "x"]]);
    assert.equal(code, 1, `${name}\n${text}`);
    assert.match(text, /cannot load that|DAMAGED|not a backup/, name);
  }
  nothingWritten();
  assert.deepEqual(readdirSync(dir).filter((f) => !f.startsWith("phd-backup-") && f !== "data"), []);
});

test("a line that is no row and a document without a proper id are refused", async () => {
  for (const [name, body] of [["data/rows/cards/000001.ndjson", "not json\n"], ["data/rows/cards/000001.ndjson", "[]\n"], ["data/rows/cards/000001.ndjson", '{"title":"no id"}\n'], ["data/docs/users/000001.ndjson", '{"id":"a/b","d":{}}\n'], ["data/docs/users/000001.ndjson", '{"id":"a"}\n']] as const) {
    const { code, text } = await load([[name, body]]);
    assert.deepEqual([code, /DAMAGED.*Line 1 of "data\//.test(text)], [1, true], text);
  }
  nothingWritten();
});

/** What a Mac's disk does as it is delivered: letter case and the way an accent is typed make no difference. */
const alike = (s: string) => s.normalize("NFD").toLowerCase();
const PAIRS: [string, string, string][] = [
  ["letter case", "drive/Plan.txt", "drive/plan.txt"],
  ["the way an accent is typed", `drive/${"Übersicht".normalize("NFC")}.txt`, `drive/${"Übersicht".normalize("NFD")}.txt`],
  ["a folder's letter case", "drive/Photos/a.txt", "drive/photos/b.txt"],
];
test("two names that the disk takes for one stop the restore before it starts, and both are said", async () => {
  mkdirSync(process.env.PHD_DATA_DIR!, { recursive: true });
  const real = places(), asked: string[] = [];
  for (const [what, a, b] of PAIRS) {
    const open = async function* () { yield pack([[`objects/${a}`, "a"], [`objects/${b}`, "b"], ["objects/drive/other.txt", "c"]]); };
    const mac = { ...real, files: { ...real.files, sameName: async (x: string, y: string) => { asked.push(x); return alike(x) === alike(y); } } };
    await assert.rejects(inspect(open, mac), (e: Error) => {
      assert.match(e.message, /whose names the disk under .+ takes for one and the same\. It ignores upper and lower case and the way an accent is typed\./, what);
      const shown = what.startsWith("a folder") ? ["drive/Photos/", "drive/photos/"] : [a, b];
      assert.ok(shown.every((n) => e.message.includes(`  ${n}\n`)), e.message);
      // No page can rename a stored file. Only Assets keep the names that people gave, and there a file can be moved.
      return /In the old dashboard, move one of each pair to another folder \(the project's Files tab, Assets\), and download the backup again\./.test(e.message);
    });
    // A disk that keeps them apart takes both, and so does a bucket.
    for (const sameName of [async () => false, undefined]) assert.equal((await inspect(open, { ...real, files: { ...real.files, sameName } })).contents.files["drive/"].count, 3);
  }
  assert.deepEqual(asked.length, PAIRS.length, "the disk is asked about names that could be the same, not about every file");
  const both = async function* () { yield pack([["objects/drive/x", "a"], ["objects/drive/x/y", "b"]]); };
  await assert.rejects(inspect(both, real), /takes for one and the same/, "a file and a folder with one name, on any disk");
});

test("on this Mac's own disk the command names the pair and writes nothing", { skip: process.platform !== "darwin" && "a check for a Mac's own disk" }, async (t) => {
  writeFileSync(path.join(dir, "phd-backup-probe"), "");
  if (!existsSync(path.join(dir, "PHD-BACKUP-PROBE"))) return t.skip("this Mac's disk tells upper and lower case apart");
  for (const [what, a, b] of PAIRS) {
    const { code, text } = await load([[`objects/${a}`, "a"], [`objects/${b}`, "b"]]);
    assert.equal(code, 1, what);
    assert.match(text, /takes for one and the same[^]*Nothing was changed\.$/, what);
  }
  nothingWritten();
});

test("a row or a file that does not arrive stops the restore, and the dashboard keeps what it had", async () => {
  const cards = (...ids: string[]): [string, string] => ["data/rows/cards/000001.ndjson", ids.map((id) => `${JSON.stringify({ id, title: id })}\n`).join("")];
  assert.equal((await load([cards("old"), ["objects/drive/old.txt", "old"]])).code, 0);
  const real = places(), all = () => readdirSync(process.env.PHD_DATA_DIR!, { recursive: true }).sort(), had = all();
  const open = async function* () { yield pack([cards("new", "newer"), ["objects/drive/new.txt", "new"]]); };
  const { database, files } = real;
  const losesARow = { files, database: { ...database, build: async () => {
    const db = await database.build(), write = db.rows.writeAll.bind(db.rows);
    db.rows.writeAll = (table, rows) => write(table, rows.slice(1));
    return db;
  } } };
  const cutsAFile = { database, files: { ...files, start: async (mark: string) => {
    const begun = await files.start(mark);
    return { ...begun, put: async (key: string, body: AsyncIterable<Uint8Array>) => (await begun.put(key, body)) - 1 };
  } } };
  const noAnswer = async () => { throw new Error("the bucket did not answer"); };
  for (const [to, says] of [[losesARow, /^Not everything arrived: table cards has 1 of 2\.$/], [cutsAFile, /new\.txt was not stored whole/]] as const) {
    await assert.rejects(restore(open, to, await inspect(open, real), null), (e: Error) => says.test(e.message) || assert.fail(e.message));
    assert.equal((await real.database.look())?.rows.cards, 1, "the old card");
    assert.deepEqual(all(), had, "nothing of the new data is left");
  }
  // After the change-over nothing may say that the old data is still there: only the counting failed.
  const { uncounted } = await restore(open, { database, files: { ...files, counts: noAnswer } }, await inspect(open, real), null);
  assert.deepEqual([uncounted, (await real.database.look())?.rows.cards], ["the bucket did not answer", 2]);
});
