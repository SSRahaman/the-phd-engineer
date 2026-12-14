import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Storage } from "@google-cloud/storage";
import { PassThroughClient } from "google-auth-library";
import { resetConfigCache } from "../src/lib/config";
import { BUCKET_LAYOUT, ensureBucketLayout } from "../src/lib/store/bucketLayout";
import { FsObjectStore } from "../src/lib/store/fsObjects";
import { GcsObjectStore, MAX_OBJECT_BYTES, makeGcsObjectStore } from "../src/lib/store/gcsObjects";
import { cleanObjectKey, cleanObjectPrefix } from "../src/lib/store/objectKey";
import type { ObjectStore } from "../src/lib/store/types";

/*
  The ObjectStore CONFORMANCE suite — one set of assertions for the filesystem adapter (a temp
  folder) and the Cloud Storage adapter (fake-gcs-server, with and without a key prefix).

  >>> WHY one suite: a key must name the same object on a laptop and in the cloud, a listing must
  come back in the same order, and a hostile key ("../../etc/passwd") must be neutralised the
  same way — otherwise a workspace copied between the two backends silently loses files.

  Run it:   STORAGE_EMULATOR_HOST=http://127.0.0.1:4443 node … --test test/objects.test.ts
  Without the variable the Cloud Storage half is SKIPPED — `npm test` needs no emulator.
*/

interface Made {
  store: ObjectStore;
  /** The content type the backend recorded, or null when the backend keeps none (the filesystem). */
  contentTypeOf: ((key: string) => Promise<string | undefined>) | null;
  close(): Promise<void>;
}
interface Harness { name: string; skip?: string; make(): Promise<Made> }

const text = async (store: ObjectStore, key: string) => (await store.get(key))?.toString("utf8") ?? null;
const keys = async (store: ObjectStore, prefix: string, limit?: number) => (await store.list(prefix, limit)).map((o) => o.key);

function objectConformance(h: Harness): void {
  const t = (name: string, fn: (m: Made) => Promise<void>) =>
    test(`${h.name}: ${name}`, { skip: h.skip }, async () => {
      const made = await h.make();
      try { await fn(made); } finally { await made.close(); }
    });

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
    const names = ["rich/My File (1).png", "assets/proj/深い/ファイル 😀.txt", "a/b/c/d/e/f/g.bin", "odd/100% #1 ?&=+;@,'~!.txt", "odd/é", "odd/e\u0301"];
    for (const k of names) await store.put(k, `body of ${k}`);
    for (const k of names) assert.equal(await text(store, k), `body of ${k}`, k);
    assert.deepEqual(await keys(store, ""), ["a/b/c/d/e/f/g.bin", "assets/proj/深い/ファイル 😀.txt", "odd/100% #1 ?&=+;@,'~!.txt", "odd/e\u0301", "odd/é", "rich/My File (1).png"]);
    await store.delete("assets/proj/深い/ファイル 😀.txt");
    assert.equal(await store.get("assets/proj/深い/ファイル 😀.txt"), null);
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

  t("ensureBucketLayout is idempotent and its markers never show up in a listing", async ({ store }) => {
    const all = BUCKET_LAYOUT.map((l) => l.prefix);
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

test("bucketLayout: every prefix is a clean, unique folder path", () => {
  const prefixes = BUCKET_LAYOUT.map((l) => l.prefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
  for (const { prefix, holds } of BUCKET_LAYOUT) {
    assert.match(prefix, /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)*\/$/);
    assert.equal(cleanObjectPrefix(prefix), prefix);
    assert.ok(holds.length > 10, `${prefix} says what it holds`);
  }
  for (const needed of ["rich/", "assets/", "drive/", "claude/sessions/", "claude/files/", "prompt-templates/", "feature-docs/"]) assert.ok(prefixes.includes(needed), needed);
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
      async close() {
        // >>> the path-guard, checked from OUTSIDE: whatever the test wrote, nothing may exist next to the object root
        const siblings = await readdir(outer);
        await rm(outer, { recursive: true, force: true });
        assert.deepEqual(siblings.filter((n) => n !== "root"), [], "a key escaped the object root");
      },
    };
  },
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
