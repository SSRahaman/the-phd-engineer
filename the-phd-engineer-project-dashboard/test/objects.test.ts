import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readdir, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { Storage } from "@google-cloud/storage";
import { PassThroughClient } from "google-auth-library";
import { LIMIT_MS } from "../src/components/board/api";
import { resetConfigCache } from "../src/lib/config";
import { imageKey } from "../src/lib/docs/projectSync";
import { BUCKET_LAYOUT, ensureBucketLayout } from "../src/lib/store/bucketLayout";
import { FsObjectStore } from "../src/lib/store/fsObjects";
import { GcsObjectStore, MAX_OBJECT_BYTES, makeGcsObjectStore } from "../src/lib/store/gcsObjects";
import { TRY_FOR_MS, Turns } from "../src/lib/store/inTurn";
import { assertSignable, cleanByteRange, cleanExpiry, cleanObjectKey, cleanObjectPrefix, SIGNED_GET_PREFIX, SIGNED_PUT_PREFIX } from "../src/lib/store/objectKey";
import { makeS3ObjectStore, S3ObjectStore } from "../src/lib/store/s3Objects";
import type { ObjectStore } from "../src/lib/store/types";
import { startFakeGcs } from "./fakeGcs";
import { startFakeS3 } from "./fakeS3";

/*
  The ObjectStore CONFORMANCE suite — one set of assertions for the filesystem adapter (a temp
  folder), the Cloud Storage adapter (fake-gcs-server, with and without a key prefix) and the S3
  adapter (the in-process stand-in in test/fakeS3.ts, with and without a key prefix).

  >>> WHY one suite: a key must name the same object on a laptop and in the cloud, a listing must
  come back in the same order, and a hostile key ("../../etc/passwd") must be neutralised the
  same way — otherwise a workspace copied between the two backends silently loses files.

  Run it:   STORAGE_EMULATOR_HOST=http://127.0.0.1:4443 node … --test test/objects.test.ts
  Without the variable the Cloud Storage half is SKIPPED — `npm test` needs no emulator. Only its walk
  over a folder (`listAfter`) runs everywhere, against test/fakeGcs.ts.
  The S3 half always runs: its stand-in is a file of this repository, not a download.
*/

interface Made {
  store: ObjectStore;
  /** The content type the backend recorded, or null when the backend keeps none (the filesystem). */
  contentTypeOf: ((key: string) => Promise<string | undefined>) | null;
  /**
   * True when the storage underneath treats two spellings of one name as the same name — a Mac's
   * disk ("Logo.png" = "logo.png", "é" = "e" + accent). Measured, never assumed: see `foldsNames`.
   */
  foldsNames?: boolean;
  close(): Promise<void>;
}

/**
 * Does the disk under `dir` fold names? Writes two probe files and asks for each under its other
 * spelling. On a Mac's default disk both answer yes; on Linux both answer no.
 */
