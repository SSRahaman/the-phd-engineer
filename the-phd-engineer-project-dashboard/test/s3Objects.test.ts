import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { loadConfig, resetConfigCache } from "../src/lib/config";
import { ensureBucketLayout } from "../src/lib/store/bucketLayout";
import { FsObjectStore } from "../src/lib/store/fsObjects";
import { GcsObjectStore } from "../src/lib/store/gcsObjects";
import { getObjectStore, resetStores } from "../src/lib/store";
import { environmentCredentials, makeS3ObjectStore, MAX_OBJECT_BYTES, S3ObjectStore, s3Target, type S3ObjectStoreOptions } from "../src/lib/store/s3Objects";
import type { SigV4Credentials } from "../src/lib/store/sigv4";
import type { ObjectStore } from "../src/lib/store/types";
import { startFakeS3, type FakeRequest, type FakeS3, type FakeS3Options } from "./fakeS3";

/*
  The S3 adapter, at the places the shared conformance suite (objects.test.ts) cannot reach:
  where requests go, what its errors say, how it pages and signs, which way it joins parts,
  and above all the sweep ("delete if old") racing a writer.

  >>> HOW the races are staged: the stand-in (fakeS3.ts) awaits a `before` hook for every request.
  A test stands in that hook at one exact request of one caller (the sweep's marker, the sweep's
  delete) and lets another caller act there. No sleeping and hoping.

  >>> Nothing secret-looking is written in this file: every access key is random bytes made at
  run time, and exists only inside this process.
*/

interface World {
  bucket: string;
  key: SigV4Credentials;
  fake: FakeS3;
  /** The stand-in's objects, by their full name in the bucket. */
  objects: FakeS3["objects"] extends (b: string) => infer M ? M : never;
  /** An adapter for this bucket. Fast polling and no retries unless a test asks. */
  make(o?: Partial<S3ObjectStoreOptions>): S3ObjectStore;
  close(): Promise<void>;
}

const newKey = (): SigV4Credentials => ({ accessKeyId: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, secretAccessKey: randomBytes(30).toString("base64") });

async function world(fakeOpts: Partial<FakeS3Options> = {}, key: SigV4Credentials = newKey()): Promise<World> {
  const bucket = `phd-test-${randomBytes(6).toString("hex")}`;
  const fake = await startFakeS3({ buckets: [bucket], accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey, sessionToken: key.sessionToken, ...fakeOpts });
  return {
    bucket, key, fake,
    objects: fake.objects(bucket),
    make: (o = {}) => new S3ObjectStore({ bucket, region: fake.region, endpoint: fake.endpoint, credentials: async () => key, pollMs: 5, retries: 0, ...o }),
    close: () => fake.close(),
  };
}

/** Run a test in a world of its own, and always close it. */
const inWorld = (fn: (w: World) => Promise<void>, fakeOpts?: Partial<FakeS3Options>, key?: SigV4Credentials) => async () => {
  const w = await world(fakeOpts, key);
  try { await fn(w); } finally { await w.close(); }
};

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const text = async (store: ObjectStore, key: string) => (await store.get(key))?.toString("utf8") ?? null;
const keys = async (store: ObjectStore, prefix: string, limit?: number) => (await store.list(prefix, limit)).map((o) => o.key);
const markersIn = (w: World) => [...w.objects.keys()].filter((n) => n.includes(".sweeps/"));
/** Put an object into the stand-in directly: no request, no signature, any age. */
const plant = (w: World, name: string, body: string | Buffer = "", ageMs = 0, meta: Record<string, string> = {}) => {
  const now = Date.now() + w.fake.clockOffsetMs - ageMs;
  w.objects.set(name, { body: Buffer.from(body), contentType: "application/octet-stream", meta, modified: Math.floor(now / 1000) * 1000, etag: '"planted"' });
};
const markerName = (key: string) => `.sweeps/${key}/${randomBytes(12).toString("hex")}`;
const HOUR = 3_600_000;
const isListOfMarkers = (req: FakeRequest) => req.method === "GET" && !req.key && (req.query.get("prefix") ?? "").startsWith(".sweeps/");
const isDeleteOf = (req: FakeRequest, name: string) => req.method === "DELETE" && req.key === name && !req.query.has("uploadId");
/** A promise and the function that settles it. */
function gate(): { opened: Promise<void>; open(): void } {
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  return { opened, open };
}

/* ── where requests go ── */

