import "server-only";
import { RETRYABLE_ERR_FN_DEFAULT, Storage, type Bucket, type GetFilesOptions, type GetFilesResponse } from "@google-cloud/storage";
import { PassThroughClient } from "google-auth-library";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { loadConfig } from "../config";
import { byteCounter } from "./byteCounter";
import { Turns } from "./inTurn";
import { assertSignable, assertSweepable, cleanByteRange, cleanExpiry, cleanObjectKey, cleanObjectPrefix } from "./objectKey";
import type { ByteRange, ObjectListing, ObjectStat, ObjectStore, SignedPut } from "./types";

/**
 * Cloud Storage object store — the hosted counterpart of fsObjects.ts.
 *
 * >>> CREDENTIALS: Application Default Credentials, and nothing else. On Cloud Run that is the
 * service's own identity. On the Mac mini the launcher sets GOOGLE_APPLICATION_CREDENTIALS
 * to a private ADC file. On a development laptop use `gcloud auth application-default login`.
 * The identity needs
 * `roles/storage.objectUser` on the bucket — object-level permissions only; nothing here reads or
 * changes the bucket itself.
 *
 * >>> RESTRICTION (path-guard): every key goes through `cleanObjectKey` — the same function the
 * filesystem adapter uses — so one key names the same object on both backends.
 *
 * >>> RULE: `get` resolves null for "this object does not exist" and for NOTHING else. A refused
 * credential, a missing bucket or an outage throws — a caller that treats null as "not uploaded
 * yet" must never be told that about a file that is merely unreachable.
 */

/**
 * >>> WHY 32 MB: `put` sends the object in ONE request, held in memory (Cloud Run bills memory,
 * and its HTTP/1 request limit is 32 MiB — nothing larger can have arrived in a single upload
 * anyway). A bigger payload is a bug or needs a resumable, streamed upload — a different method,
 * not a bigger buffer.
 */
export const MAX_OBJECT_BYTES = 32 * 1024 * 1024;

/** How long a "the bucket exists" answer is trusted before a 404 is double-checked again. */
const BUCKET_SEEN_TTL_MS = 5 * 60_000;
const PAGE_SIZE = 1000;
/** Cloud Storage joins at most this many objects in one compose call. */
const COMPOSE_MAX_SOURCES = 32;
/** After a failed signing, how long both `signed*` methods answer null without trying again. */
const SIGN_OFF_MS = 10 * 60_000;
/** How often a request is sent again when the service is unwell, over about two seconds. */
const RETRIES = 3;
/** How long one try of a change waits for the service. The texts are small, and a page waits 30 seconds for its save. */
const CHANGE_MS = 10_000;