async function foldsNames(base: string): Promise<boolean> {
  const dir = await mkdtemp(path.join(base, "phd-fold-"));
  try {
    await writeFile(path.join(dir, "Case"), "x");
    await writeFile(path.join(dir, "\u00e9"), "x");
    const there = async (name: string) => (await stat(path.join(dir, name)).catch(() => null)) !== null;
    return (await there("case")) || (await there("e\u0301"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
interface Harness {
  name: string;
  skip?: string;
  /** How long to wait so that "later" is visible in the backend's timestamps. S3 reports whole seconds. Default 40 ms. */
  tickMs?: number;
  /** True when the backend can make signed URLs here (the test then uses them, instead of expecting null). */
  signs?: boolean;
  make(): Promise<Made>;
}

const text = async (store: ObjectStore, key: string) => (await store.get(key))?.toString("utf8") ?? null;
const keys = async (store: ObjectStore, prefix: string, limit?: number) => (await store.list(prefix, limit)).map((o) => o.key);
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Everything a stream holds, or null when there was no stream. */
const drain = async (s: Readable | null): Promise<Buffer | null> => (s === null ? null : Buffer.concat(await s.toArray()));
/** `bytes` as a stream of `chunk`-sized pieces — a body that arrives in parts, as an upload does. */
const inChunks = (bytes: Buffer, chunk: number): Readable =>
  Readable.from((function* () { for (let at = 0; at < bytes.length; at += chunk) yield bytes.subarray(at, at + chunk); })());

const runner = (h: Harness) => (name: string, fn: (m: Made) => Promise<void>) =>
  test(`${h.name}: ${name}`, { skip: h.skip }, async () => {
    const made = await h.make();
    try { await fn(made); } finally { await made.close(); }
  });

function objectConformance(h: Harness): void {
  const t = runner(h);
  walkConformance(h);

  t("put / get / delete round-trip; a missing key is null; delete is idempotent", async ({ store }) => {
    assert.equal(await store.get("rich/missing.txt"), null);
    await store.put("rich/a.txt", "héllo wörld");
    assert.equal(await text(store, "rich/a.txt"), "héllo wörld");
    await store.put("rich/a.txt", Buffer.from("replaced"));
    assert.equal(await text(store, "rich/a.txt"), "replaced", "put overwrites");
    await store.put("rich/u8.bin", new Uint8Array([1, 2, 3]));
    assert.deepEqual([...(await store.get("rich/u8.bin"))!], [1, 2, 3]);
    await store.delete("rich/a.txt");
    await store.delete("rich/a.txt");
    await store.delete("never/existed");
    assert.equal(await store.get("rich/a.txt"), null);
    assert.deepEqual(await keys(store, ""), ["rich/u8.bin"]);
  });

  t("bytes are stored exactly: every byte value, a 300 KB random blob, a zero-byte object", async ({ store }) => {
    const every = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256));
    const blob = randomBytes(300_000);
    await store.put("bin/every", every);
    await store.put("bin/blob", blob);
    await store.put("bin/empty", Buffer.alloc(0));
    await store.put("bin/empty-string", "");
    assert.ok(every.equals((await store.get("bin/every"))!));
    assert.ok(blob.equals((await store.get("bin/blob"))!));
    const empty = await store.get("bin/empty");
    assert.ok(Buffer.isBuffer(empty) && empty.length === 0, "a zero-byte object exists — it is not null");
    assert.equal((await store.get("bin/empty-string"))?.length, 0);
    assert.deepEqual((await store.list("bin/")).map((o) => [o.key, o.size]), [["bin/blob", 300_000], ["bin/empty", 0], ["bin/empty-string", 0], ["bin/every", 512]]);
  });

  t("change: every one of many at the same moment counts, and one that gives up writes nothing (#card1655)", async ({ store, contentTypeOf }) => {
    const key = "gcp-docs/_index.json", add = (n: number) => store.change(key, (now) => JSON.stringify([...(JSON.parse(now?.toString() ?? "[]") as number[]), n]), "application/json");
    const all = Array.from({ length: 12 }, (_, n) => n);
    await Promise.all(all.map(add));
    assert.deepEqual((JSON.parse((await text(store, key))!) as number[]).sort((a, b) => a - b), all);
    if (contentTypeOf) assert.equal(await contentTypeOf(key), "application/json");
    const before = (await text(store, key))!, refused = store.change(key, () => { throw new Error("somebody saved another text"); });
    const after = add(12);
    await assert.rejects(refused, /^Error: somebody saved another text$/, "the caller's own words, not the storage's");
    await after;
    assert.deepEqual(JSON.parse((await text(store, key))!), [...(JSON.parse(before) as number[]), 12], "and the next one in the row is not held up");
    await assert.rejects(store.change("gcp-docs/new.json", () => { throw new Error("no"); }));
    assert.equal(await store.get("gcp-docs/new.json"), null);
  });

  t("content type is recorded where the backend keeps one", async ({ store, contentTypeOf }) => {
    await store.put("assets/p/logo.svg", "<svg/>", "image/svg+xml");
    await store.put("assets/p/data.json", "{}", "application/json");
    await store.put("assets/p/untyped", "x");
    assert.equal(await text(store, "assets/p/logo.svg"), "<svg/>");
    if (!contentTypeOf) return;
    assert.equal(await contentTypeOf("assets/p/logo.svg"), "image/svg+xml");
    assert.equal(await contentTypeOf("assets/p/data.json"), "application/json");
    assert.equal(await contentTypeOf("assets/p/untyped"), "application/octet-stream");
  });

  t("keys with spaces, unicode, punctuation and deep folders", async ({ store }) => {
    const names = ["rich/My File (1).png", "assets/proj/深い/ファイル 😀.txt", "a/b/c/d/e/f/g.bin", "odd/100% #1 ?&=+;@,'~!.txt", "odd/é"];
    for (const k of names) await store.put(k, `body of ${k}`);
    for (const k of names) assert.equal(await text(store, k), `body of ${k}`, k);
    assert.deepEqual(await keys(store, ""), ["a/b/c/d/e/f/g.bin", "assets/proj/深い/ファイル 😀.txt", "odd/100% #1 ?&=+;@,'~!.txt", "odd/é", "rich/My File (1).png"]);
    await store.delete("assets/proj/深い/ファイル 😀.txt");
    assert.equal(await store.get("assets/proj/深い/ファイル 😀.txt"), null);
  });

  t("two keys that differ only in letter case or in how an accent is typed: two objects, or a refusal — never one silently replacing the other", async ({ store, foldsNames: folds }) => {
    // "é" as one character (U+00E9) and as "e" + a combining accent (U+0301); a file and a folder in two cases
    const pairs: Array<[first: string, second: string]> = [
      ["odd/\u00e9", "odd/e\u0301"],
      ["assets/p/Logo.png", "assets/p/logo.png"],
      ["assets/q/Icons/a.svg", "assets/q/icons/b.svg"],   // the clash is in a FOLDER's name
    ];
    for (const [first, second] of pairs) {
      await store.put(first, `body of ${first}`);
      if (folds) {
        await assert.rejects(() => store.put(second, "would replace it"), (err: Error & { status?: number }) => {
          assert.equal(err.status, 409);
          assert.match(err.message, /same name/);
          return true;
        }, `${JSON.stringify(second)} is refused on a disk that folds names`);
        await assert.rejects(() => store.putStream(second, Readable.from([Buffer.from("x")])), /same name/);
        await assert.rejects(() => store.copy(first, second), /same name/);
        await store.delete(second);   // names no object of its own on this disk: it must not delete the other one
        assert.equal(await text(store, first), `body of ${first}`, "the object stored first is untouched");
      } else {
        await store.put(second, `body of ${second}`);
        assert.equal(await text(store, first), `body of ${first}`);
        assert.equal(await text(store, second), `body of ${second}`);
        await store.delete(second);
        assert.equal(await text(store, first), `body of ${first}`, "deleting one leaves the other");
      }
    }
    assert.deepEqual(await keys(store, ""), ["assets/p/Logo.png", "assets/q/Icons/a.svg", "odd/\u00e9"]);
  });

  t("traversal and absolute keys are neutralised — to the same key on every backend", async ({ store }) => {
    const cases: Array<[raw: string, cleaned: string]> = [
      ["../../etc/passwd", "etc/passwd"],
      ["/abs", "abs"],
      ["a\\..\\b", "a/b"],
      ["a/./b//c", "a/b/c"],
      ["..\\..\\secret.txt", "secret.txt"],
      ["C:\\Users\\me\\x.txt", "Users/me/x.txt"],
      ["c:/windows/system32", "windows/system32"],
      ["////deep///er/", "deep/er"],
      ["nul/\0byte", "nul/byte"],
      ["./../.././dots/..", "dots"],
    ];
    // one at a time: on disk "a/b" cannot be an object while "a/b/c" exists (a file is not a folder)
    for (const [raw, cleaned] of cases) {
      assert.equal(cleanObjectKey(raw), cleaned);
      await store.put(raw, `via ${cleaned}`);
      assert.deepEqual(await keys(store, ""), [cleaned], `${JSON.stringify(raw)} → exactly the cleaned key exists, nothing anywhere else`);
      assert.equal(await text(store, cleaned), `via ${cleaned}`);
      assert.equal(await text(store, raw), `via ${cleaned}`, "the raw and the cleaned key are the same object");
      await store.delete(raw);
      assert.deepEqual(await keys(store, ""), []);
    }
    await store.put("../../etc/passwd", "x");
    await store.put("a\\b\\c", "x");
    await store.put("a/d", "x");
    assert.deepEqual(await keys(store, "../../etc/"), ["etc/passwd"], "a listing prefix is cleaned the same way");
    assert.deepEqual(await keys(store, "/a\\"), ["a/b/c", "a/d"]);
    assert.deepEqual(await keys(store, "..\\a/./b"), ["a/b/c"]);
    await store.delete("/../a/b/../c/..");   // cleans to "a/b/c" — "." and ".." are dropped, never resolved
    assert.deepEqual(await keys(store, "a/"), ["a/d"]);
    for (const empty of ["", "/", "..", "./..", "\\", "\0"]) {
      await assert.rejects(() => store.put(empty, "x"), /empty object key/, JSON.stringify(empty));
      assert.equal(await store.get(empty), null);
      await store.delete(empty);
    }
  });

  t("list: prefix semantics, key order, sizes and timestamps", async ({ store }) => {
    const started = Date.now();
    for (const k of ["rich/a.png", "rich/sub/b.png", "rich/sub/deep/c.png", "rich.txt", "richard.txt", "ri", "other/x", "u/z", "u/é", "u/中", "u/｡", "u/😀"]) await store.put(k, k);
    // "." (2E) < "/" (2F) < "a" (61): a bucket lists whole keys in code-point order, and so must a folder tree
    assert.deepEqual(await keys(store, "ri"), ["ri", "rich.txt", "rich/a.png", "rich/sub/b.png", "rich/sub/deep/c.png", "richard.txt"]);
    assert.deepEqual(await keys(store, "rich"), ["rich.txt", "rich/a.png", "rich/sub/b.png", "rich/sub/deep/c.png", "richard.txt"]);
    assert.deepEqual(await keys(store, "rich/"), ["rich/a.png", "rich/sub/b.png", "rich/sub/deep/c.png"]);
    assert.deepEqual(await keys(store, "rich/s"), ["rich/sub/b.png", "rich/sub/deep/c.png"]);
    assert.deepEqual(await keys(store, "rich/sub/"), ["rich/sub/b.png", "rich/sub/deep/c.png"]);
    assert.deepEqual(await keys(store, "/rich/sub/deep/"), ["rich/sub/deep/c.png"]);
    assert.deepEqual(await keys(store, "u/"), ["u/z", "u/é", "u/中", "u/｡", "u/😀"], "code-point order, not UTF-16 order");
    assert.deepEqual(await keys(store, ""), ["other/x", "ri", "rich.txt", "rich/a.png", "rich/sub/b.png", "rich/sub/deep/c.png", "richard.txt", "u/z", "u/é", "u/中", "u/｡", "u/😀"]);
    assert.deepEqual(await keys(store, "missing/"), [], "a prefix nothing is stored under");
    assert.deepEqual(await keys(store, "rich/a.png/"), [], "an object is not a folder");
    assert.deepEqual(await keys(store, "zzz"), []);
    const [a] = await store.list("rich/a");
    assert.equal(a.size, "rich/a.png".length);
    assert.equal(new Date(a.updatedAt).toISOString(), a.updatedAt, "updatedAt is ISO-8601");
    assert.ok(Math.abs(Date.parse(a.updatedAt) - started) < 60_000);
  });

  t("list: the limit cuts in key order, across folders", async ({ store }) => {
    const names = Array.from({ length: 25 }, (_, i) => `many/k${String(i).padStart(2, "0")}`);
    for (const k of [...names].reverse()) await store.put(k, "x");
    await store.put("many/sub/inner", "x");
    await store.put("many.txt", "x");
    await store.put("aaa", "x");
    assert.deepEqual(await keys(store, "many/"), [...names, "many/sub/inner"]);
    assert.deepEqual(await keys(store, "many/", 10), names.slice(0, 10));
    assert.deepEqual(await keys(store, "many/", 1), ["many/k00"]);
    assert.deepEqual(await keys(store, "many/", 26), [...names, "many/sub/inner"]);
    assert.deepEqual(await keys(store, "", 3), ["aaa", "many.txt", "many/k00"]);
    assert.deepEqual(await keys(store, "many", 2), ["many.txt", "many/k00"]);
  });

  /* ── objects that are never held whole (the skills library's files) ── */

  t("stat: size and time without the bytes; null for a missing key and for a folder", async ({ store }) => {
    assert.equal(await store.stat("big/missing"), null);
    await store.put("big/a.bin", Buffer.alloc(1234, 7));
    await store.put("big/empty", "");
    const st = await store.stat("big/a.bin");
    assert.equal(st?.size, 1234);
    assert.ok(Math.abs(Date.parse(st!.updatedAt) - Date.now()) < 60_000, "updatedAt is an ISO time, about now");
    assert.equal((await store.stat("big/empty"))?.size, 0, "a zero-byte object exists");
    assert.equal(await store.stat("big"), null, "a folder is not an object");
    assert.equal(await store.stat("big/"), null);
    assert.equal(await store.stat("../.."), null, "a key that names nothing names no object");
  });

  t("touch: the object looks just changed and its bytes are the same; a missing key is false", async ({ store }) => {
    await store.put("skills/blobs/ab/touched", "the same bytes");
    const before = (await store.stat("skills/blobs/ab/touched"))!;
    await pause(h.tickMs ?? 40);
    assert.equal(await store.touch("skills/blobs/ab/touched"), true);
    const after = (await store.stat("skills/blobs/ab/touched"))!;
    assert.ok(Date.parse(after.updatedAt) > Date.parse(before.updatedAt), `${after.updatedAt} is later than ${before.updatedAt}`);
    assert.equal(after.size, before.size);
    assert.equal(await text(store, "skills/blobs/ab/touched"), "the same bytes");
    assert.equal(await store.touch("skills/blobs/ab/never-stored"), false);
    assert.equal(await store.touch("skills/blobs/ab"), false, "a folder is not an object");
    assert.equal(await store.stat("skills/blobs/ab/never-stored"), null, "touching a missing key creates nothing");
  });

  t("deleteIfOlder: removes only an object whose last change is before the given moment", async ({ store }) => {
    const key = "skills/blobs/cd/aging";
    const longAgo = new Date(Date.now() - 3_600_000).toISOString();
    await store.put(key, "kept, then removed");
    // Changed after the moment given: it stays, bytes and all.
    assert.equal(await store.deleteIfOlder(key, longAgo), false);
    assert.equal(await text(store, key), "kept, then removed");
    // Changed before it: gone.
    await pause(h.tickMs ?? 40);
    assert.equal(await store.deleteIfOlder(key, new Date().toISOString()), true);
    assert.equal(await store.get(key), null);
    assert.equal(await store.stat(key), null);
    // Nothing there: false, twice, and nothing appears.
    assert.equal(await store.deleteIfOlder(key, new Date().toISOString()), false);
    assert.equal(await store.deleteIfOlder("skills/blobs/cd/never-stored", new Date().toISOString()), false);
    assert.deepEqual(await keys(store, "skills/"), []);
    await assert.rejects(() => store.deleteIfOlder(key, "last week"), /not a date/);
  });

  t("deleteIfOlder: a touch, or a new put, after the given moment keeps the object", async ({ store }) => {
    await store.put("skills/blobs/ef/reused", "needed again");
    await store.put("skills/blobs/ef/replaced", "old");
    await pause(h.tickMs ?? 40);
    const moment = new Date().toISOString();
    await pause(h.tickMs ?? 40);
    assert.equal(await store.touch("skills/blobs/ef/reused"), true);
    await store.put("skills/blobs/ef/replaced", "new");
    assert.equal(await store.deleteIfOlder("skills/blobs/ef/reused", moment), false);
    assert.equal(await store.deleteIfOlder("skills/blobs/ef/replaced", moment), false);
    assert.equal(await text(store, "skills/blobs/ef/reused"), "needed again");
    assert.equal(await text(store, "skills/blobs/ef/replaced"), "new");
    assert.deepEqual(await keys(store, "skills/blobs/ef/"), ["skills/blobs/ef/replaced", "skills/blobs/ef/reused"], "nothing was left beside them");
  });

  t("getRange: inclusive bytes, clipped at the end, empty past the end, null when missing", async ({ store }) => {
    await store.put("big/digits", "0123456789");
    await store.put("big/empty", "");
    const range = async (key: string, a: number, b: number) => (await store.getRange(key, a, b))?.toString("latin1") ?? null;
    assert.equal(await range("big/digits", 2, 5), "2345");
    assert.equal(await range("big/digits", 0, 0), "0");
    assert.equal(await range("big/digits", 9, 9), "9");
    assert.equal(await range("big/digits", 0, 9), "0123456789");
    assert.equal(await range("big/digits", 7, 1000), "789", "a range past the end is clipped");
    assert.equal(await range("big/digits", 10, 20), "", "a range that starts past the end is empty — not null");
    assert.equal(await range("big/empty", 0, 10), "", "an empty object has no bytes — it still exists");
    assert.equal(await range("big/missing", 0, 10), null);
    for (const [a, b] of [[5, 2], [-1, 3], [0.5, 3], [0, Number.NaN], [0, Number.POSITIVE_INFINITY]]) {
      await assert.rejects(() => store.getRange("big/digits", a, b), RangeError, `${a}..${b} is not a range`);
    }
  });

  t("openRead: the whole object or one range of it, as a stream; null when missing", async ({ store }) => {
    const blob = randomBytes(200_000);
    await store.put("big/blob", blob);
    await store.put("big/empty", "");
    assert.ok(blob.equals((await drain(await store.openRead("big/blob")))!));
    assert.ok(blob.subarray(1000, 5001).equals((await drain(await store.openRead("big/blob", { start: 1000, end: 5000 })))!));
    assert.ok(blob.subarray(199_990).equals((await drain(await store.openRead("big/blob", { start: 199_990, end: 999_999 })))!), "clipped at the end");
    assert.equal((await drain(await store.openRead("big/blob", { start: 200_000, end: 200_010 })))?.length, 0, "past the end: an empty stream");
    assert.equal((await drain(await store.openRead("big/empty")))?.length, 0);
    assert.equal(await store.openRead("big/missing"), null);
    assert.equal(await store.openRead("big/missing", { start: 0, end: 5 }), null);
    await assert.rejects(() => store.openRead("big/blob", { start: 9, end: 2 }), RangeError);
  });

  t("putStream: stores a body that arrives in pieces, resolves its size, and overwrites", async ({ store, contentTypeOf }) => {
    const blob = randomBytes(3 * 1024 * 1024 + 17);
    assert.deepEqual(await store.putStream("up/blob", inChunks(blob, 64 * 1024), "application/zip"), { size: blob.length });
    assert.ok(blob.equals((await store.get("up/blob"))!));
    assert.equal((await store.stat("up/blob"))?.size, blob.length);
    if (contentTypeOf) assert.equal(await contentTypeOf("up/blob"), "application/zip");
    assert.deepEqual(await store.putStream("up/blob", Readable.from([Buffer.from("small")])), { size: 5 });
    assert.equal(await text(store, "up/blob"), "small", "putStream overwrites");
    if (contentTypeOf) assert.equal(await contentTypeOf("up/blob"), "application/octet-stream", "no type given — the generic one");
    assert.deepEqual(await store.putStream("up/none", Readable.from([])), { size: 0 });
    assert.equal((await store.get("up/none"))?.length, 0, "an empty stream is a zero-byte object");
    assert.deepEqual(await store.putStream("up/deep/er/key.bin", Readable.from(["text ", "chunks"])), { size: 11 });
    assert.equal(await text(store, "up/deep/er/key.bin"), "text chunks");
    assert.deepEqual(await keys(store, "up/"), ["up/blob", "up/deep/er/key.bin", "up/none"]);
  });

  t("put: who reads meanwhile gets the old bytes or the new ones, never a part (#card1351)", async ({ store }) => {
    const old = Buffer.alloc(2_000_000, "old "), next = Buffer.alloc(2_000_000, "new ");
    await store.put("up/doc", old);
    let writing = true;
    const writes = (async () => { for (let i = 0; i < 6; i++) await store.put("up/doc", i % 2 ? old : next); })().finally(() => { writing = false; });
    const parts: (number | undefined)[] = [];
    while (writing) {
      const got = await store.get("up/doc");
      if (!got?.equals(old) && !got?.equals(next)) parts.push(got?.length);
    }
    await writes;
    assert.deepEqual(parts, []);
    assert.deepEqual(await keys(store, "up/"), ["up/doc"], "and nothing is left next to it");
  });

  t("putStream: a body that fails stores nothing, leaves nothing behind, and rejects with the body's own error", async ({ store }) => {
    await store.put("up/keep", "the old bytes");
    const boom = new Error("this upload is larger than it said");
    const failing = () => Readable.from((async function* () { yield Buffer.alloc(100_000, 1); yield Buffer.alloc(100_000, 2); throw boom; })());
    await assert.rejects(() => store.putStream("up/new", failing()), (err) => err === boom);
    await assert.rejects(() => store.putStream("up/keep", failing()), (err) => err === boom);
    assert.equal(await store.get("up/new"), null, "nothing half-written under the key");
    assert.equal(await text(store, "up/keep"), "the old bytes", "a failed overwrite leaves the old object whole");
    assert.deepEqual(await keys(store, "up/"), ["up/keep"], "and no temporary file is left next to it");
  });

  t("copy: a second object with the same bytes; a missing source throws", async ({ store }) => {
    const blob = randomBytes(50_000);
    await store.put("cp/src", blob);
    await store.put("cp/old", "to be replaced");
    await store.copy("cp/src", "cp/dst/deep/copy");
    await store.copy("cp/src", "cp/old");
    assert.ok(blob.equals((await store.get("cp/dst/deep/copy"))!));
    assert.ok(blob.equals((await store.get("cp/old"))!), "copy replaces the target");
    assert.ok(blob.equals((await store.get("cp/src"))!), "the source stays");
    await assert.rejects(() => store.copy("cp/missing", "cp/never"), /"cp\/missing" does not exist/);
    assert.equal(await store.get("cp/never"), null);
    assert.deepEqual(await keys(store, "cp/"), ["cp/dst/deep/copy", "cp/old", "cp/src"]);
  });

  t("compose: joins the parts in the order given, then deletes them", async ({ store, contentTypeOf }) => {
    await store.put("st/u1/p2", "cc");
    await store.put("st/u1/p0", "aaaa");
    await store.put("st/u1/p1", "b");
    await store.compose(["st/u1/p0", "st/u1/p1", "st/u1/p2"], "st/u1/whole", "application/zip");
    assert.equal(await text(store, "st/u1/whole"), "aaaabcc");
    assert.deepEqual(await keys(store, "st/"), ["st/u1/whole"], "the parts are gone");
    if (contentTypeOf) assert.equal(await contentTypeOf("st/u1/whole"), "application/zip");
    await store.put("st/u2/only", "one part");
    await store.compose(["st/u2/only"], "st/u2/whole");
    assert.equal(await text(store, "st/u2/whole"), "one part");
    assert.deepEqual(await keys(store, "st/u2/"), ["st/u2/whole"]);
    await assert.rejects(() => store.compose([], "st/u3/whole"), /at least one part/);
  });

  t("compose: 70 parts — more than one Cloud Storage call can join — come out in order", async ({ store }) => {
    const parts: string[] = [];
    const chunks: Buffer[] = [];
    for (let i = 0; i < 70; i++) {
      const key = `st/many/p${String(i).padStart(3, "0")}`;
      const bytes = Buffer.concat([Buffer.from(`<${i}>`), randomBytes(i % 7)]);
      await store.put(key, bytes);
      parts.push(key);
      chunks.push(bytes);
    }
    await store.compose(parts, "st/many/whole");
    assert.ok(Buffer.concat(chunks).equals((await store.get("st/many/whole"))!));
    assert.deepEqual(await keys(store, "st/many/"), ["st/many/whole"]);
  });

  t("compose: a missing part throws, joins nothing, and keeps the parts that exist", async ({ store }) => {
    await store.put("st/u4/p0", "aaaa");
    await store.put("st/u4/p2", "cc");
    await assert.rejects(() => store.compose(["st/u4/p0", "st/u4/p1", "st/u4/p2"], "st/u4/whole"), /does not exist/);
    assert.equal(await store.get("st/u4/whole"), null, "never half a file under the name of the whole one");
    assert.deepEqual(await keys(store, "st/u4/"), ["st/u4/p0", "st/u4/p2"]);
  });

  t("signed URLs: null where nothing can sign, working where something can, and never for a key outside the two allowed prefixes", async ({ store }) => {
    const put = { size: 5, contentType: "application/octet-stream", expiresSec: 1800 };
    const blobKey = `skills/blobs/ab/${"ab".repeat(32)}`;
    if (h.signs) {
      // The URL is used by something that has no access key at all — here a bare fetch, in life a browser.
      const up = await store.signedPutUrl("skills/staging/u1/p0", put);
      assert.ok(up, "a store that can sign hands out an upload URL");
      assert.equal((await fetch(up.url, { method: "PUT", headers: up.headers, body: "12345" })).status, 200);
      assert.equal(await text(store, "skills/staging/u1/p0"), "12345");
      await store.put(blobKey, "# a skill");
      const down = await store.signedGetUrl(blobKey, { expiresSec: 300, filename: "SKILL.md" });
      assert.ok(down, "and a download URL");
      const res = await fetch(down);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), "# a skill");
      assert.equal(res.headers.get("content-disposition"), 'attachment; filename="SKILL.md"', "a stored file is downloaded, never shown");
      await store.delete("skills/staging/u1/p0");
      await store.delete(blobKey);
    } else {
      // Neither the filesystem nor the Cloud Storage emulator can sign — the caller falls back to sending bytes through the app.
      assert.equal(await store.signedPutUrl("skills/staging/u1/p0", put), null);
      assert.equal(await store.signedGetUrl(blobKey, { expiresSec: 300, filename: "SKILL.md" }), null);
    }
    for (const key of ["drive/report.pdf", "skills/blobs/ab/abcd", "skills/manifests/x.json", "skills/staging/", "skills/stagingx/u1/p0", "../skills/staging"]) {
      await assert.rejects(() => store.signedPutUrl(key, put), /only made for a key under skills\/staging\//, key);
    }
    for (const key of ["drive/report.pdf", "skills/staging/u1/p0", "skills/manifests/x.json", "claude/files/x", "skills/blobs/"]) {
      await assert.rejects(() => store.signedGetUrl(key, { expiresSec: 300 }), /only made for a key under skills\/blobs\//, key);
    }
    await assert.rejects(() => store.signedPutUrl("skills/staging/u1/p0", { ...put, size: -1 }), RangeError);
    await assert.rejects(() => store.signedPutUrl("skills/staging/u1/p0", { ...put, size: 1.5 }), RangeError);
    await assert.rejects(() => store.signedPutUrl("skills/staging/u1/p0", { ...put, expiresSec: 0 }), RangeError);
    await assert.rejects(() => store.signedGetUrl("skills/blobs/ab/abcd", { expiresSec: 8 * 24 * 3600 }), RangeError, "longer than Cloud Storage allows");
  });

  t("ensureBucketLayout is idempotent and its markers never show up in a listing", async ({ store }) => {
    // On a disk every folder counts as there. In a bucket the one that is cleared every day gets no marker (#card1917).
    const all = BUCKET_LAYOUT.filter((l) => store.backend === "fs" || !l.emptied).map((l) => l.prefix);
    const first = await ensureBucketLayout(store);
    assert.deepEqual([...first.created, ...first.present].sort(), [...all].sort());
    assert.deepEqual(first.created, store.backend === "fs" ? [] : all, "markers are written to a bucket — never to a folder on disk");
    assert.deepEqual(await ensureBucketLayout(store), { created: [], present: all });
    assert.deepEqual(await keys(store, ""), [], "a marker is not an object anyone stored");
    await store.put("rich/real.png", "x");
    assert.deepEqual(await keys(store, "rich/"), ["rich/real.png"]);
    assert.deepEqual(await ensureBucketLayout(store), { created: [], present: all });
  });
}

/**
 * The walk over a whole folder (`listAfter`), on its own so that the Cloud Storage adapter runs it
 * everywhere: against test/fakeGcs.ts, which knows only what a walk needs.
 */
function walkConformance(h: Harness): void {
  const t = runner(h);

  t("listAfter: walks every key once, page by page, in the order `list` gives — also while keys come and go", async ({ store }) => {
    const names = [
      "rich.txt", "rich/a.png", "rich/sub.txt", "rich/sub/b.png", "rich/sub/deep/c.png", "rich/sub0", "rich/z", "richard.txt",
      "u/z", "u/\u00e9", "u/\u4e2d", "u/\uff61", "u/\u{1f600}",
    ];
    for (const k of [...names].reverse()) await store.put(k, k);
    /** The whole walk, `limit` keys at a time. `between` runs after each page with the last key seen. */
    const walk = async (prefix: string, limit: number, between?: (last: string, page: number) => Promise<void>): Promise<string[]> => {
      const seen: string[] = [];
      for (let after: string | null = null, page = 1; ; page++) {
        const next: string[] = (await store.listAfter(prefix, after, limit)).map((o) => o.key);
        seen.push(...next);
        assert.ok(next.length <= limit);
        assert.equal(new Set(seen).size, seen.length, "no key is met twice");   // a walk that turns in circles would never end
        if (next.length < limit) return seen;   // fewer than asked for means: nothing follows
        after = next[next.length - 1];
        await between?.(after, page);
      }
    };
    for (const limit of [1, 2, 3, 5, 13, 1000]) {
      assert.deepEqual(await walk("", limit), await keys(store, ""), `the whole store, ${limit} at a time`);
      assert.deepEqual(await walk("rich/", limit), await keys(store, "rich/"), `one folder, ${limit} at a time`);
    }
    assert.deepEqual(await walk("missing/", 10), []);
    // The cursor is a place in the order, not a key that has to exist (it may have been deleted since).
    const after = async (key: string | null, prefix = "", limit = 1000) => (await store.listAfter(prefix, key, limit)).map((o) => o.key);
    assert.deepEqual(await after("rich/sub/"), ["rich/sub/b.png", "rich/sub/deep/c.png", "rich/sub0", "rich/z", "richard.txt", ...names.slice(8)]);
    assert.deepEqual(await after("rich/sub0", "rich/"), ["rich/z"]);
    assert.deepEqual(await after("rich0", "", 2), ["richard.txt", "u/z"], "a whole folder is jumped over by the character after its slash");
    assert.deepEqual(await after("rich/sub/b.png", "rich/sub/"), ["rich/sub/deep/c.png"]);
    assert.deepEqual(await after("a", "rich/", 1), ["rich/a.png"], "a cursor before the folder starts at its first key");
    assert.deepEqual(await after("z", "rich/"), [], "a cursor behind the folder finds nothing in it");
    assert.deepEqual(await after("u/\uff61"), ["u/\u{1f600}"], "code-point order, not UTF-16 order");
    // What the listing says about a key is what `list` says.
    const [one] = await store.listAfter("rich/", "rich/sub.txt", 1);
    assert.deepEqual([one.key, one.size], ["rich/sub/b.png", 14]);
    assert.equal(new Date(one.updatedAt).toISOString(), one.updatedAt);
    // Keys that go and come while the walk runs: none that stays is skipped, none is met twice.
    const seen = await walk("", 3, async (last, page) => {
      if (page !== 1) return;
      await store.delete(last);              // the cursor's own key
      await store.delete("rich/a.png");      // one before it
      await store.put("aaa", "x");           // a new one before it: the walk is past it
      await store.put("rich/sub/new", "x");  // and one that is still to come
    });
    assert.deepEqual(seen, [...names.slice(0, 5), "rich/sub/new", ...names.slice(5)]);
  });

  t("listAfter: markers, and what the store keeps for itself, are never listed", async ({ store }) => {
    await ensureBucketLayout(store);
    assert.deepEqual(await store.listAfter("", null, 5), []);
    await store.put("rich/real.png", "x");
    await store.put("skills/blobs/ab/cd", "x");
    assert.deepEqual((await store.listAfter("", null, 1)).map((o) => o.key), ["rich/real.png"], "a marker does not count towards the limit");
    assert.deepEqual((await store.listAfter("", "rich/real.png", 1)).map((o) => o.key), ["skills/blobs/ab/cd"]);
  });

  t("listAfter: more keys than one answer of the service holds", async ({ store }) => {
    const names = Array.from({ length: 1203 }, (_, i) => `many/k${String(i).padStart(4, "0")}`);
    for (let i = 0; i < names.length; i += 100) await Promise.all(names.slice(i, i + 100).map((k) => store.put(k, "x")));
    const listed = async (after: string | null, limit: number) => (await store.listAfter("many/", after, limit)).map((o) => o.key);
    assert.deepEqual(await listed(null, 1000), names.slice(0, 1000));
    assert.deepEqual(await listed(names[99], 1000), names.slice(100, 1100), "full, although the first answer of the service also names the cursor itself");
    assert.deepEqual(await listed(names[999], 1000), names.slice(1000));
    assert.deepEqual(await listed(null, 1203), names);
  });
}

/* ── pure helpers ── */

test("objectKey: cleanObjectKey and cleanObjectPrefix", () => {
  assert.equal(cleanObjectKey("rich/a b.png"), "rich/a b.png");
  assert.equal(cleanObjectKey("a/../../b"), "a/b");
  assert.equal(cleanObjectKey("c:relative"), "c:relative", "only a drive ROOT (c:/) is stripped — exactly what the filesystem adapter always did");
  assert.throws(() => cleanObjectKey("../.."), /empty object key/);
  assert.equal(cleanObjectPrefix(""), "");
  assert.equal(cleanObjectPrefix("/"), "");
  assert.equal(cleanObjectPrefix("../"), "");
  assert.equal(cleanObjectPrefix("rich"), "rich");
  assert.equal(cleanObjectPrefix("rich/"), "rich/");
  assert.equal(cleanObjectPrefix("rich\\"), "rich/");
  assert.equal(cleanObjectPrefix("/rich//sub/./"), "rich/sub/");
  assert.equal(cleanObjectPrefix("../../claude/sessions/abc"), "claude/sessions/abc");
});

test("objectKey: a byte range, a signed URL's lifetime, and the only keys a URL may be signed for", () => {
  assert.deepEqual(cleanByteRange(0, 0), { start: 0, end: 0 });
  assert.deepEqual(cleanByteRange(5, 2 ** 40), { start: 5, end: 2 ** 40 });
  for (const [a, b] of [[1, 0], [-1, 0], [0, 1.5], [Number.NaN, 1], [0, Number.POSITIVE_INFINITY], [0, 2 ** 60]]) assert.throws(() => cleanByteRange(a, b), RangeError);
  assert.equal(cleanExpiry(1), 1);
  assert.equal(cleanExpiry(604_800), 604_800);
  for (const bad of [0, -5, 1.5, 604_801, Number.NaN]) assert.throws(() => cleanExpiry(bad), RangeError);
  assert.equal(SIGNED_PUT_PREFIX, "skills/staging/");
  assert.equal(SIGNED_GET_PREFIX, "skills/blobs/");
  assert.equal(assertSignable("put", "/skills/staging/u1/p0"), "skills/staging/u1/p0", "the CLEANED key is what gets signed");
  // ".." segments are dropped by cleanObjectKey, so a key cannot climb out of the staging area…
  assert.equal(assertSignable("put", "skills/staging/../../drive/x"), "skills/staging/drive/x");
  // …and a key is judged by its cleaned form, which is also the only form that is ever signed.
  assert.equal(assertSignable("put", "skills/../staging/u1"), "skills/staging/u1");
  assert.throws(() => assertSignable("put", "skills/staging/.."), /only made for a key under/);
  assert.throws(() => assertSignable("put", "skills/blobs/ab/cd"), /signed upload URL/);
  assert.throws(() => assertSignable("get", "skills/staging/u1/p0"), /signed download URL/);
  assert.throws(() => assertSignable("get", "skills/blobs"), /only made for a key under/);
  assert.throws(() => assertSignable("get", ""), /empty object key/);
});

test("bucketLayout: every prefix is a clean, unique folder path", () => {
  const prefixes = BUCKET_LAYOUT.map((l) => l.prefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
  for (const { prefix, holds } of BUCKET_LAYOUT) {
    assert.match(prefix, /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)*\/$/);
    assert.equal(cleanObjectPrefix(prefix), prefix);
    assert.ok(holds.length > 10, `${prefix} says what it holds`);
  }
  for (const needed of ["rich/", "assets/", "drive/", "claude/sessions/", "claude/files/", "prompt-templates/", "feature-docs/", "skills/blobs/", "skills/manifests/", "skills/staging/"]) assert.ok(prefixes.includes(needed), needed);
  // #card1351: the pictures of synced documentation were stored in a folder the list did not name.
  assert.ok(prefixes.some((p) => imageKey("p1", "ab").startsWith(p)), "documentation pictures");
});

test("gcs: a missing bucket name is a clear configuration error", () => {
  const saved = process.env.PHD_GCS_BUCKET;
  delete process.env.PHD_GCS_BUCKET;
  resetConfigCache();
  try {
    assert.throws(() => makeGcsObjectStore(), /^Error: PHD_GCS_BUCKET is not set$/);
  } finally {
    if (saved !== undefined) process.env.PHD_GCS_BUCKET = saved;
    resetConfigCache();
  }
});

/* ── the filesystem adapter ── */

objectConformance({
  name: "fs",
  async make() {
    const outer = await mkdtemp(path.join(os.tmpdir(), "phd-objects-"));
    const root = path.join(outer, "root");
    return {
      store: new FsObjectStore(root),
      contentTypeOf: null,
      foldsNames: await foldsNames(os.tmpdir()),
      async close() {
        // >>> the path-guard, checked from OUTSIDE: whatever the test wrote, nothing may exist next to the object root
        const siblings = await readdir(outer);
        await rm(outer, { recursive: true, force: true });
        assert.deepEqual(siblings.filter((n) => n !== "root"), [], "a key escaped the object root");
      },
    };
  },
});

/* ── the S3 adapter (Amazon S3, Utho object storage, anything that speaks the protocol) ── */

/*
  >>> WHY no skip: the service on the other end is test/fakeS3.ts, in this process. It checks the
  signature of every request, so these tests also prove that the adapter signs correctly.
  >>> WHY tickMs 1100: S3 reports the time of a change in whole seconds, so "later" needs more
  than one second to be visible. The adapter's own races are tested without waiting, in
  test/s3Objects.test.ts.
*/
const s3TestKey = () => ({ accessKeyId: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, secretAccessKey: randomBytes(30).toString("base64") });

/**
 * `prefix: null` builds the adapter exactly as the app does: from PHD_S3_BUCKET, PHD_S3_ENDPOINT
 * and the access key in the environment. With a prefix it is built with small upload parts, so
 * the same suite also drives the multipart path (a 3 MB body becomes 25 parts).
 */
const s3Harness = (name: string, prefix: string | null): Harness => ({
  name,
  tickMs: 1100,
  signs: true,
  async make() {
    const bucket = `phd-test-${randomBytes(6).toString("hex")}`;
    const key = s3TestKey();
    const fake = await startFakeS3({ buckets: [bucket], ...key, minPartBytes: prefix ? 64 * 1024 : undefined });
    const env = ["PHD_S3_BUCKET", "PHD_S3_ENDPOINT", "PHD_S3_REGION", "PHD_S3_PREFIX", "PHD_OBJECTS_BACKEND", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"] as const;
    const saved = env.map((n) => process.env[n]);
    let store: ObjectStore;
    if (prefix) {
      store = new S3ObjectStore({
        bucket, region: fake.region, endpoint: fake.endpoint, prefix, credentials: async () => key,
        partBytes: 128 * 1024, minPartBytes: 64 * 1024, pollMs: 10, retries: 0,
      });
    } else {
      for (const n of env) delete process.env[n];
      process.env.PHD_S3_BUCKET = bucket;
      process.env.PHD_S3_ENDPOINT = fake.endpoint;
      process.env.AWS_ACCESS_KEY_ID = key.accessKeyId;
      process.env.AWS_SECRET_ACCESS_KEY = key.secretAccessKey;
      resetConfigCache();
      store = makeS3ObjectStore();
    }
    const root = prefix ? `${prefix.replace(/^\/+|\/+$/g, "")}/` : "";
    return {
      store,
      contentTypeOf: async (k) => fake.objects(bucket).get(root + cleanObjectKey(k))?.contentType,
      async close() {
        const names = [...fake.objects(bucket).keys()];
        const unfinished = fake.openUploads();
        await fake.close();
        if (!prefix) {
          for (const [i, n] of env.entries()) { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; }
          resetConfigCache();
        }
        assert.ok(names.every((n) => n.startsWith(root)), "every object lives under the configured prefix");
        assert.deepEqual(names.filter((n) => n.startsWith(`${root}.sweeps/`)), [], "no sweep marker is left behind");
        assert.equal(unfinished, 0, "no multipart upload is left unfinished");
      },
    };
  },
});
objectConformance(s3Harness("s3", null));
objectConformance(s3Harness("s3 (prefix, small parts)", "/workspaces/ws-1/"));

/*
  The filesystem's "look and delete in one step" (deleteIfOlder), at the moments a test cannot
  reach from outside. `changedAt` is the adapter's look at a file's time; the classes below stand
  between its two looks and do what another request could do in that gap.
*/

/** After the FIRST look has answered "old", the file is touched — as a writer reusing it would. */
class TouchedAfterFirstLook extends FsObjectStore {
  private looks = 0;
  protected override async changedAt(file: string): Promise<number | null> {
    const seen = await super.changedAt(file);
    if (++this.looks === 1) { const now = new Date(); await utimes(file, now, now); }
    return seen;
  }
}

/** As above, and by the time the old copy is to go back, a new object already sits at the key. */
class ReplacedWhileAside extends FsObjectStore {
  private looks = 0;
  private keyPath: string;
  constructor(dir: string, keyPath: string) { super(dir); this.keyPath = keyPath; }
  protected override async changedAt(file: string): Promise<number | null> {
    const seen = await super.changedAt(file);
    this.looks++;
    if (this.looks === 1) { const now = new Date(); await utimes(file, now, now); }
    if (this.looks === 2) await writeFile(this.keyPath, "stored meanwhile");
    return seen;
  }
}

const fsRoot = async () => {
  const outer = await mkdtemp(path.join(os.tmpdir(), "phd-objects-race-"));
  return { root: path.join(outer, "root"), done: () => rm(outer, { recursive: true, force: true }) };
};
const twoDaysAgo = () => new Date(Date.now() - 2 * 86_400_000);
const dayAgo = () => new Date(Date.now() - 86_400_000).toISOString();

test("fs deleteIfOlder: a file touched between the look and the delete is put back whole", async () => {
  const { root, done } = await fsRoot();
  try {
    const key = "skills/blobs/ab/raced";
    const file = path.join(root, key);
    await new FsObjectStore(root).put(key, "a writer is about to name this");
    await utimes(file, twoDaysAgo(), twoDaysAgo());
    const store = new TouchedAfterFirstLook(root);
    assert.equal(await store.deleteIfOlder(key, dayAgo()), false);
    assert.equal((await store.get(key))?.toString("utf8"), "a writer is about to name this");
    assert.deepEqual(await readdir(path.dirname(file)), ["raced"], "no moved-aside copy is left");
    // Without anybody in between, the same old file goes.
    await utimes(file, twoDaysAgo(), twoDaysAgo());
    assert.equal(await new FsObjectStore(root).deleteIfOlder(key, dayAgo()), true);
    assert.deepEqual(await readdir(path.dirname(file)), []);
  } finally { await done(); }
});

test("fs deleteIfOlder: an old copy that has to go back never replaces a newer object at its key", async () => {
  const { root, done } = await fsRoot();
  try {
    const key = "skills/blobs/ab/raced";
    const file = path.join(root, key);
    await new FsObjectStore(root).put(key, "the old copy");
    await utimes(file, twoDaysAgo(), twoDaysAgo());
    const store = new ReplacedWhileAside(root, file);
    assert.equal(await store.deleteIfOlder(key, dayAgo()), false);
    assert.equal((await store.get(key))?.toString("utf8"), "stored meanwhile");
    assert.deepEqual(await readdir(path.dirname(file)), ["raced"]);
  } finally { await done(); }
});

test("fs deleteIfOlder and touch at the same moment: an object that was touched is never gone", async () => {
  const { root, done } = await fsRoot();
  try {
    const store = new FsObjectStore(root);
    let deleted = 0, kept = 0;
    for (let i = 0; i < 200; i++) {
      const key = `skills/blobs/ab/both-${i}`;
      await store.put(key, "x");
      await utimes(path.join(root, key), twoDaysAgo(), twoDaysAgo());
      const [gone, touched] = await Promise.all([store.deleteIfOlder(key, dayAgo()), store.touch(key)]);
      const there = (await store.stat(key)) !== null;
      assert.equal(there, !gone, `round ${i}: deleted and present never agree`);
      if (touched) assert.equal(there, true, `round ${i}: touch said yes, so the object must be there`);
      if (gone) deleted++; else kept++;
    }
    assert.equal(deleted + kept, 200);
    assert.deepEqual((await readdir(path.join(root, "skills/blobs/ab"))).filter((n) => n.endsWith(".gone")), []);
  } finally { await done(); }
});

/**
 * What a sweep can do INSIDE `touch`'s one `utimes` call: the name has been looked up, the sweep
 * moves the file aside, judges it old and deletes it, and the new time lands on the moved file.
 * A test cannot reach into a system call, so the store's `setTime` plays that moment out.
 * >>> WHY this exists (19 Dec 2026): on macOS under load the race test above failed now and then
 * (8 of 12 runs of 3,000 rounds in six processes); this is the interleaving it had found.
 */
class SweptWhileTimeIsSet extends FsObjectStore {
  protected override async setTime(file: string, when: Date): Promise<void> {
    const aside = `${file}.0123456789ab.gone`;
    await rename(file, aside);
    await utimes(aside, when, when);
    await unlink(aside);
  }
}

test("fs touch: a file the sweep deletes while its time is being set is not reported as there", async () => {
  const { root, done } = await fsRoot();
  try {
    const key = "skills/blobs/ab/swept-mid-touch";
    await new FsObjectStore(root).put(key, "about to be named by a new version");
    assert.equal(await new SweptWhileTimeIsSet(root).touch(key), false, "the caller is told to store the bytes again");
    assert.equal(await new FsObjectStore(root).stat(key), null);
  } finally { await done(); }
});

/* ── the Cloud Storage adapter's walk, on the stand-in that needs no download ── */

const gcsWalk = (name: string, prefix?: string): Harness => ({
  name,
  async make() {
    const fake = await startFakeGcs(prefix);
    return {
      store: fake.store,
      contentTypeOf: null,
      async close() {
        await fake.close();
        assert.ok([...fake.objects.keys()].every((k) => k.startsWith(prefix ? `${prefix}/` : "")), "every object lives under the configured prefix");
      },
    };
  },
});
walkConformance(gcsWalk("gcs (stand-in)"));
walkConformance(gcsWalk("gcs (stand-in, prefix)", "workspaces/ws-1"));

/** Twelve changes, half of them by another server. Each has a queue of its own, so only the condition can keep them apart. */
async function sideBySide(one: ObjectStore, other: ObjectStore): Promise<void> {
  const all = Array.from({ length: 12 }, (_, n) => n);
  await one.put("feature-docs/p.json", "[]");
  await Promise.all(all.map((n) => (n % 2 ? one : other).change("feature-docs/p.json", (now) => JSON.stringify([...(JSON.parse(String(now)) as number[]), n]))));
  assert.deepEqual((JSON.parse((await text(one, "feature-docs/p.json"))!) as number[]).sort((a, b) => a - b), all);
  const first = await Promise.allSettled([one, other].map((s, n) => s.change("feature-docs/new.json", (now) => { if (now) throw new Error("taken"); return String(n); })));
  assert.deepEqual(first.map((r) => r.status).sort(), ["fulfilled", "rejected"], "a new object is made once");
}

test("gcs change: two servers at the same moment, and an outage never reads as an empty object (#card1655)", async () => {
  const fake = await startFakeGcs(), saved = process.env.STORAGE_EMULATOR_HOST;
  try {
    process.env.STORAGE_EMULATOR_HOST = fake.address;
    const other = new GcsObjectStore({ bucket: "phd-test", projectId: "demo-phd" });
    await sideBySide(fake.store, other);
    assert.ok(fake.log.some((r) => r.includes("ifGenerationMatch=0")), "a new one is stored only while there is none");
    fake.objects.set("feature-docs/kept.json", { body: Buffer.from("[1]"), updated: new Date().toISOString() });
    fake.before = (request) => (request.startsWith("GET") && request.includes("alt=media") ? 403 : undefined);
    await assert.rejects(fake.store.change("feature-docs/kept.json", () => "[]"), /Cloud Storage refused to change "feature-docs\/kept\.json"/);
    fake.before = null;
    assert.equal(await text(fake.store, "feature-docs/kept.json"), "[1]");
  } finally {
    if (saved === undefined) delete process.env.STORAGE_EMULATOR_HOST; else process.env.STORAGE_EMULATOR_HOST = saved;
    await fake.close();
  }
});

test("gcs: a service that is unwell is asked four times and no more, also for a change (#card1655)", async () => {
  const fake = await startFakeGcs();
  try {
    await fake.store.put("feature-docs/p.json", "[1]");
    for (const [what, run] of [["GET", () => fake.store.get("feature-docs/p.json")], ["POST", () => fake.store.change("feature-docs/p.json", () => "[2]")]] as const) {
      let asked = 0;
      // The client asked without end. 403 is never tried again, so it ends the test in that case.
      fake.before = (request) => (!request.startsWith(what) ? undefined : ++asked > 20 ? 403 : 503);
      await assert.rejects(run(), /HTTP 503/);
      assert.equal(asked, 4, what);
    }
    let failures = 2;
    fake.before = (request) => (request.startsWith("POST") && failures-- > 0 ? 503 : undefined);
    await fake.store.change("feature-docs/p.json", () => "[2]");
    assert.equal(await text(fake.store, "feature-docs/p.json"), "[2]", "a short outage is not noticed");
  } finally { await fake.close(); }
});

test("gcs change: twenty servers at once, and more writes a second than Cloud Storage takes of one object (#card1655)", async () => {
  const fake = await startFakeGcs(), saved = process.env.STORAGE_EMULATOR_HOST, key = "gcp-docs/_index.json";
  try {
    process.env.STORAGE_EMULATOR_HOST = fake.address;
    const servers = Array.from({ length: 20 }, () => new GcsObjectStore({ bucket: "phd-test", projectId: "demo-phd" }));
    const add = (store: ObjectStore, n: number) => store.change(key, (now) => JSON.stringify([...(JSON.parse(String(now ?? "[]")) as number[]), n]));
    await Promise.all(servers.map(add));
    assert.deepEqual((JSON.parse((await text(fake.store, key))!) as number[]).sort((a, b) => a - b), servers.map((_, n) => n), "each one is stored");
    // More refusals than one save sends by itself.
    let refused = 0;
    fake.before = (request) => (request.startsWith("POST") && refused++ < 5 ? 429 : undefined);
    await add(fake.store, 20);
    assert.equal((JSON.parse((await text(fake.store, key))!) as number[]).length, 21);
  } finally {
    if (saved === undefined) delete process.env.STORAGE_EMULATOR_HOST; else process.env.STORAGE_EMULATOR_HOST = saved;
    await fake.close();
  }
});

test("gcs change: when the answer to a stored change is lost, it is asked again about its own result (#card1655)", async () => {
  const fake = await startFakeGcs(), seen: string[] = [];
  try {
    await fake.store.put("feature-docs/p.json", "older");
    let answers = 1;
    fake.before = (request) => (request.startsWith("POST") && answers-- > 0 ? "lost" : undefined);
    await fake.store.change("feature-docs/p.json", (now) => { seen.push(String(now)); return "newer"; });
    assert.deepEqual(seen, ["older", "newer"]);
    assert.equal(await text(fake.store, "feature-docs/p.json"), "newer");
  } finally { await fake.close(); }
});

test("gcs change: a request that nobody answers does not hold up every later change of the object (#card1655)", async () => {
  const fake = await startFakeGcs(), saved = process.env.STORAGE_EMULATOR_HOST, key = "gcp-docs/_index.json";
  try {
    process.env.STORAGE_EMULATOR_HOST = fake.address;
    const store = new GcsObjectStore({ bucket: "phd-test", projectId: "demo-phd", changeMs: 150 });
    for (const kind of ["GET", "POST"]) {
      let unanswered = 1;
      fake.before = (request) => (request.startsWith(kind) && unanswered-- > 0 ? "silent" : undefined);
      const all = Promise.allSettled([1, 2].map((n) => store.change(key, () => `${kind} ${n}`)));
      const [first, next] = await Promise.race([all, new Promise<never>((_, no) => setTimeout(no, 5_000, new Error(`${kind}: both still wait`)))]);
      assert.match(String((first as PromiseRejectedResult).reason), /could not change "gcp-docs\/_index\.json": it did not answer in time/);
      assert.equal(next.status, "fulfilled");
      assert.equal(await text(store, key), `${kind} 2`);
    }
  } finally {
    if (saved === undefined) delete process.env.STORAGE_EMULATOR_HOST; else process.env.STORAGE_EMULATOR_HOST = saved;
    await fake.close();
  }
});

test("a change that is refused every time ends with a sentence, and the next one has its turn (#card1655)", async () => {
  assert.ok(TRY_FOR_MS < LIMIT_MS, "before the page that saved it gives up");
  const turns = new Turns(40);
  let tries = 0;
  const [never, next] = await Promise.allSettled([turns.take("gcp-docs/_index.json", async () => { tries++; return false; }), turns.take("gcp-docs/_index.json", async () => true)]);
  assert.match(String((never as PromiseRejectedResult).reason), /"gcp-docs\/_index\.json" was not saved: .* Try again\./);
  assert.equal(next.status, "fulfilled");
  assert.ok(tries > 1);
});

test("fs change: a file that cannot be read is an error, and stays as it is (#card1655)", { skip: process.getuid?.() === 0 ? "root may read everything" : false }, async () => {
  const { root, done } = await fsRoot(), store = new FsObjectStore(root), file = path.join(root, "feature-docs/p.json");
  try {
    await store.put("feature-docs/p.json", "[1]");
    await chmod(file, 0o000);
    await assert.rejects(store.change("feature-docs/p.json", () => "[]"), /EACCES/);
    await chmod(file, 0o600);
    assert.equal(await text(store, "feature-docs/p.json"), "[1]");
  } finally { await done(); }
});

test("gcs listAfter: an outage in the middle of a walk throws; it never reads as the end", async () => {
  const fake = await startFakeGcs();
  try {
    for (let i = 0; i < 30; i++) await fake.store.put(`many/k${i}`, "x");
    fake.before = (request) => (request.includes("/o?") ? 403 : undefined);
    await assert.rejects(() => fake.store.listAfter("many/", "many/k1", 5), /Cloud Storage refused to list "many\/"/);
  } finally { await fake.close(); }
});

test("fs listAfter: a file that is still being written, or was left half written, is not listed (#card1351)", async () => {
  // The backup reads what this names. It broke off when somebody uploaded a large file meanwhile.
  const { root, done } = await fsRoot();
  try {
    const store = new FsObjectStore(root);
    await store.put("drive/a", "whole");
    let go!: () => void;
    const waiting = new Promise<void>((r) => { go = r; });
    const upload = store.putStream("drive/b", Readable.from((async function* () { yield Buffer.from("first half, "); await waiting; yield Buffer.from("second half"); })()));
    for (let i = 0; i < 200 && (await readdir(path.join(root, "drive"))).length < 2; i++) await pause(5);
    await writeFile(path.join(root, "drive/a.0123456789ab.part"), "from a server that died");
    await writeFile(path.join(root, "drive/a.0123456789ab.gone"), "from a sweep that died");
    const after = async () => (await store.listAfter("drive/", null, 10)).map((o) => o.key);
    assert.deepEqual(await after(), ["drive/a"]);
    assert.equal((await keys(store, "drive/")).length, 4, "`list` names them: the clean-up of uploads that were given up finds them so");
    go();
    await upload;
    assert.deepEqual(await after(), ["drive/a", "drive/b"]);
  } finally { await done(); }
});

test("fs listAfter: a folder this process may not read throws, where `list` counts it as empty", { skip: process.getuid?.() === 0 ? "root may read everything" : undefined }, async () => {
  const { root, done } = await fsRoot();
  const closed = path.join(root, "rich/closed");
  try {
    const store = new FsObjectStore(root);
    assert.deepEqual(await store.listAfter("", null, 5), [], "no folder at all yet: nothing is stored");
    for (const k of ["assets/a", "rich/a", "rich/closed/b", "rich/z"]) await store.put(k, "x");
    await chmod(closed, 0o000);
    assert.deepEqual(await keys(store, "rich/"), ["rich/a", "rich/z"]);
    await assert.rejects(() => store.listAfter("rich/", null, 5), /EACCES/);
    assert.deepEqual((await store.listAfter("rich/", "rich/d", 5)).map((o) => o.key), ["rich/z"], "a folder behind the cursor is not opened again");
  } finally {
    await chmod(closed, 0o700).catch(() => {});
    await done();
  }
});

/* ── the Cloud Storage adapter, on fake-gcs-server ── */

const EMULATOR = process.env.STORAGE_EMULATOR_HOST;
const SKIP = EMULATOR ? undefined : "STORAGE_EMULATOR_HOST is not set — start fake-gcs-server to run the Cloud Storage tests";

// the raw SDK, for what the adapter deliberately hides (content types, folder markers, real object names)
const raw = () => new Storage({ projectId: "demo-phd", authClient: new PassThroughClient() });
const newBucket = async (): Promise<string> => {
  const name = `phd-test-${randomBytes(8).toString("hex")}`;
  await raw().createBucket(name);
  return name;
};
const dropBucket = async (name: string): Promise<void> => {
  await raw().bucket(name).deleteFiles({ force: true });
  await raw().bucket(name).delete();
};

/** The adapter exactly as the app builds it: from PHD_GCS_BUCKET / PHD_GCS_PREFIX. */
const gcsHarness = (name: string, prefix: string | null): Harness => ({
  name,
  skip: SKIP,
  async make() {
    const bucket = await newBucket();
    process.env.PHD_GCP_PROJECT = "demo-phd";
    process.env.PHD_GCS_BUCKET = bucket;
    if (prefix) process.env.PHD_GCS_PREFIX = prefix; else delete process.env.PHD_GCS_PREFIX;
    resetConfigCache();
    const store = makeGcsObjectStore();
    const root = prefix ? `${prefix.replace(/^\/+|\/+$/g, "")}/` : "";
    return {
      store,
      contentTypeOf: async (key) => (await raw().bucket(bucket).file(root + cleanObjectKey(key)).getMetadata())[0].contentType,
      async close() {
        const [files] = await raw().bucket(bucket).getFiles();
        await dropBucket(bucket);
        delete process.env.PHD_GCS_BUCKET;
        delete process.env.PHD_GCS_PREFIX;
        resetConfigCache();
        assert.ok(files.every((f) => f.name.startsWith(root)), "every object lives under the configured prefix");
      },
    };
  },
});
objectConformance(gcsHarness("gcs", null));
objectConformance(gcsHarness("gcs (PHD_GCS_PREFIX)", "/workspaces/ws-1/"));

test("gcs: a prefix is a namespace — two stores in one bucket never see each other's objects", { skip: SKIP }, async () => {
  const bucket = await newBucket();
  try {
    const a = new GcsObjectStore({ bucket, projectId: "demo-phd", prefix: "ws/a" });
    const b = new GcsObjectStore({ bucket, projectId: "demo-phd", prefix: "ws/b" });
    const whole = new GcsObjectStore({ bucket, projectId: "demo-phd" });
    await a.put("rich/x.txt", "from a");
    await b.put("rich/x.txt", "from b");
    await b.put("../../a/rich/escape.txt", "still b");
    assert.equal(await text(a, "rich/x.txt"), "from a");
    assert.equal(await text(b, "rich/x.txt"), "from b");
    assert.deepEqual(await keys(a, ""), ["rich/x.txt"], "the prefix is stripped from listed keys, and b could not climb into a");
    assert.deepEqual(await keys(b, ""), ["a/rich/escape.txt", "rich/x.txt"]);
    assert.deepEqual(await keys(whole, ""), ["ws/a/rich/x.txt", "ws/b/a/rich/escape.txt", "ws/b/rich/x.txt"]);
    await a.delete("rich/x.txt");
    assert.equal(await text(b, "rich/x.txt"), "from b");
  } finally { await dropBucket(bucket); }
});

test("gcs: a bucket that does not exist throws on every method — it is never mistaken for 'not found'", { skip: SKIP }, async () => {
  const store = new GcsObjectStore({ bucket: `phd-test-missing-${randomBytes(6).toString("hex")}`, projectId: "demo-phd" });
  await assert.rejects(() => store.get("rich/a.png"), /bucket "phd-test-missing-[0-9a-f]+" does not exist/);
  await assert.rejects(() => store.get("rich/a.png"), /does not exist/, "and it keeps throwing — a failure is not remembered as success");
  await assert.rejects(() => store.list("rich/"), /does not exist/);
  await assert.rejects(() => store.put("rich/a.png", "x"), /does not exist/);
  await assert.rejects(() => store.delete("rich/a.png"), /does not exist/);
  await assert.rejects(() => ensureBucketLayout(store), /does not exist/);
});

test("gcs: an object over 32 MB is refused before anything is sent", { skip: SKIP }, async () => {
  const bucket = await newBucket();
  try {
    const store = new GcsObjectStore({ bucket, projectId: "demo-phd" });
    assert.equal(MAX_OBJECT_BYTES, 32 * 1024 * 1024);
    await assert.rejects(() => store.put("exports/huge.zip", Buffer.alloc(MAX_OBJECT_BYTES + 1)), /"exports\/huge\.zip" is 33554433 bytes — larger than the 33554432-byte \(32 MB\) limit/);
    assert.equal(await store.get("exports/huge.zip"), null);
    assert.deepEqual(await keys(store, ""), []);
  } finally { await dropBucket(bucket); }
});

test("gcs: folder markers and .keep files are never listed, and a listing pages past 1000 objects", { skip: SKIP }, async () => {
  const bucket = await newBucket();
  try {
    const store = new GcsObjectStore({ bucket, projectId: "demo-phd" });
    const b = raw().bucket(bucket);
    // what the Cloud Console's "Create folder" leaves behind, and what ensureBucketLayout writes
    for (const marker of ["bulk/", "bulk/sub/", "bulk/.keep", "bulk/sub/.keep", ".keep"]) await b.file(marker).save(Buffer.alloc(0), { resumable: false });
    const names = Array.from({ length: 1050 }, (_, i) => `bulk/o${String(i).padStart(4, "0")}`);
    for (let i = 0; i < names.length; i += 75) await Promise.all(names.slice(i, i + 75).map((k) => store.put(k, "x")));
    await store.put("bulk/sub/real", "x");
    await store.put("bulk/not.keep", "x");
    const expected = ["bulk/not.keep", ...names, "bulk/sub/real"];
    assert.deepEqual(await keys(store, "bulk/", 5000), expected);
    assert.equal((await keys(store, "bulk/")).length, 1000, "the default limit");
    assert.deepEqual(await keys(store, "bulk/", 1001), expected.slice(0, 1001));
    assert.deepEqual(await keys(store, "bulk/", 3), expected.slice(0, 3), "markers do not count towards the limit");
    assert.deepEqual(await keys(store, "", 2), expected.slice(0, 2));
    assert.equal(await text(store, "bulk/.keep"), "", "a marker is still an object — only listings hide it");
  } finally { await dropBucket(bucket); }
});