test("s3Target: Amazon by default, a named service by its address, and nothing in the clear", () => {
  const at = (p: Parameters<typeof s3Target>[0]) => s3Target(p);
  // Amazon: the bucket in the host name, unless its name has a dot or the path form is asked for.
  assert.deepEqual(at({ bucket: "my-bucket", region: "ap-south-1" }), { origin: "https://my-bucket.s3.ap-south-1.amazonaws.com", host: "my-bucket.s3.ap-south-1.amazonaws.com", base: "" });
  assert.deepEqual(at({ bucket: "my.bucket", region: "ap-south-1" }), { origin: "https://s3.ap-south-1.amazonaws.com", host: "s3.ap-south-1.amazonaws.com", base: "/my.bucket" });
  assert.deepEqual(at({ bucket: "my-bucket", region: "eu-west-1", addressing: "path" }), { origin: "https://s3.eu-west-1.amazonaws.com", host: "s3.eu-west-1.amazonaws.com", base: "/my-bucket" });
  // A named service (Utho, MinIO): the bucket in the path, unless the host form is asked for.
  assert.deepEqual(at({ bucket: "my-bucket", region: "us-east-1", endpoint: "https://innoida.utho.io" }), { origin: "https://innoida.utho.io", host: "innoida.utho.io", base: "/my-bucket" });
  assert.deepEqual(at({ bucket: "my-bucket", region: "us-east-1", endpoint: "https://innoida.utho.io/" }).base, "/my-bucket", "a trailing slash is not a path");
  assert.deepEqual(at({ bucket: "my-bucket", region: "us-east-1", endpoint: "https://innoida.utho.io", addressing: "virtual" }), { origin: "https://my-bucket.innoida.utho.io", host: "my-bucket.innoida.utho.io", base: "" });
  assert.deepEqual(at({ bucket: "my-bucket", region: "us-east-1", endpoint: "https://storage.invalid:9443" }).host, "storage.invalid:9443", "a port is part of the host that is signed");
  // Plain http only for this machine itself.
  for (const local of ["http://localhost:9000", "http://127.0.0.1:9000", "http://[::1]:9000"]) {
    assert.equal(at({ bucket: "my-bucket", region: "us-east-1", endpoint: local }).origin, local);
  }
  assert.throws(() => at({ bucket: "my-bucket", region: "us-east-1", endpoint: "http://storage.invalid" }), /must start with https:\/\//);
  assert.throws(() => at({ bucket: "my-bucket", region: "us-east-1", endpoint: "http://10.0.0.5:9000" }), /must start with https:\/\//, "a private address is still another machine");
  assert.throws(() => at({ bucket: "my-bucket", region: "us-east-1", endpoint: "ftp://storage.invalid" }), /must start with https:\/\//);
  // The endpoint is the service, never a place inside it.
  for (const bad of ["https://storage.invalid/my-bucket", "https://storage.invalid/?x=1", ["https://someone", "storage.invalid"].join("@"), "https://storage.invalid/#top"]) {
    assert.throws(() => at({ bucket: "my-bucket", region: "us-east-1", endpoint: bad }), /only the address of the service/, bad);
  }
  assert.throws(() => at({ bucket: "my-bucket", region: "us-east-1", endpoint: "innoida.utho.io" }), /is not a URL/);
  for (const bucket of ["", "ab", "has space", "a/b", "-starts-with-a-hyphen", "x".repeat(64)]) {
    assert.throws(() => at({ bucket, region: "us-east-1" }), /PHD_S3_BUCKET/, JSON.stringify(bucket));
  }
  for (const region of ["", "AP-SOUTH-1", "us east", "us-east-1/../x"]) {
    assert.throws(() => at({ bucket: "my-bucket", region }), /PHD_S3_REGION/, JSON.stringify(region));
  }
  assert.throws(() => at({ bucket: "my-bucket", region: "us-east-1", addressing: "auto" as "path" }), /PHD_S3_ADDRESSING/);
});

/* ── the sweep and the writers ── */

test("s3: a write under a swept folder also looks for a running sweep; any other write is one request", inWorld(async (w) => {
  const store = w.make();
  await store.put("drive/report.pdf", "x");
  assert.deepEqual(w.fake.log.map((r) => r.method), ["PUT"], "a Drive file costs one request");
  w.fake.log.length = 0;
  await store.put("skills/blobs/aa/one", "x");
  assert.deepEqual(w.fake.log.map((r) => `${r.method} ${r.key || `?prefix=${r.query.get("prefix")}`}`), [
    "PUT skills/blobs/aa/one",
    "GET ?prefix=.sweeps/skills/blobs/aa/one/",
    "HEAD skills/blobs/aa/one",
  ], "a skill file: the write, the look for a sweep's marker, the look that it is there");
}));

test("s3 deleteIfOlder: a touch between the sweep's two looks keeps the object", inWorld(async (w) => {
  const sweeper = w.make();
  const writer = w.make();
  const key = "skills/blobs/aa/reused";
  await writer.put(key, "needed again");
  w.fake.age(w.bucket, key, HOUR);
  let entered = false;
  let touched: boolean | undefined;
  w.fake.before = async (req) => {
    // The sweep has looked once ("old") and is about to announce itself. A writer reuses the object right here.
    if (!entered && req.method === "PUT" && req.key.startsWith(".sweeps/")) {
      entered = true;
      touched = await writer.touch(key);
    }
  };
  assert.equal(await sweeper.deleteIfOlder(key, new Date().toISOString()), false, "the second look saw the touch");
  assert.equal(touched, true);
  assert.equal(await text(writer, key), "needed again");
  assert.deepEqual(markersIn(w), [], "the sweep took its marker away");
}));

test("s3 deleteIfOlder: a touch that lands after the sweep's second look waits for the sweep, and is told the object is gone", inWorld(async (w) => {
  const sweeper = w.make();
  const writer = w.make();
  const key = "skills/blobs/aa/too-late";
  await writer.put(key, "bytes");
  w.fake.age(w.bucket, key, HOUR);
  const seen = gate();
  let touching: Promise<boolean> | undefined;
  w.fake.before = async (req) => {
    if (isListOfMarkers(req)) seen.open();
    // The sweep has looked twice and is deleting. The touch starts now; the delete waits until the
    // touch has finished its copy and is looking at the sweep's marker.
    if (!touching && isDeleteOf(req, key)) {
      touching = writer.touch(key);
      await seen.opened;
    }
  };
  assert.equal(await sweeper.deleteIfOlder(key, new Date().toISOString()), true);
  /* >>> the point of the whole protocol: the touch did land (S3 answered its copy with success),
     and a caller told `true` would publish a skill version whose file is gone. */
  assert.equal(await touching, false, "the writer is told the truth, so its caller stores the bytes again");
  assert.equal(await writer.get(key), null);
  assert.deepEqual(markersIn(w), []);
}));

test("s3 deleteIfOlder: a put that lands after the sweep's second look is stored again", inWorld(async (w) => {
  const sweeper = w.make();
  const writer = w.make();
  const key = "skills/blobs/aa/rewritten";
  await writer.put(key, "old bytes");
  w.fake.age(w.bucket, key, HOUR);
  const seen = gate();
  let putting: Promise<void> | undefined;
  w.fake.before = async (req) => {
    if (isListOfMarkers(req)) seen.open();
    if (!putting && isDeleteOf(req, key)) {
      putting = writer.put(key, "new bytes");
      await seen.opened;
    }
  };
  assert.equal(await sweeper.deleteIfOlder(key, new Date().toISOString()), true, "the sweep removed what the put had just written");
  await putting;
  assert.equal(await text(writer, key), "new bytes", "and the put, having waited for the sweep, wrote it again");
  const writes = w.fake.log.filter((r) => r.method === "PUT" && r.key === key && r.headers["x-amz-copy-source"] === undefined);
  assert.equal(writes.length, 3, "the first store, the put, and the put again");
  assert.deepEqual(markersIn(w), []);
}));

test("s3 deleteIfOlder: a stream that lands after the second look cannot be sent twice, so its caller is told to", inWorld(async (w) => {
  const sweeper = w.make();
  const writer = w.make();
  const key = "skills/staging/u1/p0";
  await writer.put(key, "old part");
  w.fake.age(w.bucket, key, HOUR);
  const seen = gate();
  let streaming: Promise<unknown> | undefined;
  w.fake.before = async (req) => {
    if (isListOfMarkers(req)) seen.open();
    if (!streaming && isDeleteOf(req, key)) {
      streaming = writer.putStream(key, Readable.from([Buffer.from("a new part")])).then(() => "stored", (err: Error) => err.message);
      await seen.opened;
    }
  };
  assert.equal(await sweeper.deleteIfOlder(key, new Date().toISOString()), true);
  assert.match(String(await streaming), /removed it at the same moment\. Send it again\./);
  assert.equal(await writer.get(key), null);
}));

test("s3 deleteIfOlder: a time given in whole seconds is read as the latest moment it can mean", inWorld(async (w) => {
  const store = w.make();
  const key = "skills/blobs/aa/second";
  plant(w, key, "bytes", 5000);
  const reported = w.objects.get(key)!.modified;   // a whole second: the real change is anywhere in [reported, reported + 999]
  assert.equal(reported % 1000, 0);
  for (const ms of [0, 1, 500, 999]) {
    assert.equal(await store.deleteIfOlder(key, new Date(reported + ms).toISOString()), false, `a cutoff ${ms} ms into that second: the change may be later than it`);
  }
  assert.equal(w.fake.log.some((r) => r.method !== "HEAD"), false, "not old: one look, no marker, no delete");
  assert.equal(await store.deleteIfOlder(key, new Date(reported + 1000).toISOString()), true, "the next second: certainly older");
}));

test("s3: a marker left by a sweep that died is ignored once it is stale, and taken away; a longer key's marker is not this key's", inWorld(async (w) => {
  const writer = w.make();
  const key = "skills/blobs/aa/kept";
  await writer.put(key, "bytes");
  const dead = markerName(key);
  const other = markerName(`${key}/deeper`);   // a fresh marker of ANOTHER key whose name starts the same
  plant(w, dead, "", 10 * 60_000);
  plant(w, other);
  const t0 = Date.now();
  assert.equal(await writer.touch(key), true);
  assert.ok(Date.now() - t0 < 2000, "nobody waited for a sweep that is long dead");
  assert.deepEqual(markersIn(w), [other], "the stale marker is gone; the other key's marker is left alone");
}));

test("s3: a marker's age is measured on the service's clock, not this machine's", inWorld(async (w) => {
  w.fake.clockOffsetMs = -10 * 60_000;   // this machine runs ten minutes ahead of the service
  const writer = w.make();
  const key = "skills/blobs/aa/clock";
  await writer.put(key, "bytes");
  const fresh = markerName(key);
  plant(w, fresh);   // written "now" by the service's clock: ten minutes old by this machine's
  let done = false;
  const touching = writer.touch(key).then((v) => { done = true; return v; });
  await pause(300);
  assert.equal(done, false, "a marker the service calls fresh is waited for, whatever the local clock says");
  w.objects.delete(fresh);   // the sweep ends
  assert.equal(await touching, true);
}));

test("s3 deleteIfOlder: a sweep that took too long between its marker and its delete gives up", inWorld(async (w) => {
  const sweeper = w.make({ sweepHoldMs: 60 });
  const key = "skills/blobs/aa/slow";
  await sweeper.put(key, "bytes");
  w.fake.age(w.bucket, key, HOUR);
  let marked = false;
  w.fake.before = async (req) => {
    if (req.method === "PUT" && req.key.startsWith(".sweeps/")) marked = true;
    else if (marked && req.method === "HEAD" && req.key === key) await pause(150);   // the second look answers late
  };
  assert.equal(await sweeper.deleteIfOlder(key, new Date().toISOString()), false, "never delete late: a writer may have stopped waiting");
  assert.equal(await text(sweeper, key), "bytes");
  assert.deepEqual(markersIn(w), []);
  // The next sweep, at normal speed, takes it.
  w.fake.before = null;
  assert.equal(await sweeper.deleteIfOlder(key, new Date().toISOString()), true);
}));

test("s3 deleteIfOlder: the marker stays while the delete's outcome is unknown, and goes once it is known", inWorld(async (w) => {
  const sweeper = w.make({ retries: 2 });   // allowed to retry, and still it must send the delete only once
  const key = "skills/blobs/aa/unknown";
  const old = async () => { await sweeper.put(key, "bytes"); w.fake.age(w.bucket, key, HOUR); };
  const cutoff = () => new Date().toISOString();

  // No answer at all: the service may still carry the delete out.
  await old();
  w.fake.before = (req) => (isDeleteOf(req, key) ? { drop: true } : undefined);
  await assert.rejects(() => sweeper.deleteIfOlder(key, cutoff()), /could not delete "skills\/blobs\/aa\/unknown"/);
  assert.equal(markersIn(w).length, 1, "a writer keeps waiting on this marker instead of trusting the object");
  for (const m of markersIn(w)) w.objects.delete(m);

  // An outage answer: the same.
  w.fake.before = (req) => (isDeleteOf(req, key) ? { status: 503, code: "ServiceUnavailable", message: "Please reduce your request rate." } : undefined);
  await assert.rejects(() => sweeper.deleteIfOlder(key, cutoff()), /HTTP 503, ServiceUnavailable/);
  assert.equal(markersIn(w).length, 1);
  assert.equal(w.fake.log.filter((r) => isDeleteOf(r, key)).length, 2, "the delete is sent once per sweep, never again by itself");
  for (const m of markersIn(w)) w.objects.delete(m);

  // A refusal: the object was certainly not deleted, so the marker goes.
  w.fake.before = (req) => (isDeleteOf(req, key) ? { status: 403, code: "AccessDenied" } : undefined);
  await assert.rejects(() => sweeper.deleteIfOlder(key, cutoff()), /refused to delete/);
  assert.deepEqual(markersIn(w), []);
  assert.equal(await text(sweeper, key), "bytes");
}));

test("s3 deleteIfOlder and touch at the same moment: an object that was touched is never gone", inWorld(async (w) => {
  const sweeper = w.make();
  const writer = w.make();
  // Every request takes a different, random moment: each key meets the race at another point.
  w.fake.before = async () => { await pause(Math.random() * 4); };
  const names = Array.from({ length: 40 }, (_, i) => `skills/blobs/st/k${String(i).padStart(2, "0")}`);
  for (const key of names) plant(w, key, "bytes", HOUR);
  const cutoff = new Date().toISOString();
  const results = await Promise.all(names.map(async (key, i) => {
    const [deleted, touched] = await Promise.all([
      (async () => { await pause(i % 3); return sweeper.deleteIfOlder(key, cutoff); })(),
      (async () => { await pause(i % 5); return writer.touch(key); })(),
    ]);
    return { key, deleted, touched, there: w.objects.has(key) };
  }));
  for (const r of results) {
    assert.equal(r.there, !r.deleted, `${r.key}: gone exactly when the sweep says it deleted it`);
    if (r.touched) assert.equal(r.there, true, `${r.key}: touch answered true, so the object is there`);
  }
  assert.deepEqual(markersIn(w), [], "every sweep took its marker away");
}));

test("deleteIfOlder refuses a key outside the swept folders, the same on every backend", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "phd-sweepable-"));
  const w = await world();
  try {
    const stores: ObjectStore[] = [new FsObjectStore(dir), new GcsObjectStore({ bucket: "phd-test-never-asked", projectId: "demo-phd" }), w.make()];
    const now = new Date().toISOString();
    for (const store of stores) {
      for (const key of ["drive/report.pdf", "rich/a.png", "skills/blobs", "skills/blobsx/aa/one", "claude/sessions/s1.jsonl"]) {
        await assert.rejects(() => store.deleteIfOlder(key, now), /deleteIfOlder only removes keys under/, `${store.backend}: ${key}`);
      }
    }
    assert.equal(w.fake.log.length, 0, "refused before anything was asked of the bucket");
  } finally {
    await w.close();
    await rm(dir, { recursive: true, force: true });
  }
});