/** A file name that is safe inside a Content-Disposition header: plain ASCII, no quotes, no path. */
function downloadName(name: string | undefined): string {
  const cleaned = (name ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(0, 100);
  return cleaned || "download";
}

export interface GcsObjectStoreOptions {
  bucket: string;
  projectId?: string;
  /** Key prefix inside the bucket (no leading / trailing slash) — applied to every key, stripped from listings. */
  prefix?: string;
  /** For a test: a shorter `CHANGE_MS`. */
  changeMs?: number;
}

function httpStatus(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null;
  const e = err as { code?: unknown; status?: unknown; response?: { status?: unknown } };
  for (const v of [e.response?.status, e.status, e.code]) if (typeof v === "number") return v;
  return null;
}

export class GcsObjectStore implements ObjectStore {
  readonly backend = "gcs";
  private readonly bucket: Bucket;
  private readonly bucketName: string;
  /** "" or "<prefix>/" — prepended to every object name. */
  private readonly root: string;
  private bucketSeenAt = 0;
  /** True when STORAGE_EMULATOR_HOST is set: there is no key to sign with, so nothing is signed. */
  private readonly emulator: boolean;
  private signOffUntil = 0;
  private readonly turns = new Turns();
  private readonly changeMs: number;

  constructor(opts: GcsObjectStoreOptions) {
    if (!opts.bucket) throw new Error("PHD_GCS_BUCKET is not set");
    this.changeMs = opts.changeMs ?? CHANGE_MS;
    const prefix = opts.prefix ? cleanObjectPrefix(opts.prefix).replace(/\/+$/, "") : "";
    this.root = prefix ? `${prefix}/` : "";
    this.bucketName = opts.bucket;
    /*
      >>> WHY the emulator needs more than its env var: the SDK reads STORAGE_EMULATOR_HOST itself
      and points every request at it, but (v9) it still sends each request THROUGH its auth
      client — and with no credentials on the machine that fails before anything leaves the
      process ("Could not load the default credentials"). `PassThroughClient` is google-auth's
      own "no authentication" client, made for emulators. It is selected ONLY when the emulator
      variable is set, so a real bucket can never be reached unauthenticated by accident.
    */
    const emulator = Boolean(process.env.STORAGE_EMULATOR_HOST);
    this.emulator = emulator;
    /*
      >>> WHY the count is in the rule: the SDK (v9) puts its rule where its HTTP client would count the tries. So
      `maxRetries` alone is never looked at. A stand-in that always answers 503 was asked about 3,000 times
      in 6 seconds, and it went on (#card1655).
    */
    this.bucket = new Storage({
      retryOptions: { maxRetries: RETRIES, retryableErrorFn: (err) => RETRYABLE_ERR_FN_DEFAULT(err) && (err.config.retryConfig?.currentRetryAttempt ?? 0) < RETRIES },
      ...(opts.projectId ? { projectId: opts.projectId } : emulator ? { projectId: "demo-local" } : {}),
      ...(emulator ? { authClient: new PassThroughClient() } : {}),
    }).bucket(opts.bucket);
  }

  private name(key: string): string {
    return this.root + cleanObjectKey(key);
  }

  // fake-gcs-server can retain the original updated timestamp after a metadata PATCH.
  // Honor the touch we wrote in that case. A missing server timestamp still blocks deletion.
  private updated(meta: { updated?: string; metadata?: Record<string, unknown> }): number {
    const server = meta.updated ? Date.parse(meta.updated) : NaN;
    const touched = meta.metadata?.touched;
    if (!this.emulator || typeof touched !== "string") return server;
    const time = Date.parse(touched);
    return Number.isFinite(time) ? Math.max(server, time) : server;
  }

  /** A plain Error that says what to fix. Never carries the request (and so never a credential). */
  private explain(action: string, err: unknown): Error {
    const status = httpStatus(err);
    const b = JSON.stringify(this.bucketName);
    if (status === 401) return new Error(`Cloud Storage could not ${action}: no usable Google credentials (the app uses Application Default Credentials).`);
    if (status === 403) return new Error(`Cloud Storage refused to ${action}: the service account running this app needs roles/storage.objectUser on bucket ${b}.`);
    if (status === 404) return new Error(`Cloud Storage could not ${action}: bucket ${b} does not exist (the deploy script creates it; check PHD_GCS_BUCKET).`);
    const detail = err instanceof Error ? err.message.trim() : String(err);
    return new Error(`Cloud Storage could not ${action}${status ? ` (HTTP ${status})` : ""}: ${detail || "unknown error"}`);
  }

  /**
   * Called after a 404 on an OBJECT: is it the object that is missing, or the whole bucket?
   *
   * >>> WHY this exists: Cloud Storage answers 404 for both, and a mistyped PHD_GCS_BUCKET would
   * otherwise make every `get` resolve null — the whole workspace would look empty instead of
   * broken. One 1-result listing settles it (it needs only `storage.objects.list`, which the
   * object role already grants — `buckets.get` would need a broader role). The answer is
   * remembered for a few minutes, so a run of misses costs one extra request, not one each.
   */
  private async assertBucketExists(action: string): Promise<void> {
    if (Date.now() - this.bucketSeenAt < BUCKET_SEEN_TTL_MS) return;
    try {
      await this.bucket.getFiles({ maxResults: 1, autoPaginate: false });
    } catch (err) {
      throw this.explain(action, err);
    }
    this.bucketSeenAt = Date.now();
  }

  async put(key: string, data: Buffer | Uint8Array | string, contentType?: string): Promise<void> {
    const name = this.name(key);
    const body = typeof data === "string" ? Buffer.from(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (body.length > MAX_OBJECT_BYTES) {
      throw new Error(`object ${JSON.stringify(key)} is ${body.length} bytes — larger than the ${MAX_OBJECT_BYTES}-byte (32 MB) limit of a single upload`);
    }
    try {
      // >>> `resumable: false`: one request instead of three (start session, upload, finalise) — the
      // payload is already in memory and bounded, so there is nothing to resume.
      await this.bucket.file(name).save(body, { resumable: false, contentType: contentType || "application/octet-stream" });
    } catch (err) {
      throw this.explain(`write ${JSON.stringify(key)}`, err);
    }
    this.bucketSeenAt = Date.now();
  }

  /**
   * >>> WHY: the SDK waits for an answer without end, and the changes of one object wait for each other. One request that
   * nobody answered held up every later product note of this server (#card1655). The SDK's own `timeout` is no way out:
   * where it cuts off a write, the error reaches no caller and ends the process. A write that arrives after all is held
   * against the version that was read, like any other.
   */
  private async inTime<T>(action: string, work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Cloud Storage could not ${action}: it did not answer in time. Try again.`)), this.changeMs); });
    try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
  }

  /** Each version of an object has a number, its generation, and Cloud Storage stores the new bytes only over the one they were made from. */
  async change(key: string, next: (now: Buffer | null) => string, contentType?: string): Promise<void> {
    const name = this.name(key), action = `change ${JSON.stringify(key)}`;
    await this.turns.take(name, () => this.inTime(action, (async () => {
      let generation: string | number = 0, now: Buffer | null = null;       // 0: only while there is no such object
      try {
        const [meta] = await this.bucket.file(name).getMetadata();
        generation = meta.generation ?? 0;
        [now] = await this.bucket.file(name, { generation }).download();
      } catch (err) {
        if (httpStatus(err) !== 404) throw this.explain(action, err);
        if (generation) return false;                                       // another version since the first of the two requests
        await this.assertBucketExists(action);
      }
      const body = Buffer.from(next(now));
      try {
        await this.bucket.file(name).save(body, { resumable: false, contentType: contentType || "application/octet-stream", preconditionOpts: { ifGenerationMatch: generation } });
      } catch (err) {
        if (httpStatus(err) === 412 || httpStatus(err) === 429) return false;   // 429: this object was written too often just now
        throw this.explain(action, err);
      }
      this.bucketSeenAt = Date.now();
      return true;
    })()));
  }

  async get(key: string): Promise<Buffer | null> {
    let name: string;
    try { name = this.name(key); } catch { return null; }   // a key with nothing left in it names no object — the filesystem adapter's answer too
    try {
      const [bytes] = await this.bucket.file(name).download();
      this.bucketSeenAt = Date.now();
      return bytes;
    } catch (err) {
      if (httpStatus(err) !== 404) throw this.explain(`read ${JSON.stringify(key)}`, err);
    }
    await this.assertBucketExists(`read ${JSON.stringify(key)}`);
    return null;
  }

  async getHead(key: string, maxBytes: number): Promise<Buffer | null> {
    let name: string;
    try { name = this.name(key); } catch { return null; }
    const want = Math.max(0, Math.floor(maxBytes));
    try {
      // A ranged download: only the bytes asked for leave the bucket.
      const [bytes] = await this.bucket.file(name).download(want ? { start: 0, end: want - 1 } : {});
      this.bucketSeenAt = Date.now();
      return want ? bytes.subarray(0, want) : Buffer.alloc(0);
    } catch (err) {
      // 416: the object is empty — a range from byte 0 cannot be satisfied.
      if (httpStatus(err) === 416) return Buffer.alloc(0);
      if (httpStatus(err) !== 404) throw this.explain(`read ${JSON.stringify(key)}`, err);
    }
    await this.assertBucketExists(`read ${JSON.stringify(key)}`);
    return null;
  }

  async delete(key: string): Promise<void> {
    let name: string;
    try { name = this.name(key); } catch { return; }   // nothing it could name — nothing to delete
    try {
      await this.bucket.file(name).delete();
    } catch (err) {
      if (httpStatus(err) !== 404) throw this.explain(`delete ${JSON.stringify(key)}`, err);
      await this.assertBucketExists(`delete ${JSON.stringify(key)}`);   // already gone — fine, as long as the bucket is real
    }
  }

  async list(prefix: string, limit = 1000): Promise<ObjectListing[]> {
    return this.listAfter(prefix, null, limit);
  }

  /**
   * >>> WHY folder markers and `.keep` files are skipped: a bucket has no folders. The Cloud
   * Console draws one for a zero-byte object whose name ends in "/", and `ensureBucketLayout`
   * writes `<prefix>.keep` for the same purpose. Neither is something a caller stored, and the
   * filesystem adapter has no equivalent — returning them would make the two backends disagree.
   * >>> WHY `after` itself is skipped: `startOffset` includes the key it names. A walk that got its
   * last key back would never end.
   */
  async listAfter(prefix: string, after: string | null, limit: number): Promise<ObjectListing[]> {
    const full = this.root + cleanObjectPrefix(prefix);
    const out: ObjectListing[] = [];
    let page: GetFilesOptions | null = {
      prefix: full, autoPaginate: false, maxResults: PAGE_SIZE,
      ...(after ? { startOffset: this.root + after } : {}),
      fields: this.emulator ? "items(name,size,updated,metadata),nextPageToken" : "items(name,size,updated),nextPageToken",
    };
    try {
      while (page && out.length < limit) {
        const [files, next]: GetFilesResponse = await this.bucket.getFiles(page);
        for (const f of files) {
          if (f.name.endsWith("/") || f.name === ".keep" || f.name.endsWith("/.keep")) continue;
          if (after && f.name === this.root + after) continue;
          // >>> with `fields` set, the SDK (v9) hands back the bare API item instead of a File with
          // `.metadata` — the declared type does not say so. Read whichever shape arrived.
          const meta = "updated" in f ? f as { size?: string | number; updated?: string; metadata?: Record<string, unknown> } : f.metadata;
          out.push({ key: f.name.slice(this.root.length), size: Number(meta.size ?? 0), updatedAt: new Date(this.updated(meta) || 0).toISOString() });
          if (out.length >= limit) break;
        }
        page = next && "pageToken" in next && next.pageToken ? next : null;
      }
    } catch (err) {
      throw this.explain(`list ${JSON.stringify(prefix)}`, err);
    }
    this.bucketSeenAt = Date.now();
    return out;
  }

  async stat(key: string): Promise<ObjectStat | null> {
    let name: string;
    try { name = this.name(key); } catch { return null; }
    try {
      const [meta] = await this.bucket.file(name).getMetadata();
      this.bucketSeenAt = Date.now();
      return { size: Number(meta.size ?? 0), updatedAt: new Date(this.updated(meta) || 0).toISOString() };
    } catch (err) {
      if (httpStatus(err) !== 404) throw this.explain(`look up ${JSON.stringify(key)}`, err);
    }
    await this.assertBucketExists(`look up ${JSON.stringify(key)}`);
    return null;
  }

  /**
   * >>> HOW: a metadata-only update. Cloud Storage sets `updated` (what `stat` and `list` report)
   * whenever an object's metadata changes, and counts the change in `metageneration` — which is
   * what `deleteIfOlder` makes its delete conditional on. The bytes are not sent again.
   */
  async touch(key: string): Promise<boolean> {
    let name: string;
    try { name = this.name(key); } catch { return false; }
    try {
      await this.bucket.file(name).setMetadata({ metadata: { touched: new Date().toISOString() } });
      this.bucketSeenAt = Date.now();
      return true;
    } catch (err) {
      if (httpStatus(err) !== 404) throw this.explain(`touch ${JSON.stringify(key)}`, err);
    }
    await this.assertBucketExists(`touch ${JSON.stringify(key)}`);
    return false;
  }

  /**
   * >>> HOW "look and delete in one step" is done: the delete carries the generation and the
   * metageneration that were just read (`ifGenerationMatch`, `ifMetagenerationMatch`). A `put`
   * changes the first and a `touch` the second, so if either landed after the look, Cloud Storage
   * refuses the delete (412) and the object stays.
   * >>> RESTRICTION: an answer without `updated`, `generation` or `metageneration` is an error,
   * never "old" — a missing date must not read as 1970 here.
   */
  async deleteIfOlder(key: string, before: string): Promise<boolean> {
    const cutoff = Date.parse(before);
    if (!Number.isFinite(cutoff)) throw new Error(`deleteIfOlder: ${JSON.stringify(before)} is not a date`);
    let name: string;
    try { name = this.name(key); } catch { return false; }
    assertSweepable(cleanObjectKey(key));   // the same refusal on every backend — see SWEPT_PREFIXES (objectKey.ts)
    const file = this.bucket.file(name);
    let meta: { updated?: string; metadata?: Record<string, unknown>; generation?: string | number; metageneration?: string | number };
    try {
      [meta] = await file.getMetadata();
      this.bucketSeenAt = Date.now();
    } catch (err) {
      if (httpStatus(err) !== 404) throw this.explain(`look up ${JSON.stringify(key)}`, err);
      await this.assertBucketExists(`look up ${JSON.stringify(key)}`);
      return false;
    }
    const changed = this.updated(meta);
    if (!Number.isFinite(changed) || meta.generation === undefined || meta.metageneration === undefined) {
      throw new Error(`Cloud Storage did not say when ${JSON.stringify(key)} last changed, so it was not deleted.`);
    }
    if (changed >= cutoff) return false;
    try {
      await file.delete({ ifGenerationMatch: meta.generation, ifMetagenerationMatch: meta.metageneration });
      return true;
    } catch (err) {
      const status = httpStatus(err);
      if (status === 412 || status === 404) return false;   // changed, or removed, after the look: it is not ours to delete
      throw this.explain(`delete ${JSON.stringify(key)}`, err);
    }
  }

  async getRange(key: string, start: number, end: number): Promise<Buffer | null> {
    const r = cleanByteRange(start, end);
    let name: string;
    try { name = this.name(key); } catch { return null; }
    try {
      // >>> `decompress: false`: the bytes exactly as stored. Skill files are stored as they are and
      // checked against a SHA-256, so the SDK must never unpack one on the way out.
      const [bytes] = await this.bucket.file(name).download({ start: r.start, end: r.end, decompress: false });
      this.bucketSeenAt = Date.now();
      return bytes.subarray(0, r.end - r.start + 1);
    } catch (err) {
      // 416: the object ends before `start` (or is empty) — no bytes, which is not "no object".
      if (httpStatus(err) === 416) return Buffer.alloc(0);
      if (httpStatus(err) !== 404) throw this.explain(`read ${JSON.stringify(key)}`, err);
    }
    await this.assertBucketExists(`read ${JSON.stringify(key)}`);
    return null;
  }

  async openRead(key: string, range?: ByteRange): Promise<Readable | null> {
    const r = range ? cleanByteRange(range.start, range.end) : null;
    // >>> WHY a lookup first: a stream reports "no such object" only once someone reads it, by which
    // time a route has already sent its 200. Asking first lets the caller answer 404 properly.
    const st = await this.stat(key);
    if (!st) return null;
    if (st.size === 0 || (r && r.start >= st.size)) return Readable.from([]);
    const src = this.bucket.file(this.name(key)).createReadStream({
      decompress: false,
      ...(r ? { start: r.start, end: Math.min(r.end, st.size - 1) } : {}),
    });
    // >>> WHY the pass-through: an SDK stream error carries the request it failed on. Callers get
    // the same plain, fix-it Error every other method throws, and closing early stops the download.
    const out = new PassThrough();
    src.on("error", (err) => out.destroy(this.explain(`read ${JSON.stringify(key)}`, err)));
    out.on("close", () => src.destroy());
    src.pipe(out);
    return out;
  }

  async putStream(key: string, body: Readable, contentType?: string): Promise<{ size: number }> {
    const name = this.name(key);
    const count = byteCounter();
    let sourceError: unknown = null;
    body.once("error", (err) => { sourceError ??= err; });
    try {
      /*
        >>> `resumable: true`: the size is unknown and may be hundreds of megabytes, so the upload
        must survive a dropped connection. Cloud Storage creates the object only when a resumable
        upload is finalised — a stream that fails part-way leaves nothing under the key.
      */
      const file = this.bucket.file(name);
      const type = contentType || "application/octet-stream";
      await pipeline(body, count.stream, file.createWriteStream({ resumable: true, contentType: type }));
      // The emulator can discard the type supplied when a resumable upload starts.
      // Correct only the generation we just wrote, never an intervening replacement.
      if (this.emulator && file.metadata.contentType !== type && file.metadata.generation !== undefined) {
        await file.setMetadata({ contentType: type }, { ifGenerationMatch: file.metadata.generation });
      }
    } catch (err) {
      if (sourceError) throw sourceError;   // the caller's own error, unchanged — see the RULE in types.ts
      throw this.explain(`write ${JSON.stringify(key)}`, err);
    }
    this.bucketSeenAt = Date.now();
    return { size: count.size() };
  }

  async copy(from: string, to: string): Promise<void> {
    const src = this.name(from);
    const dst = this.name(to);
    try {
      await this.bucket.file(src).copy(this.bucket.file(dst));
      this.bucketSeenAt = Date.now();
      return;
    } catch (err) {
      if (httpStatus(err) !== 404) throw this.explain(`copy ${JSON.stringify(from)}`, err);
    }
    await this.assertBucketExists(`copy ${JSON.stringify(from)}`);
    throw new Error(`object ${JSON.stringify(from)} does not exist`);
  }

  /**
   * >>> WHY rounds: one compose call joins at most 32 objects. The first call joins the first 32
   * parts into `to`; each later call joins `to` itself plus the next 31 (Cloud Storage allows the
   * destination to be one of its own sources — that is how an object is appended to).
   * >>> RULE: if a round fails after `to` was written, `to` is deleted — it must never be left
   * holding the first half of a file under the name of the whole one.
   */
  async compose(parts: string[], to: string, contentType?: string): Promise<void> {
    if (!parts.length) throw new Error("compose needs at least one part");
    const names = parts.map((k) => this.name(k));
    const dst = this.name(to);
    const target = this.bucket.file(dst);
    // The SDK sends `metadata.contentType` of the destination as the joined object's type.
    target.metadata = { ...target.metadata, contentType: contentType || "application/octet-stream" };
    // The emulator returns a generic 500 on a missing source. Check there before
    // writing any rounds so an incomplete upload leaves every existing part intact.
    if (this.emulator) {
      for (const key of parts) if (!(await this.stat(key))) throw new Error(`a part of ${JSON.stringify(to)} does not exist`);
    }
    let written = false;
    try {
      for (let at = 0; at < names.length; ) {
        const take = written ? COMPOSE_MAX_SOURCES - 1 : COMPOSE_MAX_SOURCES;
        const round = names.slice(at, at + take);
        await this.bucket.combine(written ? [dst, ...round] : round, target);
        written = true;
        at += round.length;
      }
    } catch (err) {
      if (written) await target.delete().catch(() => {});
      if (httpStatus(err) !== 404) throw this.explain(`join the parts of ${JSON.stringify(to)}`, err);
      await this.assertBucketExists(`join the parts of ${JSON.stringify(to)}`);
      throw new Error(`a part of ${JSON.stringify(to)} does not exist`);
    }
    this.bucketSeenAt = Date.now();
    for (const [i, k] of parts.entries()) if (names[i] !== dst) await this.delete(k);
  }

  /*
    ── signed URLs ──
    >>> WHY they exist: Cloud Run accepts at most 32 MiB in one request, and every byte that goes
    through the app is paid for twice (memory in, egress out). A signed URL lets the browser or
    the CLI talk to the bucket directly for the large part of an upload or download.

    >>> WHY null instead of an error: signing needs the service account to be allowed to sign as
    itself (roles/iam.serviceAccountTokenCreator on itself — the deploy script grants it). When
    it is not, or on the emulator, the answer is null and the caller sends the bytes through the
    app instead: slower, but it works. The failure is remembered for ten minutes so a bucket
    that cannot sign costs one failed call, not one per file.

    >>> RESTRICTION: `assertSignable` (objectKey.ts) fixes the only two prefixes a URL can be made
    for; an upload URL also fixes the exact size and the content type, so it cannot be used to
    store something else, or more of it.
  */
  async signedPutUrl(key: string, o: { size: number; contentType: string; expiresSec: number }): Promise<SignedPut | null> {
    const cleaned = assertSignable("put", key);
    const expiresSec = cleanExpiry(o.expiresSec);
    if (!Number.isSafeInteger(o.size) || o.size < 0) throw new RangeError("a signed upload names its exact size in bytes");
    if (this.emulator || Date.now() < this.signOffUntil) return null;
    const range = `${o.size},${o.size}`;
    try {
      const [url] = await this.bucket.file(this.root + cleaned).getSignedUrl({
        version: "v4",
        action: "write",
        expires: Date.now() + expiresSec * 1000,
        contentType: o.contentType,
        extensionHeaders: { "x-goog-content-length-range": range },
      });
      return { url, headers: { "content-type": o.contentType, "x-goog-content-length-range": range } };
    } catch {
      this.signOffUntil = Date.now() + SIGN_OFF_MS;
      return null;
    }
  }

  async signedGetUrl(key: string, o: { expiresSec: number; filename?: string }): Promise<string | null> {
    const cleaned = assertSignable("get", key);
    const expiresSec = cleanExpiry(o.expiresSec);
    if (this.emulator || Date.now() < this.signOffUntil) return null;
    try {
      // >>> forced download, generic type: a stored file is never rendered by a browser from the
      // bucket's own origin, whatever its bytes look like.
      const [url] = await this.bucket.file(this.root + cleaned).getSignedUrl({
        version: "v4",
        action: "read",
        expires: Date.now() + expiresSec * 1000,
        responseDisposition: `attachment; filename="${downloadName(o.filename)}"`,
        responseType: "application/octet-stream",
      });
      return url;
    } catch {
      this.signOffUntil = Date.now() + SIGN_OFF_MS;
      return null;
    }
  }

  /**
   * Not asked here: the deploy uses a Cloud Storage bucket only when it PREVENTS public access
   * (deploy/deploy.sh `bucket_problems`), which no later grant can undo — stronger than a probe.
   */
  async publicAccess(): Promise<null> {
    return null;
  }
}

/** The Cloud Storage ObjectStore the config describes (`PHD_GCS_BUCKET`, optional `PHD_GCS_PREFIX`). */
export function makeGcsObjectStore(): ObjectStore {
  const { bucket, projectId, prefix } = loadConfig().objects;
  if (!bucket) throw new Error("PHD_GCS_BUCKET is not set");
  return new GcsObjectStore({ bucket, projectId, prefix });
}
