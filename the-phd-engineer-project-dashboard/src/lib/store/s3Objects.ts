import "server-only";
import { randomBytes } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { loadConfig } from "../config";
import { compareStrings } from "./docs";
import { Turns } from "./inTurn";
import {
  assertSignable, assertSweepable, cleanByteRange, cleanExpiry, cleanObjectKey, cleanObjectPrefix, isSweptKey, SWEEP_MARKER_PREFIX,
} from "./objectKey";
import { canonicalQuery, EMPTY_SHA256, presignedQuery, sha256Hex, signedHeaders, uriEncode, type SigV4Credentials } from "./sigv4";
import type { ByteRange, ObjectListing, ObjectStat, ObjectStore, PublicAccess, SignedPut } from "./types";

/**
 * S3 object store: Amazon S3, and every store that speaks the same protocol (Utho object
 * storage, MinIO, Ceph). The third adapter beside fsObjects.ts and gcsObjects.ts.
 *
 * >>> WHY no SDK: the dashboard takes no new package for this. The protocol is plain HTTP with a
 * signed header (sigv4.ts) and small XML answers, and Node's own `fetch` sends it.
 *
 * >>> CREDENTIALS: an access key, read at the moment of each request from the variables every
 * AWS tool uses (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` for a
 * temporary key). They are never copied into the config object and never written to an error.
 * The key needs s3:GetObject, s3:PutObject, s3:DeleteObject and s3:AbortMultipartUpload on the
 * bucket's objects and s3:ListBucket on the bucket. Nothing here reads or changes the bucket
 * itself.
 *
 * >>> RESTRICTION (path-guard): every key goes through `cleanObjectKey`, the same function the
 * other two adapters use, so one key names the same object on all three.
 *
 * >>> RULE: `get` resolves null for "this object does not exist" and for NOTHING else. A refused
 * key, a missing bucket, a wrong region or an outage throws.
 *
 * >>> NOT RUN AGAINST A REAL SERVICE: this adapter is tested against an in-process stand-in
 * (test/fakeS3.ts) that checks every signature. It has not been run against Amazon S3 or Utho
 * from the build machine. deploy/CLOUDS.md says how to check it against a real bucket.
 */

/** `put` sends one request held in memory, like the Cloud Storage adapter. Bigger objects go through `putStream`. */
export const MAX_OBJECT_BYTES = 32 * 1024 * 1024;

/** S3's own rule: every part of a multipart upload but the last is at least 5 MiB. */
const S3_MIN_PART_BYTES = 5 * 1024 * 1024;
/** S3's own rule: one copy request moves at most 5 GiB. */
const S3_MAX_COPY_BYTES = 5 * 1024 * 1024 * 1024;
const S3_MAX_PARTS = 10_000;
const PAGE_SIZE = 1000;
const BUCKET_SEEN_TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 60_000;
/** A whole object of up to 32 MB, or one 8 MiB part, on a slow line. */
const BODY_TIMEOUT_MS = 180_000;
/** Joining the parts of a large upload can take minutes on the service's side. */
const COMPLETE_TIMEOUT_MS = 600_000;
/** Answers that mean "try again": the service's own advice for these codes. */
const RETRY_STATUS = new Set([500, 502, 503, 504]);

/** A file name that is safe inside a Content-Disposition header: plain ASCII, no quotes, no path. */
function downloadName(name: string | undefined): string {
  const cleaned = (name ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(0, 100);
  return cleaned || "download";
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/* ── the small amount of XML the protocol answers with ── */

function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const code = e[1] === "x" ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The text of the first `<name>…</name>`, or null. Tag names here never nest inside themselves. */
function xmlTag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? unescapeXml(m[1]) : null;
}

function xmlBlocks(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]);
}

/** A key from a listing asked for with `encoding-type=url`: `+` is a space, the rest is percent-encoded. */
function decodeListedKey(raw: string): string {
  const text = unescapeXml(raw);
  try { return decodeURIComponent(text.replace(/\+/g, " ")); } catch { return text; }
}

/* ── where requests go ── */

export interface S3Place {
  bucket: string;
  /** The region requests are signed for. */
  region: string;
  /** The origin of an S3-compatible service, such as `https://innoida.utho.io`. Leave out for Amazon S3. */
  endpoint?: string;
  /** `path`: `<endpoint>/<bucket>/<key>`. `virtual`: `<bucket>.<endpoint>/<key>`. */
  addressing?: "path" | "virtual";
}

export interface S3Target {
  /** `https://host[:port]`: what the URL starts with. */
  origin: string;
  /** The Host header, which is part of every signature. */
  host: string;
  /** "" or `/<bucket>`: what every path starts with. */
  base: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Where a bucket is reached, from the four settings. Pure, so the choice can be tested without a network.
 *
 * >>> RULE: plain `http://` is accepted only for this machine itself (a local MinIO, the tests).
 * Anything else must be `https://`: the signature protects the request from being changed, not
 * from being read, so the bytes of every file would cross the network in the clear.
 * >>> WHY Amazon defaults to the bucket-in-the-host form and a named endpoint to the
 * bucket-in-the-path form: Amazon asks for the first; a self-run or smaller service always
 * answers the second, and only sometimes the first. A bucket name with a dot in it uses the
 * path form on Amazon too, because the dot would not match Amazon's certificate.
 */
export function s3Target(p: S3Place): S3Target {
  if (!p.bucket) throw new Error("PHD_S3_BUCKET is not set");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/.test(p.bucket)) {
    throw new Error(`PHD_S3_BUCKET=${JSON.stringify(p.bucket)} is not a bucket name (3 to 63 letters, digits, dots, hyphens)`);
  }
  if (!/^[a-z0-9-]{1,40}$/.test(p.region)) {
    throw new Error(`PHD_S3_REGION=${JSON.stringify(p.region)} is not a region name (for Amazon, one like "ap-south-1")`);
  }
  if (p.addressing !== undefined && p.addressing !== "path" && p.addressing !== "virtual") {
    throw new Error(`PHD_S3_ADDRESSING=${JSON.stringify(p.addressing)} is not "path" or "virtual"`);
  }
  if (!p.endpoint) {
    const virtual = (p.addressing ?? (p.bucket.includes(".") ? "path" : "virtual")) === "virtual";
    const host = virtual ? `${p.bucket}.s3.${p.region}.amazonaws.com` : `s3.${p.region}.amazonaws.com`;
    return { origin: `https://${host}`, host, base: virtual ? "" : `/${p.bucket}` };
  }
  let u: URL;
  try { u = new URL(p.endpoint); } catch { throw new Error(`PHD_S3_ENDPOINT=${JSON.stringify(p.endpoint)} is not a URL (expected something like https://storage.example.com)`); }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) {
    throw new Error("PHD_S3_ENDPOINT is only the address of the service (https://host), with no path, no question mark and no user name. The bucket goes in PHD_S3_BUCKET.");
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(u.hostname))) {
    throw new Error("PHD_S3_ENDPOINT must start with https:// (plain http:// is accepted only for localhost)");
  }
  const virtual = (p.addressing ?? "path") === "virtual";
  const host = virtual ? `${p.bucket}.${u.host}` : u.host;
  return { origin: `${u.protocol}//${host}`, host, base: virtual ? "" : `/${p.bucket}` };
}