/* ── errors: what to fix, and nothing of the request ── */

test("s3: a bucket that does not exist throws on every method — it is never mistaken for 'not found'", inWorld(async (w) => {
  const store = w.make({ bucket: `phd-test-missing-${randomBytes(4).toString("hex")}` });
  const gone = /bucket "phd-test-missing-[0-9a-f]+" does not exist there/;
  await assert.rejects(() => store.get("rich/a.png"), gone);
  await assert.rejects(() => store.get("rich/a.png"), gone, "and it keeps throwing — a failure is not remembered as success");
  await assert.rejects(() => store.stat("rich/a.png"), gone, "a HEAD has no body to say which is missing, so the adapter asks");
  await assert.rejects(() => store.list("rich/"), gone);
  await assert.rejects(() => store.put("rich/a.png", "x"), gone);
  await assert.rejects(() => store.delete("rich/a.png"), gone);
  await assert.rejects(() => store.getRange("rich/a.png", 0, 5), gone);
  await assert.rejects(() => store.openRead("rich/a.png"), gone);
  await assert.rejects(() => store.touch("skills/blobs/aa/one"), gone);
  await assert.rejects(() => store.deleteIfOlder("skills/blobs/aa/one", new Date().toISOString()), gone);
  await assert.rejects(() => store.copy("rich/a.png", "rich/b.png"), gone);
  await assert.rejects(() => store.compose(["st/p0", "st/p1"], "st/whole"), gone);
  await assert.rejects(() => store.putStream("up/a", Readable.from(["x"])), gone);
  await assert.rejects(() => ensureBucketLayout(store), gone);
}));

