import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { BackupError, readTar, TAR_END, tarHeader, tarPadding } from "../src/lib/backup/tar";

/*
  The container of the backup: a plain .tar that a Mac, `tar` and our own reader all open (#card1351).
  The reader is strict on purpose: a restore writes what it is given, so it is given files and nothing else.
*/

const AT = new Date("2026-12-27T10:00:00Z");
const file = (name: string, body: string | Buffer = "hello\n") => { const b = Buffer.from(body); return Buffer.concat([tarHeader(name, b.length, AT), b, tarPadding(b.length)]); };
const archive = (...parts: Buffer[]) => Buffer.concat([...parts, TAR_END]);
/** The same bytes in pieces of `size`, as a disk or a network hands them over. */
async function* pieces(b: Buffer, size: number) { for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size); }

async function read(b: Buffer, size = 1000): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for await (const e of readTar(pieces(b, size))) {
    const body: Buffer[] = [];
    for await (const chunk of e.body) body.push(chunk);
    out[e.name] = Buffer.concat(body).toString("utf8");
    assert.equal(Buffer.byteLength(out[e.name]), e.size);
  }
  return out;
}
const refused = (b: Buffer, kind: BackupError["kind"], says: RegExp) =>
  assert.rejects(() => read(b), (e: Error) => { assert.ok(e instanceof BackupError, String(e)); assert.equal(e.kind, kind, e.message); assert.match(e.message, says); return true; });

const LONG = `objects/assets/${"a".repeat(120)}/${"b".repeat(200)}.png`;
const NAMES = ["meta/part.json", "x".repeat(100), "x".repeat(101), LONG, "objects/drive/Müller – Übersicht 東京 🚀.pdf", "objects/drive/with space.txt", "objects/rich/a%b.txt", "objects/drive/Icon\r", "objects/drive/two\nlines = 1"];

test("every name comes back as it was, whatever its length and letters, in any size of piece", async () => {
  const b = archive(...NAMES.map((n, i) => file(n, `body ${i} of ${n}`)), file("empty", ""), file("block", "z".repeat(512)));
  for (const size of [1, 7, 512, 700, b.length]) {
    const got = await read(b, size);
    assert.deepEqual(Object.keys(got), [...NAMES, "empty", "block"]);
    assert.equal(got[LONG], `body 3 of ${LONG}`);
    assert.equal(got.block.length, 512);
  }
});

test("the computer's own tar lists and unpacks the same names", () => {
  const b = archive(...NAMES.map((n) => file(n, n)));
  // `-` as the file, so that nothing is written. The names are UTF-8 whatever the locale is, because PAX says so.
  const env = { ...process.env, LC_ALL: "en_US.UTF-8" };
  const listed = spawnSync("tar", ["-tf", "-"], { input: b, env });
  assert.equal(listed.status, 0, listed.stderr.toString());
  assert.equal(listed.stdout.toString("utf8").trimEnd().split("\n").length, NAMES.length);
  const long = spawnSync("tar", ["-xOf", "-", LONG], { input: b, env });
  assert.equal(long.stdout.toString("utf8"), LONG, long.stderr.toString());
});

test("a body that is not read is skipped, and the next file still starts where it should", async () => {
  const names: string[] = [];
  for await (const e of readTar(pieces(archive(file("a", "1".repeat(5000)), file("b"), file("c")), 300))) {
    names.push(e.name);
    if (e.name === "b") for await (const _ of e.body) { void _; break; }
  }
  assert.deepEqual(names, ["a", "b", "c"]);
});

test("a file that ends too early is cut off, wherever it ends", async () => {
  const b = archive(file("a", "1".repeat(700)), file(LONG));
  for (let at = 0; at < b.length; at += 100) await refused(b.subarray(0, at), "cut", /ends too early/);
  // One of the two closing blocks is not the end either.
  await refused(b.subarray(0, b.length - 512), "cut", /ends too early/);
});

/** An archive whose second file has a changed header, with a checksum that fits again. */
function forged(change: (header: Buffer) => void): Buffer {
  const b = file("objects/a");
  const h = b.subarray(0, 512);
  change(h);
  h.write("        ", 148);
  h.write(`${h.reduce((n, x) => n + x, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return archive(file("first"), b);
}

test("anything but plain files is refused: links, folders, names that leave the folder", async () => {
  await refused(forged((h) => h.write("2", 156)), "damaged", /not a plain file/);   // a symbolic link
  await refused(forged((h) => h.write("1", 156)), "damaged", /not a plain file/);   // a hard link
  await refused(forged((h) => h.write("5", 156)), "damaged", /not a plain file/);   // a folder
  await refused(forged((h) => h.write("3", 156)), "damaged", /not a plain file/);   // a device
  await refused(forged((h) => { h[257] = 0x58; }), "damaged", /header/);
  for (const name of ["../outside", "objects/../../outside", "/etc/passwd", "objects//a", "objects/./a", "objects/a/", ".."]) {
    await refused(forged((h) => { h.fill(0, 0, 100); h.write(name, 0); }), "damaged", /not the name/);
    assert.throws(() => tarHeader(name, 1, AT), /name/);   // and it is never written
  }
  // The same through a long name, which travels in a record of its own.
  const long = archive(file("first"), file(`objects/${"dd/".repeat(60)}x`));
  long.write("../../../", long.indexOf("dd/dd/dd/"));
  await refused(long, "damaged", /not the name/);
});

test("a changed header, filled-up bytes that are not empty, and bytes after the end are damage", async () => {
  const b = archive(file("a", "short"), file("b"));
  const flip = (at: number) => { const c = Buffer.from(b); c[at] ^= 1; return c; };
  await refused(flip(1024), "damaged", /header cannot be read after "a"/);
  await refused(flip(1024 + 130), "damaged", /header cannot be read after "a"/);
  await refused(flip(512 + 100), "damaged", /something after "a"/);
  // The very first header tells what kind of file this is.
  await refused(flip(0), "other", /not a backup of PhD Engineer, or its start is damaged/);
  await refused(Buffer.from("PK\u0003\u0004".padEnd(4000, "x")), "other", /not a backup/);
  await refused(flip(b.length - 1), "damaged", /after the end/);
  await refused(Buffer.concat([b, Buffer.from("more")]), "damaged", /after the end/);
  // GNU tar fills its last block up with zeros. That is not damage.
  assert.deepEqual(Object.keys(await read(Buffer.concat([b, Buffer.alloc(8192)]))), ["a", "b"]);
});

test("a name or a size that the format cannot hold is refused when it is written, not found damaged later", () => {
  assert.throws(() => tarHeader("big", 8 * 1024 ** 3, AT), /too large/);
  assert.throws(() => tarHeader("a\0b", 1, AT), /name/);
});