/** The access key in the process environment, or null when there is none. Read on every call, kept nowhere. */
export async function environmentCredentials(): Promise<SigV4Credentials | null> {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();
  if (!accessKeyId || !secretAccessKey) return null;
  const sessionToken = process.env.AWS_SESSION_TOKEN?.trim();
  return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) };
}

export interface S3ObjectStoreOptions extends S3Place {
  /** Key prefix inside the bucket (no leading / trailing slash): applied to every key, stripped from listings. */
  prefix?: string;
  /** Where the access key comes from. Default: the process environment. */
  credentials?: () => Promise<SigV4Credentials | null>;
  /* ── the numbers below exist so a test can make them small; production uses the defaults ── */
  /** Size of the parts `putStream` uploads. */
  partBytes?: number;
  /** The smallest part the service joins by copying (all parts but the last). */
  minPartBytes?: number;
  /** After writing its marker, how long a sweep may take before it must give up on a key. */
  sweepHoldMs?: number;
  /** How old a sweep's marker is before a writer stops waiting for it. */
  markerStaleMs?: number;
  /** How often a writer looks again while a sweep's marker is fresh. */
  pollMs?: number;
  /** Requests tried again after an outage answer or a dropped connection (0 = never). */
  retries?: number;
  /** How long the questions of a stranger in `publicAccess` may take, unless the caller has more time. All three are asked at once. */
  strangerMs?: number;
}

interface Head { size: number; modified: number; contentType: string | null }
interface Listed { name: string; size: number; modified: number }
interface Ask {
  method: string;
  /** The full object name (prefix included). Leave out for a request to the bucket itself. */
  name?: string;
  query?: Array<readonly [string, string]>;
  headers?: Record<string, string>;
  body?: Buffer;
  timeoutMs?: number;
  /** false for a request that must not be sent twice. */
  retry?: boolean;
  /** Sent with no signature: the way somebody asks who does not hold the key (`publicAccess`). */
  anonymous?: boolean;
  signal?: AbortSignal;
}

export class S3ObjectStore implements ObjectStore {
  readonly backend = "s3";
  private readonly target: S3Target;
  private readonly bucketName: string;
  private readonly region: string;
  /** "" or "<prefix>/", prepended to every object name. */
  private readonly root: string;
  private readonly credentials: () => Promise<SigV4Credentials | null>;
  private readonly partBytes: number;
  private readonly minPartBytes: number;
  private readonly sweepHoldMs: number;
  private readonly markerStaleMs: number;
  private readonly pollMs: number;
  private readonly retries: number;
  private readonly strangerMs: number;
  private bucketSeenAt = 0;
  private readonly turns = new Turns();
  /** The service refuses a write with a condition. Not every one knows them. */
  private noConditions = false;

  constructor(opts: S3ObjectStoreOptions) {
    this.target = s3Target(opts);
    this.bucketName = opts.bucket;
    this.region = opts.region;
    const prefix = opts.prefix ? cleanObjectPrefix(opts.prefix).replace(/\/+$/, "") : "";
    this.root = prefix ? `${prefix}/` : "";
    this.credentials = opts.credentials ?? environmentCredentials;
    this.partBytes = opts.partBytes ?? 8 * 1024 * 1024;
    this.minPartBytes = opts.minPartBytes ?? S3_MIN_PART_BYTES;
    this.sweepHoldMs = opts.sweepHoldMs ?? 10_000;
    this.markerStaleMs = opts.markerStaleMs ?? 120_000;
    this.pollMs = opts.pollMs ?? 250;
    this.retries = opts.retries ?? 2;
    this.strangerMs = opts.strangerMs ?? 5_000;
    if (this.partBytes < this.minPartBytes) throw new Error("an upload part cannot be smaller than the smallest part the service accepts");
  }

  private name(key: string): string {
    return this.root + cleanObjectKey(key);
  }

  private pathOf(name?: string): string {
    return name === undefined ? this.target.base || "/" : `${this.target.base}/${uriEncode(name, true)}`;
  }

  /* ── errors: what to fix, never the request ── */