test("s3: a wrong access key is explained, and nothing the service repeats about the request reaches the error", inWorld(async (w) => {
  const wrongSecret = w.make({ credentials: async () => ({ accessKeyId: w.key.accessKeyId, secretAccessKey: randomBytes(30).toString("base64") }) });
  const unknownId = w.make({ credentials: async () => ({ accessKeyId: "TESTNOBODY", secretAccessKey: w.key.secretAccessKey }) });
  for (const store of [wrongSecret, unknownId]) {
    const err = await store.get("rich/a.png").then(() => null, (e: Error) => e);
    assert.match(String(err?.message), /could not read "rich\/a\.png": the access key was not accepted \(check AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY/);
    // The stand-in, like the real service, repeats the key id and the signed text in its answer.
    assert.ok(!err!.message.includes(w.key.accessKeyId) && !err!.message.includes("the-signed-text") && !err!.message.includes(w.key.secretAccessKey));
    await assert.rejects(() => store.put("rich/a.png", "x"), /access key was not accepted/);
    await assert.rejects(() => store.list(""), /access key was not accepted/);
    // A HEAD is refused without a body, so the adapter cannot tell a wrong key from a missing permission: it names both.
    await assert.rejects(() => store.stat("rich/a.png"), /refused to look up "rich\/a\.png"\. Either the access key itself is wrong .* or it lacks a permission\. .* s3:ListBucket/);
  }
  assert.equal(w.objects.size, 0, "nothing was stored with a wrong key");
}));

test("s3: a temporary key sends its token; without the token, or with a wrong one, the answer says so", inWorld(async (w) => {
  const store = w.make();
  await store.put("rich/a.png", "with a token");
  assert.equal(await text(store, "rich/a.png"), "with a token");
  assert.ok(w.fake.log.every((r) => r.headers["x-amz-security-token"] === w.key.sessionToken));
  const tokenless = w.make({ credentials: async () => ({ accessKeyId: w.key.accessKeyId, secretAccessKey: w.key.secretAccessKey }) });
  await assert.rejects(() => tokenless.get("rich/a.png"), /the temporary access key has expired or is not valid \(AWS_SESSION_TOKEN\)/);
  const stale = w.make({ credentials: async () => ({ ...w.key, sessionToken: "a-token-from-yesterday" }) });
  await assert.rejects(() => stale.put("rich/b.png", "x"), /the temporary access key has expired or is not valid \(AWS_SESSION_TOKEN\)/);
  assert.equal(w.objects.has("rich/b.png"), false);
}, {}, { ...newKey(), sessionToken: randomBytes(40).toString("base64") }));

test("s3: no access key — every method says what to set, and a signed URL is null so the caller sends bytes through the app", inWorld(async (w) => {
  const store = w.make({ credentials: async () => null });
  await assert.rejects(() => store.get("rich/a.png"), /there is no access key\. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY/);
  await assert.rejects(() => store.put("rich/a.png", "x"), /there is no access key/);
  await assert.rejects(() => store.list(""), /there is no access key/);
  assert.equal(await store.signedPutUrl("skills/staging/u1/p0", { size: 5, contentType: "application/octet-stream", expiresSec: 60 }), null);
  assert.equal(await store.signedGetUrl("skills/blobs/aa/one", { expiresSec: 60 }), null);
  assert.equal(w.fake.log.length, 0, "nothing unsigned was ever sent");
}));

test("s3: the access key is read from the environment at each request, trimmed, and kept nowhere", async () => {
  const names = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"] as const;
  const saved = names.map((n) => process.env[n]);
  try {
    for (const n of names) delete process.env[n];
    assert.equal(await environmentCredentials(), null);
    const key = newKey();
    process.env.AWS_ACCESS_KEY_ID = ` ${key.accessKeyId}\n`;
    assert.equal(await environmentCredentials(), null, "half a key is no key");
    process.env.AWS_SECRET_ACCESS_KEY = key.secretAccessKey;
    assert.deepEqual(await environmentCredentials(), key);
    process.env.AWS_SESSION_TOKEN = "a-token";
    assert.deepEqual(await environmentCredentials(), { ...key, sessionToken: "a-token" });
    delete process.env.AWS_SECRET_ACCESS_KEY;
    assert.equal(await environmentCredentials(), null, "a key taken away is gone at the next request");
  } finally {
    for (const [i, n] of names.entries()) { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; }
  }
});

test("s3: a wrong region and a wrong clock are named as such", inWorld(async (w) => {
  await assert.rejects(() => w.make({ region: "eu-west-1" }).get("rich/a.png"), /is not in region "eu-west-1", or not at this address\. .*Set PHD_S3_REGION/);
  w.fake.clockOffsetMs = 20 * 60_000;
  await assert.rejects(() => w.make().get("rich/a.png"), /this machine's clock is too far from the real time for a signed request\. Set the clock\./);
}));

test("s3: a redirect is never followed — it means the wrong region or address, and is said so", inWorld(async (w) => {
  const store = w.make();
  await store.put("rich/a.png", "the right bytes");
  await store.put("rich/elsewhere.png", "bytes from somewhere else");
  w.fake.before = (req) => (req.key === "rich/a.png" ? { status: 301, code: "PermanentRedirect", message: "The bucket you are attempting to access must be addressed using the specified endpoint.", location: `${w.fake.endpoint}/${w.bucket}/rich/elsewhere.png` } : undefined);
  await assert.rejects(() => store.get("rich/a.png"), /is not in region "us-east-1", or not at this address\./);
  await assert.rejects(() => store.stat("rich/a.png"), /is not in region "us-east-1", or not at this address\./, "a HEAD has no body: the status alone says it");
  await assert.rejects(() => store.put("rich/a.png", "x"), /is not in region "us-east-1", or not at this address\./);
  assert.equal(w.fake.log.some((r) => r.key === "rich/elsewhere.png" && r.method !== "PUT"), false, "nothing was asked of the place the redirect named");
}));

test("s3: an outage answer or a dropped connection is tried again; a service that is not there is said plainly", inWorld(async (w) => {
  await w.make().put("rich/a.png", "still here");
  let failures = 2;
  w.fake.before = (req) => (req.method === "GET" && req.key === "rich/a.png" && failures-- > 0 ? { status: 503, code: "SlowDown", message: "Please reduce your request rate." } : undefined);
  assert.equal(await text(w.make({ retries: 2 }), "rich/a.png"), "still here", "two outage answers, then the bytes");
  failures = 1;
  await assert.rejects(() => w.make({ retries: 0 }).get("rich/a.png"), /could not read "rich\/a\.png" \(HTTP 503, SlowDown\): Please reduce your request rate\./);
  let drops = 1;
  w.fake.before = (req) => (req.method === "GET" && req.key === "rich/a.png" && drops-- > 0 ? { drop: true } : undefined);
  assert.equal(await text(w.make({ retries: 1 }), "rich/a.png"), "still here", "a connection cut once, then the bytes");
  const nowhere = new S3ObjectStore({ bucket: w.bucket, region: "us-east-1", endpoint: "http://127.0.0.1:1", credentials: async () => w.key, retries: 0 });
  await assert.rejects(() => nowhere.get("rich/a.png"), /^Error: S3 storage \(127\.0\.0\.1:1\) could not read "rich\/a\.png": \w[\w .-]*\.$/);
}));

test("s3 change: two servers at the same moment, a service that knows no conditions, and an outage (#card1655)", inWorld(async (w) => {
  const all = Array.from({ length: 12 }, (_, n) => n), list = async (store: S3ObjectStore) => (JSON.parse((await text(store, "gcp-docs/_index.json"))!) as number[]).sort((a, b) => a - b);
  const add = (store: S3ObjectStore, n: number) => store.change("gcp-docs/_index.json", (now) => JSON.stringify([...(JSON.parse(String(now ?? "[]")) as number[]), n]));
  const [one, other] = [w.make(), w.make()];
  await Promise.all(all.map((n) => add(n % 2 ? one : other, n)));
  assert.deepEqual(await list(one), all);
  // Some services answer 501 to a condition. There one server is all there is, and its queue keeps the changes apart.
  w.fake.before = (req) => (req.headers["if-match"] || req.headers["if-none-match"] ? { status: 501, code: "NotImplemented", message: "A header you provided implies functionality that is not implemented." } : undefined);
  const plain = w.make();
  await Promise.all([12, 13, 14].map((n) => add(plain, n)));
  assert.deepEqual(await list(plain), [...all, 12, 13, 14]);
  w.fake.before = (req) => (req.method === "GET" ? { status: 503, code: "SlowDown", message: "Please reduce your request rate." } : undefined);
  await assert.rejects(add(w.make({ retries: 0 }), 99), /could not change "gcp-docs\/_index\.json" \(HTTP 503, SlowDown\)/);
  w.fake.before = null;
  assert.deepEqual(await list(one), [...all, 12, 13, 14], "an outage never reads as an empty list");
}));

test("s3 change: an object that is deleted after it was read, an answer that is lost, and a bucket that is gone (#card1655)", inWorld(async (w) => {
  const store = w.make(), add = () => store.change("prompt-templates/p.json", (now) => `${now ?? ""}x`);
  await store.put("prompt-templates/p.json", "old ");
  let deletions = 1;
  w.fake.before = (req) => { if (req.method === "PUT" && req.headers["if-match"] && deletions-- > 0) w.objects.delete(req.key); };
  await add();
  assert.equal(await text(store, "prompt-templates/p.json"), "x");
  let answers = 1;
  const seen: string[] = [];
  w.fake.before = (req) => (req.method === "PUT" && answers-- > 0 ? { drop: "after" } : undefined);
  await w.make({ retries: 1 }).change("prompt-templates/p.json", (now) => { seen.push(String(now)); return "newer"; });
  assert.deepEqual(seen, ["x", "newer"], "when the answer is lost, it is asked again about its own result");
  w.fake.before = (req) => (req.method === "PUT" ? { status: 404, code: "NoSuchBucket", message: "The specified bucket does not exist" } : undefined);
  await assert.rejects(add(), /bucket ".*" does not exist there/);
}));

test("s3: an object stored with a content encoding is refused, not silently unpacked", inWorld(async (w) => {
  plant(w, "rich/packed", gzipSync("the bytes someone else stored"), 0, { "content-encoding": "gzip" });
  await assert.rejects(() => w.make().get("rich/packed"), /stored with a content encoding, which this app never writes/);
}));

/* ── limits, names, listings ── */

test("s3: an object over 32 MB is refused before anything is sent", inWorld(async (w) => {
  const store = w.make();
  assert.equal(MAX_OBJECT_BYTES, 32 * 1024 * 1024);
  await assert.rejects(() => store.put("exports/huge.zip", Buffer.alloc(MAX_OBJECT_BYTES + 1)), /"exports\/huge\.zip" is 33554433 bytes — larger than the 33554432-byte \(32 MB\) limit/);
  assert.equal(w.fake.log.length, 0);
}));

test("s3: a prefix is a namespace — two stores in one bucket never see each other's objects", inWorld(async (w) => {
  const a = w.make({ prefix: "ws/a" });
  const b = w.make({ prefix: "/ws/b/" });
  const whole = w.make();
  await a.put("rich/x.txt", "from a");
  await b.put("rich/x.txt", "from b");
  await b.put("../../a/rich/escape.txt", "still b");
  await b.put("skills/blobs/aa/one", "b's skill file");
  assert.equal(await text(a, "rich/x.txt"), "from a");
  assert.equal(await text(b, "rich/x.txt"), "from b");
  assert.deepEqual(await keys(a, ""), ["rich/x.txt"], "the prefix is stripped from listed keys, and b could not climb into a");
  assert.deepEqual(await keys(b, ""), ["a/rich/escape.txt", "rich/x.txt", "skills/blobs/aa/one"]);
  assert.deepEqual(await keys(whole, ""), ["ws/a/rich/x.txt", "ws/b/a/rich/escape.txt", "ws/b/rich/x.txt", "ws/b/skills/blobs/aa/one"]);
  // A sweep in one namespace announces itself inside that namespace.
  w.fake.age(w.bucket, "ws/b/skills/blobs/aa/one", HOUR);
  let marker = "";
  w.fake.before = (req) => { if (req.method === "PUT" && req.key.includes(".sweeps/")) marker = req.key; };
  assert.equal(await b.deleteIfOlder("skills/blobs/aa/one", new Date().toISOString()), true);
  assert.match(marker, /^ws\/b\/\.sweeps\/skills\/blobs\/aa\/one\/[0-9a-f]{24}$/);
  await a.delete("rich/x.txt");
  assert.equal(await text(b, "rich/x.txt"), "from b");
}));

test("s3: folder markers, .keep files and sweep markers are never listed, and a listing pages past 1000 objects", inWorld(async (w) => {
  const store = w.make();
  // what a web console's "Create folder" leaves behind, what ensureBucketLayout writes, and what a sweep that died leaves
  for (const marker of ["bulk/", "bulk/sub/", "bulk/.keep", "bulk/sub/.keep", ".keep", markerName("bulk/o0001")]) plant(w, marker);
  const names = Array.from({ length: 1050 }, (_, i) => `bulk/o${String(i).padStart(4, "0")}`);
  for (const name of names) plant(w, name, "x");
  await store.put("bulk/sub/real", "x");
  await store.put("bulk/not.keep", "x");
  const expected = ["bulk/not.keep", ...names, "bulk/sub/real"];
  w.fake.log.length = 0;
  assert.deepEqual(await keys(store, "bulk/", 5000), expected);
  assert.equal(w.fake.log.length, 2, "1057 names: two pages");
  assert.equal((await keys(store, "bulk/")).length, 1000, "the default limit");
  assert.deepEqual(await keys(store, "bulk/", 1001), expected.slice(0, 1001));
  assert.deepEqual(await keys(store, "bulk/", 3), expected.slice(0, 3), "markers do not count towards the limit");
  assert.deepEqual(await keys(store, "", 2), expected.slice(0, 2), "the bucket's own .keep and the .sweeps folder come first in key order, and are skipped");
  assert.deepEqual(await keys(store, "bulk/", 0), []);
  assert.equal(await text(store, "bulk/.keep"), "", "a marker is still an object — only listings hide it");
}));

test("s3 listAfter: a service that ignores the cursor still gives every key once, and an outage throws", inWorld(async (w) => {
  const names = Array.from({ length: 1100 }, (_, i) => `many/k${String(i).padStart(4, "0")}`);
  for (const n of names) plant(w, n, "x");
  const store = w.make();
  const after = async (key: string | null, limit: number) => (await store.listAfter("many/", key, limit)).map((o) => o.key);
  // Asked with the cursor, answered from the first key: what a smaller service may do.
  w.fake.before = (req) => { req.query.delete("start-after"); };
  assert.deepEqual(await after("many/k0004", 3), names.slice(5, 8));
  assert.deepEqual(await after("many/k1097", 10), names.slice(1098));
  // The second page of one answer fails.
  w.fake.before = (req) => (req.query.has("continuation-token") ? { status: 403, code: "AccessDenied" } : undefined);
  await assert.rejects(() => after(null, 1100), /refused to list "many\/"/);
  assert.equal((await after(null, 1000)).length, 1000, "the page that could be read is given when nothing more was asked for");
}));

test("s3: a key with characters that mean something in a URL, in XML or to a signature comes back exactly", inWorld(async (w) => {
  const store = w.make();
  const odd = ["enc/a b+c&d=e?f#g.txt", "enc/<tag> & \"quotes\" 'single'.txt", "enc/ünïcödé/日本語.md", "enc/100%/tilde~star*(paren)!.txt", "enc/semi;colon:at@comma,dollar$.txt"];
  for (const key of odd) await store.put(key, `bytes of ${key}`);
  assert.deepEqual(await keys(store, "enc/"), [...odd].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))), "listed in byte order, each name exactly as stored");
  for (const key of odd) {
    assert.equal(await text(store, key), `bytes of ${key}`);
    assert.ok(w.objects.has(key), `stored under its own name: ${key}`);
    await store.copy(key, `${key}.copy`);
    assert.equal(await text(store, `${key}.copy`), `bytes of ${key}`, "a copy names its source in a header, encoded once");
  }
  assert.deepEqual(await keys(store, "enc/a b+c&d=e?f#g"), ["enc/a b+c&d=e?f#g.txt", "enc/a b+c&d=e?f#g.txt.copy"], "and a prefix with the same characters finds them");
}));

