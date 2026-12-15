import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { crc32, listZip, readZipEntry, writeZip, ZipError, ZipWriter } from "../src/lib/skills/zip";
import { deflateRaw, inflateRaw } from "../src/lib/skills/zipNode";

/*
  The .zip reader is the one place where a file from a stranger is unpacked on the server.
  >>> WHY these tests build hostile archives by hand: the dangerous cases are exactly the ones no
  honest tool writes — so each one is made by taking a good archive and changing the bytes that
  matter (a flag, a mode, an offset), and the reader must refuse it by name.
*/

const LIMITS = { maxEntries: 100 };
const enc = (s: string) => new TextEncoder().encode(s);
const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
/** Where the end record and the file list start. */
function layout(zip: Uint8Array): { end: number; cd: number } {
  const end = zip.length - 22;
  return { end, cd: dv(zip).getUint32(end + 16, true) };
}
/** Offset of the n-th central directory header. */
function centralAt(zip: Uint8Array, n: number): number {
  let at = layout(zip).cd;
  for (let i = 0; i < n; i++) at += 46 + dv(zip).getUint16(at + 28, true) + dv(zip).getUint16(at + 30, true) + dv(zip).getUint16(at + 32, true);
  return at;
}
const good = () => writeZip([
  { name: "SKILL.md", data: enc("---\nname: demo\n---\n# Demo\n") },
  { name: "references/guide.md", data: enc("guide ".repeat(2000)) },
  { name: "assets/blob.bin", data: randomBytes(5000) },
], deflateRaw);
const refuses = (zip: Uint8Array, pattern: RegExp, limits = LIMITS) =>
  assert.throws(() => listZip(zip, limits).map((e) => readZipEntry(zip, e, inflateRaw)), (err) => err instanceof ZipError && pattern.test(err.message), String(pattern));