  /**
   * A plain Error that says what to fix.
   * >>> RESTRICTION: it is built from the status, the service's error CODE and its one-line
   * message only. The rest of an error answer can repeat the access key id and the text that
   * was signed, so it is never copied.
   */
  private explain(action: string, status: number, code: string | null, message: string | null, bucketRegion?: string | null): Error {
    const b = JSON.stringify(this.bucketName);
    const where = `S3 storage (${this.target.host})`;
    if (code === "NoSuchBucket") {
      return new Error(`${where} could not ${action}: bucket ${b} does not exist there (check PHD_S3_BUCKET, PHD_S3_REGION and PHD_S3_ENDPOINT).`);
    }
    if (code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch") {
      return new Error(`${where} could not ${action}: the access key was not accepted (check AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY; a secret with one wrong character fails exactly like this).`);
    }
    if (code === "ExpiredToken" || code === "TokenRefreshRequired" || code === "InvalidToken") {
      return new Error(`${where} could not ${action}: the temporary access key has expired or is not valid (AWS_SESSION_TOKEN).`);
    }
    if (code === "RequestTimeTooSkewed") {
      return new Error(`${where} could not ${action}: this machine's clock is too far from the real time for a signed request. Set the clock.`);
    }
    if (code === "PermanentRedirect" || code === "AuthorizationHeaderMalformed" || code === "IllegalLocationConstraintException" || status === 301 || status === 307) {
      const hint = bucketRegion ? ` The service says the bucket is in ${JSON.stringify(bucketRegion)}.` : "";
      return new Error(`${where} could not ${action}: bucket ${b} is not in region ${JSON.stringify(this.region)}, or not at this address.${hint} Set PHD_S3_REGION (and PHD_S3_ENDPOINT for a service other than Amazon).`);
    }
    if (code === "AccessDenied" || code === "AllAccessDisabled" || status === 403) {
      // An answer without a body (every answer to a HEAD) does not say which of the two it is.
      const key = code ? "" : " Either the access key itself is wrong (check AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY), or it lacks a permission.";
      return new Error(`${where} refused to ${action}.${key} The access key this app runs with needs s3:GetObject, s3:PutObject, s3:DeleteObject and s3:AbortMultipartUpload on the objects of bucket ${b}, and s3:ListBucket on the bucket.`);
    }
    if (status === 404 && !code) {
      return new Error(`${where} could not ${action}: bucket ${b} was not found there (check PHD_S3_BUCKET, PHD_S3_REGION and PHD_S3_ENDPOINT).`);
    }
    const detail = (message ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    return new Error(`${where} could not ${action} (HTTP ${status}${code ? `, ${code}` : ""})${detail ? `: ${detail.replace(/\.$/, "")}` : ""}.`);
  }

  /** The error for an answer that is not what the caller hoped for. Reads the body, so call it at most once per answer. */
  private async fail(action: string, res: Response): Promise<Error> {
    const body = await res.text().catch(() => "");
    return this.explain(action, res.status, xmlTag(body, "Code"), xmlTag(body, "Message"), res.headers.get("x-amz-bucket-region"));
  }

  /** The error for a request that got no answer at all. */
  private unreachable(action: string, err: unknown): Error {
    const e = err as { name?: unknown; cause?: { code?: unknown; message?: unknown } } | null;
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    const why = timedOut ? "no answer in time" : String(e?.cause?.code ?? e?.cause?.message ?? "the connection failed");
    return new Error(`S3 storage (${this.target.host}) could not ${action}: ${why}.`);
  }

  /* ── one request ── */

  /**
   * Sign and send one request. Resolves with whatever the service answered; rejects only when
   * there is no access key or no answer.
   * >>> WHY `redirect: "manual"`: a redirect from S3 means "wrong region or address". Following
   * it would send a signature made for another host, which fails with a less clear message.
   */
  private async send(action: string, ask: Ask): Promise<Response> {
    const creds = ask.anonymous ? null : await this.credentials();
    if (!creds && !ask.anonymous) {
      throw new Error(`S3 storage could not ${action}: there is no access key. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (for Utho, the access key and secret key made for the bucket).`);
    }
    const path = this.pathOf(ask.name);
    const query = ask.query ?? [];
    const url = `${this.target.origin}${path}${query.length ? `?${canonicalQuery(query)}` : ""}`;
    const attempts = ask.retry === false ? 1 : this.retries + 1;
    for (let attempt = 1; ; attempt++) {
      // Signed afresh for every attempt: a signature carries the time it was made.
      const headers = creds ? signedHeaders({
        method: ask.method, host: this.target.host, path, query, headers: ask.headers,
        payloadHash: ask.body ? sha256Hex(ask.body) : EMPTY_SHA256, region: this.region, credentials: creds,
      }) : ask.headers;
      let res: Response;
      try {
        res = await fetch(url, {
          method: ask.method,
          headers,
          body: ask.body ? new Uint8Array(ask.body.buffer, ask.body.byteOffset, ask.body.byteLength) as Uint8Array<ArrayBuffer> : undefined,
          redirect: "manual",
          signal: ask.signal ?? AbortSignal.timeout(ask.timeoutMs ?? REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        if (attempt >= attempts || ask.signal?.aborted) throw this.unreachable(action, err);
        await sleep(150 * 4 ** (attempt - 1));
        continue;
      }
      if (RETRY_STATUS.has(res.status) && attempt < attempts) {
        await res.arrayBuffer().catch(() => {});
        await sleep(150 * 4 ** (attempt - 1));
        continue;
      }
      return res;
    }
  }

  /**
   * After a 404: null when it is the OBJECT that is missing, an error when it is the bucket.
   * >>> WHY this exists: a mistyped bucket name answers 404 too. Without the check every `get`
   * would resolve null and the whole workspace would look empty instead of broken. The answer
   * names which of the two it is when it has a body; a HEAD has none, so one 1-key listing
   * settles it, remembered for a few minutes.
   */
  private async missing(action: string, res: Response): Promise<null> {
    if (res.status !== 404) throw await this.fail(action, res);
    const body = await res.text().catch(() => "");
    const code = xmlTag(body, "Code");
    if (code === "NoSuchKey") { this.bucketSeenAt = Date.now(); return null; }
    if (code) throw this.explain(action, 404, code, xmlTag(body, "Message"));
    await this.assertBucketExists(action);
    return null;
  }

  private async assertBucketExists(action: string): Promise<void> {
    if (Date.now() - this.bucketSeenAt < BUCKET_SEEN_TTL_MS) return;
    const res = await this.send(action, { method: "GET", query: [["list-type", "2"], ["max-keys", "1"]] });
    if (res.status !== 200) throw await this.fail(action, res);
    await res.arrayBuffer().catch(() => {});
    this.bucketSeenAt = Date.now();
  }

  /** The bytes of an answer, exactly as stored. */
  private async bytes(action: string, res: Response): Promise<Buffer> {
    /*
      >>> WHY an encoded answer is refused: `fetch` unpacks a gzip-encoded answer by itself, so the
      bytes would no longer be the stored ones (and a hash check on them would fail for the
      wrong reason). This app never stores an object with a content encoding, so one that has
      it was not written by this app.
    */
    if (res.headers.get("content-encoding")) {
      await res.arrayBuffer().catch(() => {});
      throw new Error(`S3 storage could not ${action}: the object is stored with a content encoding, which this app never writes.`);
    }
    try { return Buffer.from(await res.arrayBuffer()); } catch (err) { throw this.unreachable(action, err); }
  }

  private async head(action: string, name: string): Promise<Head | null> {
    const res = await this.send(action, { method: "HEAD", name });
    if (res.status === 200) {
      this.bucketSeenAt = Date.now();
      const modified = res.headers.get("last-modified");
      return { size: Number(res.headers.get("content-length") ?? 0), modified: modified ? Date.parse(modified) : Number.NaN, contentType: res.headers.get("content-type") };
    }
    return this.missing(action, res);
  }

  private async putRaw(action: string, name: string, body: Buffer, contentType: string): Promise<void> {
    const res = await this.send(action, { method: "PUT", name, body, headers: { "content-type": contentType }, timeoutMs: BODY_TIMEOUT_MS });
    if (res.status !== 200) throw await this.fail(action, res);
    await res.arrayBuffer().catch(() => {});
    this.bucketSeenAt = Date.now();
  }

  /**
   * One page after another of everything whose name starts with `fullPrefix` (and comes after the
   * name `startAfter`), in key order, with the service's own clock.
   */
  private async *pages(action: string, fullPrefix: string, startAfter = ""): AsyncGenerator<{ items: Listed[]; serverNow: number }> {
    let token: string | null = null;
    do {
      const query: Array<readonly [string, string]> = [["list-type", "2"], ["encoding-type", "url"], ["max-keys", String(PAGE_SIZE)]];
      if (fullPrefix) query.push(["prefix", fullPrefix]);
      if (token) query.push(["continuation-token", token]);
      else if (startAfter) query.push(["start-after", startAfter]);
      const res = await this.send(action, { method: "GET", query });
      if (res.status !== 200) throw await this.fail(action, res);
      const xml = await res.text();
      this.bucketSeenAt = Date.now();
      const date = res.headers.get("date");
      const serverNow = date && Number.isFinite(Date.parse(date)) ? Date.parse(date) : Date.now();
      const items = xmlBlocks(xml, "Contents").map((c) => ({
        name: decodeListedKey(/<Key>([\s\S]*?)<\/Key>/.exec(c)?.[1] ?? ""),
        size: Number(xmlTag(c, "Size") ?? 0),
        modified: Date.parse(xmlTag(c, "LastModified") ?? ""),
      }));
      yield { items, serverNow };
      token = xmlTag(xml, "IsTruncated") === "true" ? xmlTag(xml, "NextContinuationToken") : null;
    } while (token);
  }

  /* ── the plain methods ── */

  async put(key: string, data: Buffer | Uint8Array | string, contentType?: string): Promise<void> {
    const cleaned = cleanObjectKey(key);
    const body = typeof data === "string" ? Buffer.from(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (body.length > MAX_OBJECT_BYTES) {
      throw new Error(`object ${JSON.stringify(key)} is ${body.length} bytes — larger than the ${MAX_OBJECT_BYTES}-byte (32 MB) limit of a single upload`);
    }
    const action = `write ${JSON.stringify(key)}`;
    await this.keptThroughSweep(action, cleaned, () => this.putRaw(action, this.root + cleaned, body, contentType || "application/octet-stream"));
  }

  /** The ETag names the bytes that were read, and the service stores the new ones only over those. */
  async change(key: string, next: (now: Buffer | null) => string, contentType?: string): Promise<void> {
    const name = this.name(key), action = `change ${JSON.stringify(key)}`;
    await this.turns.take(name, async () => {
      const was = await this.send(action, { method: "GET", name, timeoutMs: BODY_TIMEOUT_MS });
      const now = was.status === 200 ? await this.bytes(action, was) : await this.missing(action, was), etag = was.headers.get("etag");
      const condition: Record<string, string> = now === null ? { "if-none-match": "*" } : etag ? { "if-match": etag } : {};
      const headers = { "content-type": contentType || "application/octet-stream" }, body = Buffer.from(next(now));
      const put = (more: Record<string, string>) => this.send(action, { method: "PUT", name, body, headers: { ...headers, ...more }, timeoutMs: BODY_TIMEOUT_MS });
      let res = await put(this.noConditions ? {} : condition);
      if (res.status === 501 && !this.noConditions) { this.noConditions = true; res = await put({}); }
      if (res.status === 412 || res.status === 409) return false;           // 409: two such writes at the very same moment
      if (res.status === 404 && now !== null) { await this.missing(action, res); return false; }   // deleted since it was read
      if (res.status !== 200) throw await this.fail(action, res);
      await res.arrayBuffer().catch(() => {});
      this.bucketSeenAt = Date.now();
      return true;
    });
  }

  async get(key: string): Promise<Buffer | null> {
    let name: string;
    try { name = this.name(key); } catch { return null; }   // a key with nothing left in it names no object
    const action = `read ${JSON.stringify(key)}`;
    const res = await this.send(action, { method: "GET", name, timeoutMs: BODY_TIMEOUT_MS });
    if (res.status !== 200) return this.missing(action, res);
    this.bucketSeenAt = Date.now();
    return this.bytes(action, res);
  }

  private async range(key: string, start: number, end: number): Promise<Buffer | null> {
    let name: string;
    try { name = this.name(key); } catch { return null; }
    const action = `read ${JSON.stringify(key)}`;
    const res = await this.send(action, { method: "GET", name, headers: { range: `bytes=${start}-${end}` }, timeoutMs: BODY_TIMEOUT_MS });
    if (res.status === 206) { this.bucketSeenAt = Date.now(); return (await this.bytes(action, res)).subarray(0, end - start + 1); }
    if (res.status === 200) {
      // The service sent the whole object instead of the slice. A small one is cut here; a large one is refused, not held in memory.
      if (Number(res.headers.get("content-length") ?? 0) > MAX_OBJECT_BYTES) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`S3 storage could not ${action}: the service ignored the byte range that was asked for.`);
      }
      this.bucketSeenAt = Date.now();
      return (await this.bytes(action, res)).subarray(start, end + 1);
    }
    // 416: the object ends before `start` (or is empty): no bytes, which is not "no object".
    if (res.status === 416) { await res.arrayBuffer().catch(() => {}); this.bucketSeenAt = Date.now(); return Buffer.alloc(0); }
    return this.missing(action, res);
  }

  async getHead(key: string, maxBytes: number): Promise<Buffer | null> {
    const want = Math.max(0, Math.floor(maxBytes));
    if (!want) return (await this.stat(key)) ? Buffer.alloc(0) : null;
    return this.range(key, 0, want - 1);
  }

  async getRange(key: string, start: number, end: number): Promise<Buffer | null> {
    const r = cleanByteRange(start, end);
    return this.range(key, r.start, r.end);
  }

  async delete(key: string): Promise<void> {
    let name: string;
    try { name = this.name(key); } catch { return; }   // nothing it could name, nothing to delete
    const action = `delete ${JSON.stringify(key)}`;
    const res = await this.send(action, { method: "DELETE", name });
    if (res.status === 204 || res.status === 200) { await res.arrayBuffer().catch(() => {}); return; }
    await this.missing(action, res);   // already gone is fine, as long as the bucket is real
  }

  async list(prefix: string, limit = 1000): Promise<ObjectListing[]> {
    return this.listAfter(prefix, null, limit);
  }

  /**
   * >>> WHY three kinds of name are skipped: a zero-byte object whose name ends in "/" is how a
   * web console draws a folder, `.keep` is how `ensureBucketLayout` does it, and `.sweeps/…`
   * holds this adapter's own sweep markers. None is something a caller stored, and the
   * filesystem adapter has no equivalent, so returning them would make the backends disagree.
   * >>> WHY every key is compared with `after` again: a smaller service may ignore `start-after`
   * and answer from the first key. A walk that trusted it would never end.
   */
  async listAfter(prefix: string, after: string | null, limit: number): Promise<ObjectListing[]> {
    const full = this.root + cleanObjectPrefix(prefix);
    const out: ObjectListing[] = [];
    if (limit <= 0) return out;
    for await (const page of this.pages(`list ${JSON.stringify(prefix)}`, full, after ? this.root + after : "")) {
      for (const item of page.items) {
        const key = item.name.slice(this.root.length);
        if (!item.name.startsWith(this.root) || !key) continue;
        if (key.endsWith("/") || key === ".keep" || key.endsWith("/.keep") || key.startsWith(SWEEP_MARKER_PREFIX)) continue;
        if (after && compareStrings(key, after) <= 0) continue;
        out.push({ key, size: item.size, updatedAt: new Date(Number.isFinite(item.modified) ? item.modified : 0).toISOString() });
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  async stat(key: string): Promise<ObjectStat | null> {
    let name: string;
    try { name = this.name(key); } catch { return null; }
    const h = await this.head(`look up ${JSON.stringify(key)}`, name);
    return h ? { size: h.size, updatedAt: new Date(Number.isFinite(h.modified) ? h.modified : 0).toISOString() } : null;
  }

  /** `<bucket>/<name>` as the copy header wants it. */
  private copySource(name: string): string {
    return `/${this.bucketName}/${uriEncode(name, true)}`;
  }

  /**
   * A copy answers 200 even when it failed part-way: the error is then in the body. Read it.
   * Resolves false when the SOURCE turned out not to exist.
   */
  private async copied(action: string, res: Response): Promise<boolean> {
    if (res.status !== 200) { await this.missing(action, res); return false; }
    const body = await res.text().catch(() => "");
    if (/<Error>/.test(body)) {
      const code = xmlTag(body, "Code");
      if (code === "NoSuchKey") return false;
      throw this.explain(action, 200, code, xmlTag(body, "Message"));
    }
    this.bucketSeenAt = Date.now();
    return true;
  }

  /**
   * >>> HOW: the object is copied onto itself with its metadata replaced. S3 has no "update the
   * metadata" call; a copy onto itself is the documented way, and it sets the object's time to
   * now without sending the bytes again. The content type is read first and sent back, because
   * "replace the metadata" replaces that too.
   */
  async touch(key: string): Promise<boolean> {
    let cleaned: string;
    try { cleaned = cleanObjectKey(key); } catch { return false; }
    const name = this.root + cleaned;
    const action = `touch ${JSON.stringify(key)}`;
    const before = await this.head(action, name);
    if (!before) return false;
    const res = await this.send(action, {
      method: "PUT", name,
      headers: {
        "x-amz-copy-source": this.copySource(name),
        "x-amz-metadata-directive": "REPLACE",
        "content-type": before.contentType || "application/octet-stream",
        "x-amz-meta-touched": new Date().toISOString(),
      },
    });
    if (!(await this.copied(action, res))) return false;
    // A sweep may have been looking at this very object: only say "it is there" once that is certain.
    return isSweptKey(cleaned) ? this.survivedSweep(action, cleaned) : true;
  }

  /*
    ── deleteIfOlder, and why every writer under the swept folders looks twice ──

    >>> THE PROBLEM: the rule in types.ts is "a touch or a put that lands while the sweep runs
    always wins". Cloud Storage keeps it with a conditional delete (delete only if the object's
    metadata version is still the one just read). S3 has no such condition: its timestamps are
    whole seconds, and the one thing a delete can be made conditional on (the ETag) does not
    change when an object is touched or stored again with the same bytes.

    >>> THE PROTOCOL: the sweep announces itself, and every writer checks for an announcement.
      the sweep:   1. looks: is the object old?            (no: leave it)
                   2. writes a marker  .sweeps/<key>/<random>
                   3. looks AGAIN: still old?              (no: remove the marker, leave it)
                   4. deletes the object, then the marker
      a writer:    a. makes its change (put, touch, copy, join)
                   b. lists the markers of that key
                   c. while one is fresh: waits
                   d. looks whether the object is there; if not, stores it again (a touch
                      answers false, so its caller stores the bytes again)

    >>> WHY that is enough: S3 answers every read with the latest finished write (it documents
    strong read-after-write consistency for all requests). Take a change (a) and a sweep's
    second look (3). If the change finished first, the look sees a fresh time and leaves the
    object. If the look came first, the marker was already there before the change finished,
    so the list (b) either sees it and waits for the sweep to end, or the sweep has already
    ended and removed it; in both cases the final look (d) tells the writer the truth.

    >>> WHY markers go stale: a sweep that dies after step 2 leaves its marker behind. A sweep
    never deletes later than `sweepHoldMs` after writing its marker (it gives up instead), and
    a writer stops waiting for a marker older than `markerStaleMs`, a much longer time, measured
    on the service's own clock. Stale markers are removed by whoever sees one. deploy/CLOUDS.md
    adds a lifecycle rule that empties `.sweeps/` daily, for the few nobody saw.

    >>> RESTRICTION: only for keys under SWEPT_PREFIXES, because only writers under those folders
    do steps b to d. A browser that uploads through a signed URL does not do them either; that
    is safe because signed uploads only go to the staging folder, and the app looks at every
    staged part again (size and hash) before it counts.
  */
  private markerPrefix(cleaned: string): string {
    return `${this.root}${SWEEP_MARKER_PREFIX}${cleaned}/`;
  }

  /** Every marker of one key, and whether it is still fresh by the service's clock. */
  private async markers(action: string, cleaned: string): Promise<Array<{ name: string; fresh: boolean }>> {
    const prefix = this.markerPrefix(cleaned);
    const out: Array<{ name: string; fresh: boolean }> = [];
    for await (const page of this.pages(action, prefix)) {
      for (const item of page.items) {
        if (!/^[0-9a-f]{24}$/.test(item.name.slice(prefix.length))) continue;   // a marker of a longer key that starts the same
        // A marker whose time cannot be read counts as fresh: waiting is the safe side.
        out.push({ name: item.name, fresh: !Number.isFinite(item.modified) || page.serverNow - item.modified < this.markerStaleMs });
      }
    }
    return out;
  }

  private async dropMarkers(action: string, names: string[]): Promise<void> {
    for (const name of names) {
      await this.send(action, { method: "DELETE", name }).then((res) => res.arrayBuffer()).catch(() => {});
    }
  }

  /** Steps b to d of a writer: true when the object is there once no sweep is looking at it. */
  private async survivedSweep(action: string, cleaned: string): Promise<boolean> {
    const giveUpAt = Date.now() + this.markerStaleMs + 10_000;
    for (;;) {
      const all = await this.markers(action, cleaned);
      const stale = all.filter((m) => !m.fresh).map((m) => m.name);
      if (stale.length) await this.dropMarkers(action, stale);
      if (!all.some((m) => m.fresh)) break;
      if (Date.now() > giveUpAt) throw new Error(`S3 storage could not ${action}: a clean-up of the same file did not finish. Try again.`);
      await sleep(this.pollMs);
    }
    return (await this.head(action, this.root + cleaned)) !== null;
  }

  /** Run a write, then steps b to d; store again when a sweep removed what was just written. */
  private async keptThroughSweep(action: string, cleaned: string, write: () => Promise<void>): Promise<void> {
    for (let round = 1; ; round++) {
      await write();
      if (!isSweptKey(cleaned) || (await this.survivedSweep(action, cleaned))) return;
      if (round >= 3) throw new Error(`S3 storage could not ${action}: a clean-up of old files removed it three times in a row. Try again.`);
    }
  }

  /**
   * >>> RESTRICTION: an answer without a date is an error, never "old": a missing date must not
   * read as 1970 here.
   * >>> WHY the 999: S3 reports the time of a change in whole seconds, so the real change may be
   * up to 999 ms later than what is reported. The object is old only if even that latest
   * possible moment is before the cutoff.
   */
  private isOld(h: Head, cutoff: number, key: string): boolean {
    if (!Number.isFinite(h.modified)) throw new Error(`S3 storage did not say when ${JSON.stringify(key)} last changed, so it was not deleted.`);
    return h.modified + 999 < cutoff;
  }

  async deleteIfOlder(key: string, before: string): Promise<boolean> {
    const cutoff = Date.parse(before);
    if (!Number.isFinite(cutoff)) throw new Error(`deleteIfOlder: ${JSON.stringify(before)} is not a date`);
    let cleaned: string;
    try { cleaned = cleanObjectKey(key); } catch { return false; }
    assertSweepable(cleaned);
    const name = this.root + cleaned;
    const look = `look up ${JSON.stringify(key)}`;
    const first = await this.head(look, name);
    if (!first || !this.isOld(first, cutoff, key)) return false;

    const marker = this.markerPrefix(cleaned) + randomBytes(12).toString("hex");
    const startedAt = performance.now();
    await this.putRaw(`delete ${JSON.stringify(key)}`, marker, Buffer.alloc(0), "application/octet-stream");
    /*
      >>> RULE: the marker is removed only when it is KNOWN whether the object was deleted. If the
      delete got no answer, the service may still carry it out a moment later; the marker stays,
      so a writer keeps waiting (until the marker is stale) instead of trusting an object that is
      about to vanish.
    */
    let known = true;
    try {
      const second = await this.head(look, name);
      if (!second || !this.isOld(second, cutoff, key)) return false;
      if (performance.now() - startedAt > this.sweepHoldMs) return false;   // too slow: never delete late, the next sweep takes it
      const action = `delete ${JSON.stringify(key)}`;
      let res: Response;
      try {
        // Sent once, with the hold as its time limit: a retry could land after the marker went stale.
        res = await this.send(action, { method: "DELETE", name, retry: false, timeoutMs: this.sweepHoldMs });
      } catch (err) {
        known = false;
        throw err;
      }
      if (res.status === 204 || res.status === 200) { await res.arrayBuffer().catch(() => {}); return true; }
      if (RETRY_STATUS.has(res.status)) known = false;
      throw await this.fail(action, res);
    } finally {
      if (known) await this.dropMarkers(look, [marker]);
    }
  }

  /* ── objects that are never held whole ── */

  async openRead(key: string, range?: ByteRange): Promise<Readable | null> {
    const r = range ? cleanByteRange(range.start, range.end) : null;
    // >>> WHY a lookup first: a stream reports "no such object" only once someone reads it, by which
    // time a route has already sent its 200. Asking first lets the caller answer 404 properly.
    const st = await this.stat(key);
    if (!st) return null;
    if (st.size === 0 || (r && r.start >= st.size)) return Readable.from([]);
    const action = `read ${JSON.stringify(key)}`;
    const whole = !r || (r.start === 0 && r.end >= st.size - 1);
    // The time limit covers the wait for the first byte only; a large download may take as long as it takes.
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await this.send(action, {
        method: "GET", name: this.name(key), signal: ctl.signal,
        headers: whole ? {} : { range: `bytes=${r.start}-${Math.min(r.end, st.size - 1)}` },
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status !== 200 && res.status !== 206) return this.missing(action, res);
    if (res.headers.get("content-encoding") || (!whole && res.status === 200)) {
      ctl.abort();
      throw new Error(`S3 storage could not ${action}: the service did not send the stored bytes that were asked for.`);
    }
    if (!res.body) return Readable.from([]);
    const src = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
    // >>> WHY the pass-through: callers get the same plain, fix-it Error every other method throws,
    // and closing early stops the download.
    const out = new PassThrough();
    src.on("error", (err) => out.destroy(this.unreachable(action, err)));
    out.on("close", () => { ctl.abort(); src.destroy(); });
    src.pipe(out);
    return out;
  }

  /**
   * Store whatever `chunks` yields under `name`. Resolves with the number of bytes.
   *
   * >>> HOW: bytes are collected until there is more than one part's worth. A body that never
   * gets there is sent as one plain upload. A longer one becomes a multipart upload: each full
   * part is sent as soon as it is complete, so no more than one part (plus one chunk) is ever in
   * memory, and the object appears under its name only when the last part is in and the service
   * has joined them.
   * >>> RULE: a multipart upload that fails is stopped (aborted). Parts of an unfinished upload
   * are invisible but billed until then.
   */
  private async writeParts(action: string, name: string, chunks: AsyncIterable<unknown>, contentType: string): Promise<number> {
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    let total = 0;
    // An object, not a plain variable: it is set inside `sendPart` and read after it.
    const upload: { id: string | null } = { id: null };
    const etags: string[] = [];
    const sendPart = async (part: Buffer) => {
      upload.id ??= await this.startUpload(action, name, contentType);
      if (etags.length >= S3_MAX_PARTS) throw new Error(`S3 storage could not ${action}: the object needs more than ${S3_MAX_PARTS} parts.`);
      const res = await this.send(action, {
        method: "PUT", name, body: part, timeoutMs: BODY_TIMEOUT_MS,
        query: [["partNumber", String(etags.length + 1)], ["uploadId", upload.id]],
      });
      const etag = res.headers.get("etag");
      if (res.status !== 200 || !etag) throw await this.fail(action, res);
      await res.arrayBuffer().catch(() => {});
      etags.push(etag);
    };
    try {
      for await (const chunk of chunks) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        pending.push(buf);
        pendingBytes += buf.length;
        total += buf.length;
        // ">" and not ">=": a part is sent only once it is certain that more bytes follow it.
        while (pendingBytes > this.partBytes) {
          const all = Buffer.concat(pending);
          await sendPart(all.subarray(0, this.partBytes));
          const rest = all.subarray(this.partBytes);
          pending = [rest];
          pendingBytes = rest.length;
        }
      }
      if (upload.id === null) {
        await this.putRaw(action, name, Buffer.concat(pending), contentType);
        return total;
      }
      await sendPart(Buffer.concat(pending));
      await this.finishUpload(action, name, upload.id, etags);
      return total;
    } catch (err) {
      if (upload.id !== null) await this.stopUpload(action, name, upload.id);
      throw err;
    }
  }

  private async startUpload(action: string, name: string, contentType: string): Promise<string> {
    // Not sent twice: a second start would leave a second, never-finished upload behind.
    const res = await this.send(action, { method: "POST", name, query: [["uploads", ""]], headers: { "content-type": contentType }, retry: false });
    if (res.status !== 200) throw await this.fail(action, res);
    const id = xmlTag(await res.text(), "UploadId");
    if (!id) throw new Error(`S3 storage could not ${action}: the service did not name the upload it started.`);
    return id;
  }

  private async finishUpload(action: string, name: string, uploadId: string, etags: string[]): Promise<void> {
    const body = Buffer.from(
      `<CompleteMultipartUpload>${etags.map((etag, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${escapeXml(etag)}</ETag></Part>`).join("")}</CompleteMultipartUpload>`,
    );
    const res = await this.send(action, {
      method: "POST", name, query: [["uploadId", uploadId]], body, headers: { "content-type": "application/xml" }, retry: false, timeoutMs: COMPLETE_TIMEOUT_MS,
    });
    if (res.status !== 200) throw await this.fail(action, res);
    // Like a copy, joining answers 200 first and can still report a failure in the body.
    const answer = await res.text();
    if (/<Error>/.test(answer)) throw this.explain(action, 200, xmlTag(answer, "Code"), xmlTag(answer, "Message"));
    this.bucketSeenAt = Date.now();
  }

  private async stopUpload(action: string, name: string, uploadId: string): Promise<void> {
    await this.send(action, { method: "DELETE", name, query: [["uploadId", uploadId]] }).then((res) => res.arrayBuffer()).catch(() => {});
  }

  async putStream(key: string, body: Readable, contentType?: string): Promise<{ size: number }> {
    const cleaned = cleanObjectKey(key);
    const action = `write ${JSON.stringify(key)}`;
    let sourceError: unknown = null;
    body.once("error", (err) => { sourceError ??= err; });
    let size: number;
    try {
      size = await this.writeParts(action, this.root + cleaned, body, contentType || "application/octet-stream");
    } catch (err) {
      if (sourceError) throw sourceError;   // the caller's own error, unchanged: see the RULE in types.ts
      throw err;
    }
    // The stream is used up, so it cannot be stored a second time here: the caller sends it again.
    if (isSweptKey(cleaned) && !(await this.survivedSweep(action, cleaned))) {
      throw new Error(`S3 storage stored ${JSON.stringify(key)}, and a clean-up of old files removed it at the same moment. Send it again.`);
    }
    return { size };
  }

  async copy(from: string, to: string): Promise<void> {
    const src = this.name(from);
    const cleaned = cleanObjectKey(to);
    const dst = this.root + cleaned;
    const action = `copy ${JSON.stringify(from)}`;
    const gone = () => new Error(`object ${JSON.stringify(from)} does not exist`);
    if (src === dst) {
      // S3 refuses a copy onto itself that changes nothing. There is nothing to do but to say whether it exists.
      if (!(await this.head(action, src))) throw gone();
      return;
    }
    await this.keptThroughSweep(action, cleaned, async () => {
      const res = await this.send(action, { method: "PUT", name: dst, headers: { "x-amz-copy-source": this.copySource(src) }, timeoutMs: BODY_TIMEOUT_MS });
      if (!(await this.copied(action, res))) throw gone();
    });
  }

  /** The bytes of several objects, one after the other. */
  private async *readAll(action: string, names: string[], what: string): AsyncGenerator<Buffer> {
    for (const name of names) {
      const res = await this.send(action, { method: "GET", name, timeoutMs: COMPLETE_TIMEOUT_MS });
      if (res.status !== 200) { await this.missing(action, res); throw new Error(`a part of ${what} does not exist`); }
      if (res.headers.get("content-encoding")) throw new Error(`S3 storage could not ${action}: a part is stored with a content encoding, which this app never writes.`);
      if (!res.body) continue;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) yield Buffer.from(chunk);
    }
  }

  /**
   * >>> HOW the parts are joined, in order of preference:
   *  - one part: a copy, with the content type set;
   *  - every part but the last is at least 5 MiB: the SERVICE joins them. Each part becomes a
   *    part of a multipart upload by copying (no byte comes through this app);
   *  - otherwise: the parts are read and stored again as one stream. S3 cannot join small parts.
   * >>> RULE: every part is looked up BEFORE anything is written, so a missing part can never
   * leave `to` holding half a file. `to` appears whole or not at all in all three ways.
   */
  async compose(parts: string[], to: string, contentType?: string): Promise<void> {
    if (!parts.length) throw new Error("compose needs at least one part");
    const names = parts.map((k) => this.name(k));
    const cleaned = cleanObjectKey(to);
    const dst = this.root + cleaned;
    const what = JSON.stringify(to);
    const action = `join the parts of ${what}`;
    const type = contentType || "application/octet-stream";
    const missingPart = () => new Error(`a part of ${what} does not exist`);
    const sizes: number[] = [];
    for (const name of names) {
      const h = await this.head(action, name);
      if (!h) throw missingPart();
      sizes.push(h.size);
    }
    const serviceCanJoin = sizes.every((s) => s > 0 && s <= S3_MAX_COPY_BYTES) && sizes.slice(0, -1).every((s) => s >= this.minPartBytes) && names.length <= S3_MAX_PARTS;
    await this.keptThroughSweep(action, cleaned, async () => {
      if (names.length === 1 && sizes[0] <= S3_MAX_COPY_BYTES) {
        const res = await this.send(action, {
          method: "PUT", name: dst, timeoutMs: BODY_TIMEOUT_MS,
          headers: { "x-amz-copy-source": this.copySource(names[0]), "x-amz-metadata-directive": "REPLACE", "content-type": type },
        });
        if (!(await this.copied(action, res))) throw missingPart();
      } else if (serviceCanJoin) {
        const uploadId = await this.startUpload(action, dst, type);
        try {
          const etags: string[] = [];
          for (const [i, name] of names.entries()) {
            const res = await this.send(action, {
              method: "PUT", name: dst, timeoutMs: COMPLETE_TIMEOUT_MS,
              query: [["partNumber", String(i + 1)], ["uploadId", uploadId]],
              headers: { "x-amz-copy-source": this.copySource(name) },
            });
            if (res.status !== 200) { await this.missing(action, res); throw missingPart(); }
            const answer = await res.text();
            const etag = xmlTag(answer, "ETag");
            if (/<Error>/.test(answer) || !etag) {
              if (xmlTag(answer, "Code") === "NoSuchKey") throw missingPart();
              throw this.explain(action, 200, xmlTag(answer, "Code"), xmlTag(answer, "Message"));
            }
            etags.push(etag);
          }
          await this.finishUpload(action, dst, uploadId, etags);
        } catch (err) {
          await this.stopUpload(action, dst, uploadId);
          throw err;
        }
      } else {
        await this.writeParts(action, dst, this.readAll(action, names, what), type);
      }
    });
    for (const [i, k] of parts.entries()) if (names[i] !== dst) await this.delete(k);
  }

  /*
    ── signed URLs ──
    >>> WHY they exist: a host in front of the app usually limits the size of one request, and
    every byte that goes through the app is paid for twice. A signed URL lets the browser or
    the CLI talk to the bucket directly for the large part of an upload or download.

    >>> WHY null instead of an error: without an access key nothing can be signed. The caller
    then sends the bytes through the app instead: slower, but it works.

    >>> RESTRICTION: `assertSignable` (objectKey.ts) fixes the only two prefixes a URL can be made
    for. An upload URL also signs the exact size (`content-length`) and the content type, so it
    cannot be used to store something else, or more of it. The sender's own software adds the
    content-length header; only the content type is handed back to be set.

    >>> A browser can use these only when the bucket allows the dashboard's address in its CORS
    rules (PUT and GET, the `content-type` header). deploy/CLOUDS.md has the rule.
  */
  async signedPutUrl(key: string, o: { size: number; contentType: string; expiresSec: number }): Promise<SignedPut | null> {
    const cleaned = assertSignable("put", key);
    const expiresSec = cleanExpiry(o.expiresSec);
    if (!Number.isSafeInteger(o.size) || o.size < 0) throw new RangeError("a signed upload names its exact size in bytes");
    const creds = await this.credentials().catch(() => null);
    if (!creds) return null;
    const path = this.pathOf(this.root + cleaned);
    const query = presignedQuery({
      method: "PUT", host: this.target.host, path, expiresSec, region: this.region, credentials: creds,
      headers: { "content-length": String(o.size), "content-type": o.contentType },
    });
    return { url: `${this.target.origin}${path}?${query}`, headers: { "content-type": o.contentType } };
  }

  async signedGetUrl(key: string, o: { expiresSec: number; filename?: string }): Promise<string | null> {
    const cleaned = assertSignable("get", key);
    const expiresSec = cleanExpiry(o.expiresSec);
    const creds = await this.credentials().catch(() => null);
    if (!creds) return null;
    const path = this.pathOf(this.root + cleaned);
    // >>> forced download, generic type: a stored file is never rendered by a browser from the
    // bucket's own origin, whatever its bytes look like.
    const query = presignedQuery({
      method: "GET", host: this.target.host, path, expiresSec, region: this.region, credentials: creds,
      query: [["response-content-disposition", `attachment; filename="${downloadName(o.filename)}"`], ["response-content-type", "application/octet-stream"]],
    });
    return `${this.target.origin}${path}?${query}`;
  }

  /*
    Is the bucket open to people who do not hold its key?

    >>> WHY this exists: on Cloud Storage the deploy refuses a bucket that does not prevent public
    access. An S3 bucket has no such switch this app could read, and a panel may offer more than
    "private" (Utho's: Private, Public, Upload). A bucket made public by one wrong click hands
    every file of the workspace to anyone with its address, and nothing in the app looks
    different. So the question is put the way a stranger would put it: no signature at all.
    >>> RULE: "open" means the stranger GOT the thing, not that the answer was a 200. Some
    gateways answer 200 with a page of their own to anything. So a read counts only when the
    bytes that came back are the object's own; a listing only when it is one; a write only when
    the object is then really there. A refusal, a redirect or an error page is not access.
    >>> RULE: "could not tell" must never read as "private". A dropped connection, an outage (5xx),
    "too many requests" (429) and a 200 that breaks off say nothing about who may read, so when nothing
    was found open and one of the three questions got no real answer, this throws. A public bucket that
    was busy at that moment read as private, and a deploy went on (#card1920). What WAS found open is
    reported all the same.
    >>> WHY the three are asked at once, with one short time limit: each of them is tried three times. A
    storage that drops what comes without a key held this up for 92 seconds, and Settings → Cloud waits 30
    for all of its lines, so it showed none. One after the other, a single question without an answer took
    the time of the other two. An open bucket on a slow storage then read as "could not check" (#card2011).
    Whoever can wait for longer says so (`strangerMs`): a busy storage needs all three tries.
    >>> RESTRICTION: the write is one byte under the caller's own probe name, and it is deleted
    with the key the moment it got through — a stranger's write that worked must not stay. A
    delete that fails does not hide the finding: one stray byte is the lesser harm. A look at it
    that is refused does not hide it either: what a stranger stores may belong to nobody the key
    knows (an Amazon bucket with access lists), and then the listing still names it.
  */
  async publicAccess(key: string, strangerMs = this.strangerMs): Promise<PublicAccess> {
    const action = "ask without a key what the bucket allows";
    const unanswered: unknown[] = [];
    const answered = async <T>(ask: Promise<T>): Promise<T | null> => ask.catch((e: unknown) => { unanswered.push(e); return null; });
    const mine = (await this.get(key))?.toString("utf8") ?? null;
    const signal = AbortSignal.timeout(strangerMs);
    const stranger = (ask: Ask) => answered((async () => {
      const res = await this.send(action, { ...ask, anonymous: true, signal });
      if (res.status === 429 || res.status >= 500) throw await this.fail(action, res);
      const text = await res.text().catch((e: unknown) => { if (res.status === 200) throw this.unreachable(action, e); return ""; });
      return { status: res.status, text: text.slice(0, 2048) };
    })());
    const probe = `${key}.anonymous`;
    const [got, listing, put] = await Promise.all([
      stranger({ method: "GET", name: this.name(key) }),
      stranger({ method: "GET", query: [["list-type", "2"], ["max-keys", "1"]] }),
      stranger({ method: "PUT", name: this.name(probe), headers: { "content-type": "text/plain" }, body: Buffer.from("x") }),
    ]);
    const read = got?.status === 200 && mine !== null && got.text === mine.slice(0, 2048);
    const list = listing?.status === 200 && listing.text.includes("<ListBucketResult");
    // Looked for after an outage answer as well: the byte may have been stored all the same.
    const stored = async () => this.stat(probe).catch(async () => (await this.list(probe, 1)).length > 0);
    const write = (!put || [200, 201, 204].includes(put.status)) && Boolean(await answered(stored()));
    if (write) await this.delete(probe).catch(() => {});
    if (unanswered.length && !read && !list && !write) throw unanswered[0];
    return { read, list, write };
  }
}

/** The S3 ObjectStore the config describes (`PHD_S3_BUCKET`, `PHD_S3_REGION`, optional `PHD_S3_ENDPOINT`, `PHD_S3_PREFIX`, `PHD_S3_ADDRESSING`). */
export function makeS3ObjectStore(): ObjectStore {
  const { bucket, region, endpoint, addressing, prefix } = loadConfig().objects;
  if (!bucket) throw new Error("PHD_S3_BUCKET is not set");
  if (!region) throw new Error("PHD_S3_REGION is not set (for Amazon S3, the region of the bucket, such as ap-south-1)");
  return new S3ObjectStore({ bucket, region, endpoint, addressing, prefix });
}