/* ── signed URLs ── */

test("s3: a signed upload URL takes exactly the size and type it was made for, at its key, until it expires", inWorld(async (w) => {
  const store = w.make();
  const signed = (await store.signedPutUrl("skills/staging/u9/p0", { size: 5, contentType: "application/zip", expiresSec: 60 }))!;
  assert.deepEqual(signed.headers, { "content-type": "application/zip" }, "the one header the sender has to set itself");
  assert.ok(signed.url.startsWith(`${w.fake.endpoint}/${w.bucket}/skills/staging/u9/p0?`));
  assert.match(signed.url, /X-Amz-Expires=60&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&X-Amz-Signature=[0-9a-f]{64}$/);
  assert.ok(!signed.url.includes(w.key.secretAccessKey) && !signed.url.includes(encodeURIComponent(w.key.secretAccessKey)), "the secret is never in a URL");
  const send = (url: string, body: string, type = "application/zip", method = "PUT") => fetch(url, { method, headers: method === "PUT" ? { "content-type": type } : {}, body: method === "PUT" ? body : undefined }).then((r) => r.status);
  assert.equal(await send(signed.url, "123456"), 403, "one byte more than was signed");
  assert.equal(await send(signed.url, "1234"), 403, "one byte less");
  assert.equal(await send(signed.url, "12345", "text/html"), 403, "another content type");
  assert.equal(await send(signed.url.replace("/u9/p0?", "/u9/p1?"), "12345"), 403, "another key");
  assert.equal(await send(signed.url, "", undefined, "GET"), 403, "an upload URL does not read");
  assert.equal(await send(signed.url, "", undefined, "DELETE"), 403, "or delete");
  assert.equal(w.objects.size, 0);
  assert.equal(await send(signed.url, "12345"), 200);
  assert.equal(w.objects.get("skills/staging/u9/p0")?.contentType, "application/zip");
  assert.equal(await text(store, "skills/staging/u9/p0"), "12345");
  w.fake.clockOffsetMs = 61_000;
  assert.equal(await send(signed.url, "54321"), 403, "a minute later it is worth nothing");
  w.fake.clockOffsetMs = 0;
  assert.equal(await text(store, "skills/staging/u9/p0"), "12345");
}));