test("zip: crc32 matches the known value", () => {
  assert.equal(crc32(enc("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test("zip: what the writer writes, the reader reads back — stored and deflated, empty, unicode, folders skipped", () => {
  const files = [
    { name: "SKILL.md", data: enc("---\nname: demo\n---\n") },
    { name: "empty.txt", data: new Uint8Array(0) },
    { name: "références/日本語 guide.md", data: enc("x".repeat(10_000)) },
    { name: "assets/", data: new Uint8Array(0) },
    { name: "assets/random.bin", data: new Uint8Array(randomBytes(4096)) },
  ];
  for (const deflate of [undefined, deflateRaw]) {
    const zip = writeZip(files, deflate);
    const entries = listZip(zip, LIMITS);
    assert.deepEqual(entries.map((e) => e.name), ["SKILL.md", "empty.txt", "références/日本語 guide.md", "assets/random.bin"], "the folder entry is left out");
    for (const e of entries) {
      const want = files.find((f) => f.name === e.name)!.data;
      assert.deepEqual(Buffer.from(readZipEntry(zip, e, inflateRaw)), Buffer.from(want), e.name);
    }
    const big = entries.find((e) => e.name.endsWith("guide.md"))!;
    assert.equal(big.method, deflate ? 8 : 0, "text is deflated when a deflate function is given");
    assert.equal(entries.find((e) => e.name === "assets/random.bin")!.method, 0, "bytes that do not shrink are stored");
  }
  assert.deepEqual(writeZip(files, deflateRaw), writeZip(files, deflateRaw), "the same files give the same bytes");
});

test("zip: the piece-by-piece writer gives the same archive as the whole-file one", () => {
  const w = new ZipWriter(deflateRaw);
  const parts = [w.add("a.txt", enc("aaa")), w.add("b/c.txt", enc("c".repeat(500))), w.finish()];
  assert.deepEqual(Buffer.concat(parts), Buffer.from(writeZip([{ name: "a.txt", data: enc("aaa") }, { name: "b/c.txt", data: enc("c".repeat(500)) }], deflateRaw)));
  assert.throws(() => w.add("a.txt", enc("again")), /listed twice/);
});

test("zip: refuses what is not a .zip, is cut short, or has data after its end", () => {
  refuses(enc("hello"), /not a \.zip/);
  refuses(new Uint8Array(randomBytes(500)), /not a \.zip/);
  const zip = good();
  refuses(zip.subarray(0, zip.length - 5), /not a \.zip/);
  refuses(Buffer.concat([zip, enc("trailing")]), /not a \.zip/);
  refuses(zip.subarray(40), /damaged/);
});

test("zip: refuses a password, ZIP64, an unknown compression method and a split archive", () => {
  let zip = good();
  dv(zip).setUint16(centralAt(zip, 1) + 8, 0x0801, true);
  refuses(zip, /password-protected/);
  zip = good();
  dv(zip).setUint32(centralAt(zip, 1) + 24, 0xffffffff, true);
  refuses(zip, /ZIP64/);
  zip = good();
  dv(zip).setUint16(layout(zip).end + 10, 0xffff, true);
  refuses(zip, /ZIP64/);
  zip = good();
  dv(zip).setUint16(centralAt(zip, 1) + 10, 12, true);
  refuses(zip, /compression method/);
  zip = good();
  dv(zip).setUint16(layout(zip).end + 4, 1, true);
  refuses(zip, /split over several files/);
});

test("zip: refuses a symbolic link, an absolute path, a climbing path and a backslash path", () => {
  let zip = good();
  const at = centralAt(zip, 2);
  dv(zip).setUint16(at + 4, (3 << 8) | 20, true);               // made on unix…
  dv(zip).setUint32(at + 38, (0o120777 << 16) >>> 0, true);     // …as a symbolic link
  refuses(zip, /symbolic link/);
  refuses(writeZip([{ name: "/etc/passwd", data: enc("x") }]), /absolute path/);
  refuses(writeZip([{ name: "C:/Windows/x", data: enc("x") }]), /absolute path/);
  refuses(writeZip([{ name: "a/../../b", data: enc("x") }]), /climbs out/);
  refuses(writeZip([{ name: "a\\b.txt", data: enc("x") }]), /uses \\ between folders/);
  refuses(writeZip([{ name: "a\nb.txt", data: enc("x") }]), /control character/);
  zip = writeZip([{ name: "ab.txt", data: enc("x") }]);
  zip[centralAt(zip, 0) + 46] = 0xff;                           // not UTF-8 any more
  refuses(zip, /not valid UTF-8/);
});

test("zip: refuses a name listed twice and two files that share the same data", () => {
  let zip = writeZip([{ name: "a.txt", data: enc("one") }, { name: "b.txt", data: enc("two") }]);
  zip[centralAt(zip, 1) + 46] = "a".charCodeAt(0);
  refuses(zip, /twice/);
  // The overlapping-files bomb: the second entry points at the first one's bytes.
  zip = writeZip([{ name: "a.txt", data: enc("x".repeat(3000)) }, { name: "b.txt", data: enc("x".repeat(3000)) }], deflateRaw);
  dv(zip).setUint32(centralAt(zip, 1) + 42, 0, true);
  refuses(zip, /share the same data/);
});

test("zip: refuses a file that is damaged, or larger or smaller than the list says", () => {
  let zip = writeZip([{ name: "a.txt", data: enc("stored bytes") }]);
  zip[30 + "a.txt".length + 2] ^= 0xff;
  refuses(zip, /checksum mismatch/);
  // A deflated megabyte that the list says is 100 bytes: inflating stops at the declared size.
  zip = writeZip([{ name: "bomb.txt", data: enc("0".repeat(1_000_000)) }], deflateRaw);
  dv(zip).setUint32(centralAt(zip, 0) + 24, 100, true);
  refuses(zip, /larger than it says/);
  zip = writeZip([{ name: "short.txt", data: enc("0".repeat(1000)) }], deflateRaw);
  dv(zip).setUint32(centralAt(zip, 0) + 24, 5000, true);
  refuses(zip, /not the size it says/);
  zip = writeZip([{ name: "a.txt", data: enc("stored") }]);
  dv(zip).setUint32(centralAt(zip, 0) + 24, 3, true);
  refuses(zip, /two sizes differ/);
});

test("zip: refuses more entries than the limit, and a file that runs past the data", () => {
  const many = writeZip(Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.txt`, data: enc("x") })));
  refuses(many, /at most 10 are read/, { maxEntries: 10 });
  assert.equal(listZip(many, { maxEntries: 12 }).length, 12);
  const zip = writeZip([{ name: "a.txt", data: enc("abc") }]);
  dv(zip).setUint32(centralAt(zip, 0) + 20, 5000, true);
  dv(zip).setUint32(centralAt(zip, 0) + 24, 5000, true);
  refuses(zip, /runs past the end/);
});