test("s3: a signed download URL forces a download under a safe name, and cannot be changed", inWorld(async (w) => {
  const store = w.make({ prefix: "ws/one" });
  const key = `skills/blobs/ab/${"ab".repeat(32)}`;
  await store.put(key, "<script>alert(1)</script>", "text/html");
  const url = (await store.signedGetUrl(key, { expiresSec: 300, filename: "../../evil\".html" }))!;
  assert.ok(url.startsWith(`${w.fake.endpoint}/${w.bucket}/ws/one/${key}?`), "the prefix is part of the signed path");
  assert.ok(url.includes(`X-Amz-Security-Token=${encodeURIComponent(w.key.sessionToken!)}`), "a temporary key's token travels in the URL");
  const res = await fetch(url);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "<script>alert(1)</script>");
  assert.equal(res.headers.get("content-disposition"), 'attachment; filename="evil_.html"');
  assert.equal(res.headers.get("content-type"), "application/octet-stream", "whatever type it was stored with");
  assert.equal((await fetch(url.replace("application%2Foctet-stream", "text%2Fhtml"))).status, 403, "asking for it as a page breaks the signature");
  assert.equal((await fetch(url.replace("evil_.html", "x.html"))).status, 403);
  assert.equal((await fetch(url.replace(/ab\?/, "ac?"))).status, 403, "another object");
  assert.equal((await fetch(url, { method: "PUT", body: "x" })).status, 403, "a download URL does not write");
  const plain = (await store.signedGetUrl(key, { expiresSec: 300 }))!;
  assert.equal((await fetch(plain)).headers.get("content-disposition"), 'attachment; filename="download"');
}, {}, { ...newKey(), sessionToken: randomBytes(40).toString("base64") }));

/* ── joining parts, and bodies that arrive in pieces ── */

const SMALL = { partBytes: 4096, minPartBytes: 1000 };
const isBytesRead = (r: FakeRequest) => r.method === "GET" && Boolean(r.key);
const isCopy = (r: FakeRequest) => r.method === "PUT" && r.headers["x-amz-copy-source"] !== undefined;

test("s3 compose: one part is copied, large parts are joined by the service, small parts pass through the app", inWorld(async (w) => {
  const store = w.make(SMALL);
  const stage = async (id: string, sizes: number[]) => {
    const parts: string[] = [];
    const chunks: Buffer[] = [];
    for (const [i, size] of sizes.entries()) {
      const bytes = randomBytes(size);
      await store.put(`skills/staging/${id}/p${i}`, bytes);
      parts.push(`skills/staging/${id}/p${i}`);
      chunks.push(bytes);
    }
    w.fake.log.length = 0;
    return { parts, whole: Buffer.concat(chunks) };
  };

  const one = await stage("u1", [10]);
  await store.compose(one.parts, "skills/staging/u1/whole", "application/zip");
  assert.ok(one.whole.equals((await store.get("skills/staging/u1/whole"))!));
  assert.equal(w.fake.log.filter(isCopy).length, 1);
  assert.equal(w.fake.log.filter(isBytesRead).length, 1, "only the test's own read: the part never came through the app");
  assert.equal(w.objects.get("skills/staging/u1/whole")?.contentType, "application/zip");

  const big = await stage("u2", [2000, 1500, 10]);
  await store.compose(big.parts, "skills/staging/u2/whole", "application/zip");
  assert.deepEqual(w.fake.log.filter((r) => r.query.has("uploads") || r.query.has("uploadId")).map((r) => `${r.method}${isCopy(r) ? " copy" : ""} ${r.query.get("partNumber") ?? (r.query.has("uploads") ? "start" : "finish")}`),
    ["POST start", "PUT copy 1", "PUT copy 2", "PUT copy 3", "POST finish"], "the service joined them: start, three copied parts, finish");
  assert.equal(w.fake.log.filter(isBytesRead).length, 0, "no byte of a part came through the app");
  assert.ok(big.whole.equals((await store.get("skills/staging/u2/whole"))!));
  assert.equal(w.objects.get("skills/staging/u2/whole")?.contentType, "application/zip");
  assert.deepEqual(await keys(store, "skills/staging/u2/"), ["skills/staging/u2/whole"], "the parts are gone");

  // S3 joins nothing smaller than its minimum (5 MiB there, 1000 bytes in this test) except as the last part.
  for (const [id, sizes] of [["u3", [2000, 10, 1500]], ["u4", [2000, 0, 1500]], ["u5", [10, 2000]]] as const) {
    const small = await stage(id, [...sizes]);
    await store.compose(small.parts, `skills/staging/${id}/whole`);
    assert.equal(w.fake.log.filter(isCopy).length, 0, `${id}: nothing the service could copy`);
    assert.equal(w.fake.log.filter(isBytesRead).length, sizes.length, `${id}: each part read once`);
    assert.ok(small.whole.equals((await store.get(`skills/staging/${id}/whole`))!), `${id}: joined in order`);
    assert.deepEqual(await keys(store, `skills/staging/${id}/`), [`skills/staging/${id}/whole`]);
  }
  assert.equal(w.fake.openUploads(), 0);
  assert.deepEqual(markersIn(w), []);
}, { minPartBytes: 1000 }));

test("s3 compose: a part copy that fails, or a part that vanishes, stops the upload — the whole file never appears, the parts stay", inWorld(async (w) => {
  const store = w.make(SMALL);
  const parts = ["skills/staging/u1/p0", "skills/staging/u1/p1", "skills/staging/u1/p2"];
  for (const p of parts) await store.put(p, randomBytes(1500));
  w.fake.before = (req) => (isCopy(req) && req.query.get("partNumber") === "2" ? { status: 500, code: "InternalError", message: "We encountered an internal error. Please try again." } : undefined);
  await assert.rejects(() => store.compose(parts, "skills/staging/u1/whole"), /could not join the parts of "skills\/staging\/u1\/whole" \(HTTP 500, InternalError\)/);
  assert.equal(w.fake.openUploads(), 0, "the unfinished upload was stopped, so its parts are not billed for ever");
  assert.deepEqual(await keys(store, "skills/staging/u1/"), parts);

  // Between the adapter's look at every part and its copy of the third, the third is deleted.
  w.fake.before = (req) => { if (isCopy(req) && req.query.get("partNumber") === "3") w.objects.delete(parts[2]); };
  await assert.rejects(() => store.compose(parts, "skills/staging/u1/whole"), /a part of "skills\/staging\/u1\/whole" does not exist/);
  assert.equal(w.fake.openUploads(), 0);
  assert.deepEqual(await keys(store, "skills/staging/u1/"), parts.slice(0, 2));
}, { minPartBytes: 1000 }));

test("s3 putStream: one request up to a part's size, a multipart upload beyond it, and never an empty last part", inWorld(async (w) => {
  const store = w.make(SMALL);
  const inChunks = (bytes: Buffer, chunk: number) => Readable.from((function* () { for (let at = 0; at < bytes.length; at += chunk) yield bytes.subarray(at, at + chunk); })());
  const partsOf = () => w.fake.log.filter((r) => r.method === "PUT" && r.query.has("partNumber")).map((r) => Number(r.headers["content-length"]));
  for (const [size, expected] of [[0, []], [4096, []], [4097, [4096, 1]], [8192, [4096, 4096]], [10_000, [4096, 4096, 1808]]] as const) {
    const blob = randomBytes(size);
    w.fake.log.length = 0;
    assert.deepEqual(await store.putStream("up/blob", inChunks(blob, 700), "application/zip"), { size });
    assert.deepEqual(partsOf(), expected, `${size} bytes`);
    assert.ok(blob.equals((await store.get("up/blob"))!), `${size} bytes come back exactly`);
    assert.equal(w.objects.get("up/blob")?.contentType, "application/zip");
  }
  // A body that fails after its first part is already in the bucket.
  const boom = new Error("this upload is larger than it said");
  const failing = Readable.from((async function* () { yield Buffer.alloc(6000, 1); throw boom; })());
  w.fake.log.length = 0;
  await assert.rejects(() => store.putStream("up/new", failing), (err) => err === boom);
  assert.deepEqual(partsOf(), [4096], "one part had been sent");
  assert.equal(w.fake.openUploads(), 0, "and the upload was stopped");
  assert.equal(await store.get("up/new"), null);
  assert.throws(() => w.make({ partBytes: 500, minPartBytes: 1000 }), /an upload part cannot be smaller than the smallest part the service accepts/);
}, { minPartBytes: 1000 }));

/* ── configuration ── */

const CONFIG_ENV = ["PHD_S3_BUCKET", "PHD_S3_REGION", "PHD_S3_ENDPOINT", "PHD_S3_PREFIX", "PHD_S3_ADDRESSING", "PHD_GCS_BUCKET", "PHD_GCS_PREFIX", "PHD_OBJECTS_BACKEND", "PHD_OBJECTS_DIR", "PHD_MODE", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"] as const;

/** Run `fn` with exactly these variables set (of the ones that decide where files go), then put everything back. */
async function withEnv<T>(vars: Partial<Record<(typeof CONFIG_ENV)[number], string>>, fn: () => T | Promise<T>): Promise<T> {
  const saved = CONFIG_ENV.map((n) => process.env[n]);
  for (const n of CONFIG_ENV) delete process.env[n];
  Object.assign(process.env, vars);
  resetConfigCache();
  resetStores();
  try { return await fn(); } finally {
    for (const [i, n] of CONFIG_ENV.entries()) { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; }
    resetConfigCache();
    resetStores();
  }
}

test("config: a bucket name chooses the kind of bucket; two names need a stated choice", async () => {
  const objects = (vars: Parameters<typeof withEnv>[0]) => withEnv(vars, () => loadConfig().objects);
  // Unchanged: Google Cloud Storage, and the local folder.
  assert.equal((await objects({})).backend, "fs");
  assert.equal((await objects({ PHD_MODE: "hosted" })).backend, "gcs", "hosted without any bucket still means Cloud Storage — and fails loudly there");
  assert.deepEqual(await objects({ PHD_GCS_BUCKET: "g-bucket", PHD_GCS_PREFIX: "/ws/one/" }), { backend: "gcs", bucket: "g-bucket", projectId: process.env.PHD_GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || undefined, prefix: "ws/one", dir: "objects" });
  // New: an S3 bucket.
  assert.deepEqual(await objects({ PHD_S3_BUCKET: "s-bucket" }), { backend: "s3", bucket: "s-bucket", prefix: undefined, region: undefined, endpoint: undefined, addressing: undefined, dir: "objects" });
  assert.equal((await objects({ PHD_S3_BUCKET: "s-bucket", PHD_MODE: "hosted" })).backend, "s3");
  assert.equal((await objects({ PHD_S3_BUCKET: "s-bucket", AWS_DEFAULT_REGION: "eu-west-1" })).region, "eu-west-1");
  assert.equal((await objects({ PHD_S3_BUCKET: "s-bucket", AWS_REGION: "ap-south-1", AWS_DEFAULT_REGION: "eu-west-1" })).region, "ap-south-1", "what Amazon's own hosts set");
  assert.equal((await objects({ PHD_S3_BUCKET: "s-bucket", AWS_REGION: "ap-south-1", PHD_S3_REGION: "us-west-2" })).region, "us-west-2", "the app's own variable wins");
  assert.deepEqual(await objects({ PHD_S3_BUCKET: "s-bucket", PHD_S3_ENDPOINT: "https://innoida.utho.io", PHD_S3_PREFIX: "/ws/one/", PHD_S3_ADDRESSING: "Virtual" }),
    { backend: "s3", bucket: "s-bucket", prefix: "ws/one", region: "us-east-1", endpoint: "https://innoida.utho.io", addressing: "virtual", dir: "objects" }, "a named service signs as us-east-1 unless told otherwise");
  await assert.rejects(() => objects({ PHD_S3_BUCKET: "s-bucket", PHD_S3_ADDRESSING: "auto" }), /PHD_S3_ADDRESSING="auto" is not "path" or "virtual"/);
  // Two buckets.
  await assert.rejects(() => objects({ PHD_S3_BUCKET: "s-bucket", PHD_GCS_BUCKET: "g-bucket" }), /both PHD_GCS_BUCKET and PHD_S3_BUCKET are set: say which bucket holds the files with PHD_OBJECTS_BACKEND=gcs or PHD_OBJECTS_BACKEND=s3/);
  assert.deepEqual(await withEnv({ PHD_S3_BUCKET: "s-bucket", PHD_GCS_BUCKET: "g-bucket", PHD_OBJECTS_BACKEND: "gcs" }, () => [loadConfig().objects.backend, loadConfig().objects.bucket]), ["gcs", "g-bucket"]);
  assert.deepEqual(await withEnv({ PHD_S3_BUCKET: "s-bucket", PHD_GCS_BUCKET: "g-bucket", PHD_OBJECTS_BACKEND: "s3" }, () => [loadConfig().objects.backend, loadConfig().objects.bucket]), ["s3", "s-bucket"]);
  await assert.rejects(() => objects({ PHD_OBJECTS_BACKEND: "azure" }), /PHD_OBJECTS_BACKEND/);
});

test("config: the S3 adapter says which variable is missing, and the app's own factory builds it", async () => {
  await withEnv({ PHD_OBJECTS_BACKEND: "s3" }, () => assert.throws(() => makeS3ObjectStore(), /^Error: PHD_S3_BUCKET is not set$/));
  await withEnv({ PHD_S3_BUCKET: "s-bucket" }, () => assert.throws(() => makeS3ObjectStore(), /^Error: PHD_S3_REGION is not set \(for Amazon S3, the region of the bucket, such as ap-south-1\)$/));
  await withEnv({ PHD_S3_BUCKET: "s-bucket", PHD_S3_ENDPOINT: "http://storage.invalid" }, () => assert.throws(() => makeS3ObjectStore(), /must start with https:\/\//));
  await withEnv({ PHD_S3_BUCKET: "s-bucket", AWS_REGION: "ap-south-1" }, () => assert.equal(makeS3ObjectStore().backend, "s3"));
  // End to end, the way the app runs: variables in, a working store out.
  const w = await world();
  try {
    await withEnv({ PHD_S3_BUCKET: w.bucket, PHD_S3_ENDPOINT: w.fake.endpoint, PHD_S3_PREFIX: "ws/one", AWS_ACCESS_KEY_ID: w.key.accessKeyId, AWS_SECRET_ACCESS_KEY: w.key.secretAccessKey }, async () => {
      const store = getObjectStore();
      await store.put("rich/a.txt", "through the factory");
      assert.equal(await text(store, "rich/a.txt"), "through the factory");
      assert.equal(store.backend, "s3");
      assert.deepEqual([...w.objects.keys()], ["ws/one/rich/a.txt"]);
    });
  } finally { await w.close(); }
});
