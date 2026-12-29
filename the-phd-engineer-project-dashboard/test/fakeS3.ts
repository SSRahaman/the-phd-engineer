import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { sha256Hex, signatureOf, UNSIGNED_PAYLOAD, uriEncode } from "../src/lib/store/sigv4";

/*
  A stand-in for an S3 service, in this process — what test/objects.test.ts and
  test/s3Objects.test.ts run the S3 adapter against. No package, no download, no network.

  >>> WHY it is strict: the adapter has never met a real S3 from the build machine, so the
  stand-in refuses what the real one refuses, as far as Amazon's pages say:
   - every request must carry a correct Signature Version 4 (header or signed URL), checked with
     the same `signatureOf` that reproduces Amazon's published examples (test/sigv4.test.ts);
   - the payload hash in the header must be the hash of the body that arrived;
   - a signed URL expires, and a header it signed (the size of an upload) must be sent as signed;
   - a copy of an object onto itself needs "replace the metadata";
   - every part of a multipart upload but the last has a smallest size;
   - times are whole seconds, as S3 reports them.
  >>> WHAT IT IS NOT: proof that Amazon S3 or Utho behave this way. Where the two could differ
  (see deploy/CLOUDS.md, "What was not run"), only a real bucket can tell.

  Path-style addresses only: http://127.0.0.1:<port>/<bucket>/<key>.
*/

export interface FakeObject {
  body: Buffer;
  contentType: string;
  meta: Record<string, string>;
  /** Milliseconds, always a whole second. */
  modified: number;
  etag: string;
}

export interface FakeRequest {
  method: string;
  bucket: string;
  key: string;
  query: Map<string, string>;
  headers: http.IncomingHttpHeaders;
  /** True for a request authenticated by a signed URL. */
  presigned: boolean;
}

/**
 * What `before` may answer instead of letting the request be carried out: an error answer, or
 * `drop` to cut the connection without any answer (a request whose outcome the caller cannot know): before it is
 * carried out, or "after".
 */
/** An answer a test forces: an S3 error (with `location`, a redirect to there), or no answer at all. */
export type FakeAnswer = { status: number; code: string; message?: string; location?: string } | { drop: true | "after" };

export interface FakeS3 {
  /** `http://127.0.0.1:<port>` — what PHD_S3_ENDPOINT would be. */
  endpoint: string;
  region: string;
  objects(bucket: string): Map<string, FakeObject>;
  /** Multipart uploads that were started and neither finished nor stopped. */
  openUploads(): number;
  /** Every authenticated request, in order. */
  log: FakeRequest[];
  /** Awaited after a request is authenticated and before it is carried out. A test stands here to order two callers. */
  before: ((req: FakeRequest) => Promise<FakeAnswer | void> | FakeAnswer | void) | null;
  /** Added to the stand-in's clock (its `Date` header, new objects' times, the expiry of signed URLs). */
  clockOffsetMs: number;
  /** Make an object look `ms` older. */
  age(bucket: string, key: string, ms: number): void;
  /**
   * What the buckets let a STRANGER do — a request with no signature at all. All false (the
   * start): private, every such request is refused. A test sets one to model a bucket whose
   * owner's panel made it public (Utho's choices: Private, Public, Upload).
   */
  open: { read: boolean; list: boolean; write: boolean };
  /**
   * When set, every request with no signature is answered `200` with this page and nothing is
   * done — a gateway that shows its own page (a login, a notice) to anyone. Not access to a file.
   */
  anonymousPage: string | null;
  /**
   * Asked for every request with no signature, before it is judged. What it returns is the answer: a service that is busy or
   * broken. "silent": none ever comes. "cut": a 200 that breaks off. "stuck": a 200 whose body never comes.
   */
  beforeStranger: ((req: { method: string; key: string }) => { status: number; code: string; message?: string } | "silent" | "cut" | "stuck" | void) | null;
  close(): Promise<void>;
}

export interface FakeS3Options {
  buckets: string[];
  accessKeyId: string;
  secretAccessKey: string;
  /** When set, every request must carry exactly this session token. */
  sessionToken?: string;
  region?: string;
  /** The smallest part (all but the last) a multipart upload accepts. Real S3: 5 MiB. */
  minPartBytes?: number;
}

interface Upload { bucket: string; key: string; contentType: string; parts: Map<number, { body: Buffer; etag: string }> }

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unescapeXml = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const md5 = (b: Buffer) => createHash("md5").update(b).digest("hex");
const bytewise = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const wholeSecond = (ms: number) => Math.floor(ms / 1000) * 1000;

/** `20130524T000000Z` as milliseconds, or NaN. */
function parseAmzDate(s: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Number.NaN;
}

export async function startFakeS3(o: FakeS3Options): Promise<FakeS3> {
  const region = o.region ?? "us-east-1";
  const minPartBytes = o.minPartBytes ?? 5 * 1024 * 1024;
  const buckets = new Map<string, Map<string, FakeObject>>(o.buckets.map((b) => [b, new Map()]));
  const uploads = new Map<string, Upload>();
  const state: Pick<FakeS3, "log" | "before" | "beforeStranger" | "clockOffsetMs" | "open" | "anonymousPage"> = { beforeStranger: null, log: [], before: null, clockOffsetMs: 0, open: { read: false, list: false, write: false }, anonymousPage: null };
  const now = () => Date.now() + state.clockOffsetMs;

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const method = req.method ?? "GET";
    const [rawPath, rawQuery = ""] = (req.url ?? "/").split("?", 2);
    const pairs: Array<[string, string]> = rawQuery
      ? rawQuery.split("&").map((p) => { const at = p.indexOf("="); return [decodeURIComponent(at < 0 ? p : p.slice(0, at)), decodeURIComponent(at < 0 ? "" : p.slice(at + 1))]; })
      : [];
    const query = new Map(pairs);
    const decodedPath = decodeURIComponent(rawPath).replace(/^\//, "");
    const slash = decodedPath.indexOf("/");
    const bucket = slash < 0 ? decodedPath : decodedPath.slice(0, slash);
    const key = slash < 0 ? "" : decodedPath.slice(slash + 1);

    const answer = (status: number, headers: Record<string, string | number>, payload?: Buffer | string) => {
      res.writeHead(status, { date: new Date(now()).toUTCString(), "x-amz-request-id": "FAKE", ...headers });
      res.end(method === "HEAD" ? undefined : payload);
    };
    const xml = (status: number, text: string, headers: Record<string, string | number> = {}) =>
      answer(status, { "content-type": "application/xml", ...headers }, `<?xml version="1.0" encoding="UTF-8"?>\n${text}`);
    /* >>> WHY the extra elements: a real "signature does not match" answer repeats the access key id
       and the text that was signed. The adapter must not copy them into its error — a test checks. */
    const error = (status: number, code: string, message = code) =>
      xml(status, `<Error><Code>${code}</Code><Message>${escapeXml(message)}</Message><AWSAccessKeyId>${escapeXml(o.accessKeyId)}</AWSAccessKeyId><StringToSign>AWS4-HMAC-SHA256 the-signed-text</StringToSign><RequestId>FAKE</RequestId></Error>`);

    /* ── who is asking ── */
    const headerPairs = (names: string[]) => names.map((n) => [n, String(req.headers[n] ?? "")] as const);
    const presigned = query.has("X-Amz-Signature");
    if (presigned) {
      const [id, , credRegion] = (query.get("X-Amz-Credential") ?? "").split("/");
      const timestamp = query.get("X-Amz-Date") ?? "";
      const expires = Number(query.get("X-Amz-Expires"));
      if (id !== o.accessKeyId) return error(403, "InvalidAccessKeyId");
      if (o.sessionToken && query.get("X-Amz-Security-Token") !== o.sessionToken) return error(403, "InvalidToken");
      const made = parseAmzDate(timestamp);
      if (!Number.isFinite(made) || !Number.isFinite(expires) || now() > made + expires * 1000) return error(403, "AccessDenied", "Request has expired");
      const expected = signatureOf({
        method, path: rawPath, query: pairs.filter(([n]) => n !== "X-Amz-Signature"),
        headers: headerPairs((query.get("X-Amz-SignedHeaders") ?? "").split(";")),
        payloadHash: UNSIGNED_PAYLOAD, timestamp, region: credRegion, service: "s3", secretAccessKey: o.secretAccessKey,
      });
      if (expected !== query.get("X-Amz-Signature") || credRegion !== region) return error(403, "SignatureDoesNotMatch");
    } else {
      const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]{64})$/.exec(String(req.headers.authorization ?? ""));
      if (!m) {
        // No signature: a stranger. Answered only for what the bucket was opened to (state.open).
        const busy = state.beforeStranger?.({ method, key });
        if (busy === "silent") return;
        if (busy === "cut" || busy === "stuck") {
          res.writeHead(200, { "content-length": 100 }); res.write("half of ");
          if (busy === "cut") setImmediate(() => req.socket.destroy());
          return;
        }
        if (busy) return error(busy.status, busy.code, busy.message);
        if (state.anonymousPage !== null) return answer(200, { "content-type": "text/html" }, state.anonymousPage);
        const wants = method === "GET" && key ? "read" : method === "GET" && query.has("list-type") ? "list" : method === "PUT" && key ? "write" : null;
        if (!wants || !state.open[wants]) return error(403, "AccessDenied", "Anonymous access is forbidden");
      } else {
        const [, id, , credRegion, signedNames, signature] = m;
        const timestamp = String(req.headers["x-amz-date"] ?? "");
        const payloadHash = String(req.headers["x-amz-content-sha256"] ?? "");
        if (id !== o.accessKeyId) return error(403, "InvalidAccessKeyId");
        if (o.sessionToken && req.headers["x-amz-security-token"] !== o.sessionToken) return error(403, "InvalidToken");
        if (!(Math.abs(now() - parseAmzDate(timestamp)) < 15 * 60_000)) return error(403, "RequestTimeTooSkewed");
        const names = signedNames.split(";");
        for (const needed of ["host", "x-amz-date", "x-amz-content-sha256"]) if (!names.includes(needed)) return error(403, "AccessDenied", `${needed} must be signed`);
        if (payloadHash !== sha256Hex(body)) return error(400, "XAmzContentSHA256Mismatch");
        const expected = signatureOf({
          method, path: rawPath, query: pairs, headers: headerPairs(names),
          payloadHash, timestamp, region: credRegion, service: "s3", secretAccessKey: o.secretAccessKey,
        });
        if (expected !== signature) return error(403, "SignatureDoesNotMatch", "The request signature we calculated does not match the signature you provided.");
        if (credRegion !== region) return error(400, "AuthorizationHeaderMalformed", `the region '${credRegion}' is wrong; expecting '${region}'`);
      }
    }

    const seen: FakeRequest = { method, bucket, key, query, headers: req.headers, presigned };
    state.log.push(seen);
    const objects = buckets.get(bucket);
    if (!objects) return error(404, "NoSuchBucket", "The specified bucket does not exist");
    const forced = await state.before?.(seen);
    if (forced && "drop" in forced) {
      if (forced.drop === true) { req.socket.destroy(); return; }
      res.end = () => { req.socket.destroy(); return res; };
    } else if (forced) {
      if (forced.location) res.setHeader("location", forced.location);
      return error(forced.status, forced.code, forced.message);
    }

    const metaOf = () => Object.fromEntries(Object.entries(req.headers).filter(([n]) => n.startsWith("x-amz-meta-")).map(([n, v]) => [n, String(v)]));
    const store = (name: string, bytes: Buffer, contentType: string, meta: Record<string, string>, etag = `"${md5(bytes)}"`): FakeObject => {
      const obj = { body: bytes, contentType, meta, modified: wholeSecond(now()), etag };
      objects.set(name, obj);
      return obj;
    };
    /** The object a copy header names, or null. */
    const copySource = (): FakeObject | null => {
      const src = decodeURIComponent(String(req.headers["x-amz-copy-source"])).replace(/^\//, "");
      const at = src.indexOf("/");
      return buckets.get(src.slice(0, at))?.get(src.slice(at + 1)) ?? null;
    };

    /* ── the bucket itself: a listing ── */
    if (!key) {
      if (method !== "GET" || query.get("list-type") !== "2") return error(405, "MethodNotAllowed");
      const prefix = query.get("prefix") ?? "";
      const max = Math.min(1000, Math.max(0, Number(query.get("max-keys") ?? 1000)));
      const after = query.has("continuation-token") ? Buffer.from(query.get("continuation-token")!, "base64url").toString("utf8") : query.get("start-after") ?? null;
      const names = [...objects.keys()].filter((n) => n.startsWith(prefix) && (after === null || bytewise(n, after) > 0)).sort(bytewise);
      const page = names.slice(0, max);
      const truncated = names.length > page.length;
      const show = (n: string) => (query.get("encoding-type") === "url" ? uriEncode(n, true).replace(/%20/g, "+") : escapeXml(n));
      return xml(200, [
        `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${bucket}</Name><Prefix>${show(prefix)}</Prefix>`,
        `<KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${truncated}</IsTruncated>`,
        truncated ? `<NextContinuationToken>${Buffer.from(page[page.length - 1], "utf8").toString("base64url")}</NextContinuationToken>` : "",
        ...page.map((n) => {
          const obj = objects.get(n)!;
          return `<Contents><Key>${show(n)}</Key><LastModified>${new Date(obj.modified).toISOString()}</LastModified><ETag>${escapeXml(obj.etag)}</ETag><Size>${obj.body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`;
        }),
        "</ListBucketResult>",
      ].join(""));
    }

    /* ── multipart uploads ── */
    if (method === "POST" && query.has("uploads")) {
      const id = randomBytes(16).toString("hex");
      uploads.set(id, { bucket, key, contentType: String(req.headers["content-type"] ?? "binary/octet-stream"), parts: new Map() });
      return xml(200, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${escapeXml(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (query.has("uploadId")) {
      const id = query.get("uploadId")!;
      const up = uploads.get(id);
      if (!up || up.bucket !== bucket || up.key !== key) return error(404, "NoSuchUpload", "The specified upload does not exist");
      if (method === "DELETE") { uploads.delete(id); return answer(204, {}); }
      if (method === "PUT") {
        const n = Number(query.get("partNumber"));
        if (!Number.isInteger(n) || n < 1 || n > 10_000) return error(400, "InvalidArgument", "Part number must be an integer between 1 and 10000");
        if (req.headers["x-amz-copy-source"] !== undefined) {
          const src = copySource();
          if (!src) return error(404, "NoSuchKey", "The specified key does not exist.");
          const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers["x-amz-copy-source-range"] ?? ""));
          const bytes = range ? src.body.subarray(+range[1], +range[2] + 1) : src.body;
          const etag = `"${md5(bytes)}"`;
          up.parts.set(n, { body: Buffer.from(bytes), etag });
          return xml(200, `<CopyPartResult><LastModified>${new Date(wholeSecond(now())).toISOString()}</LastModified><ETag>${escapeXml(etag)}</ETag></CopyPartResult>`);
        }
        const etag = `"${md5(body)}"`;
        up.parts.set(n, { body, etag });
        return answer(200, { etag });
      }
      if (method === "POST") {
        const listed = [...body.toString("utf8").matchAll(/<Part>\s*<PartNumber>(\d+)<\/PartNumber>\s*<ETag>([\s\S]*?)<\/ETag>\s*<\/Part>/g)].map((m) => ({ n: +m[1], etag: unescapeXml(m[2]) }));
        if (!listed.length) return error(400, "MalformedXML");
        for (const [i, p] of listed.entries()) {
          if (i > 0 && p.n <= listed[i - 1].n) return error(400, "InvalidPartOrder");
          const part = up.parts.get(p.n);
          if (!part || part.etag !== p.etag) return error(400, "InvalidPart");
          if (i < listed.length - 1 && part.body.length < minPartBytes) return error(400, "EntityTooSmall", "Your proposed upload is smaller than the minimum allowed size");
        }
        const whole = Buffer.concat(listed.map((p) => up.parts.get(p.n)!.body));
        const etag = `"${md5(Buffer.concat(listed.map((p) => Buffer.from(up.parts.get(p.n)!.etag.replace(/"/g, ""), "hex"))))}-${listed.length}"`;
        store(key, whole, up.contentType, {}, etag);
        uploads.delete(id);
        return xml(200, `<CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${escapeXml(key)}</Key><ETag>${escapeXml(etag)}</ETag></CompleteMultipartUploadResult>`);
      }
      return error(405, "MethodNotAllowed");
    }

    /* ── one object ── */
    if (method === "PUT") {
      if (req.headers["x-amz-copy-source"] !== undefined) {
        const src = copySource();
        if (!src) return error(404, "NoSuchKey", "The specified key does not exist.");
        const replace = String(req.headers["x-amz-metadata-directive"] ?? "COPY").toUpperCase() === "REPLACE";
        if (src === objects.get(key) && !replace) {
          return error(400, "InvalidRequest", "This copy request is illegal because it is trying to copy an object to itself without changing the object's metadata, storage class, website redirect location or encryption attributes.");
        }
        const obj = store(key, src.body, replace ? String(req.headers["content-type"] ?? "binary/octet-stream") : src.contentType, replace ? metaOf() : src.meta, src.etag);
        return xml(200, `<CopyObjectResult><LastModified>${new Date(obj.modified).toISOString()}</LastModified><ETag>${escapeXml(obj.etag)}</ETag></CopyObjectResult>`);
      }
      const over = req.headers["if-match"], there = objects.get(key);
      if (over !== undefined && !there) return error(404, "NoSuchKey", "The specified key does not exist.");
      if ((over !== undefined && over !== there!.etag) || (req.headers["if-none-match"] === "*" && there)) return error(412, "PreconditionFailed", "At least one of the pre-conditions you specified did not hold");
      const obj = store(key, body, String(req.headers["content-type"] ?? "binary/octet-stream"), metaOf());
      return answer(200, { etag: obj.etag });
    }
    if (method === "DELETE") {
      objects.delete(key);
      return answer(204, {});
    }
    if (method === "GET" || method === "HEAD") {
      const obj = objects.get(key);
      if (!obj) return error(404, "NoSuchKey", "The specified key does not exist.");
      const headers: Record<string, string | number> = {
        "content-type": query.get("response-content-type") ?? obj.contentType,
        "last-modified": new Date(obj.modified).toUTCString(),
        etag: obj.etag,
        "accept-ranges": "bytes",
        ...obj.meta,
      };
      if (query.has("response-content-disposition")) headers["content-disposition"] = query.get("response-content-disposition")!;
      const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ""));
      if (range && method === "GET") {
        const start = +range[1];
        if (start >= obj.body.length) return error(416, "InvalidRange", "The requested range is not satisfiable");
        const end = Math.min(range[2] === "" ? obj.body.length - 1 : +range[2], obj.body.length - 1);
        return answer(206, { ...headers, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${obj.body.length}` }, obj.body.subarray(start, end + 1));
      }
      return answer(200, { ...headers, "content-length": obj.body.length }, obj.body);
    }
    return error(405, "MethodNotAllowed");
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(err));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    endpoint: `http://127.0.0.1:${port}`,
    region,
    objects(bucket) {
      const b = buckets.get(bucket);
      if (!b) throw new Error(`the stand-in has no bucket ${bucket}`);
      return b;
    },
    openUploads: () => uploads.size,
    get log() { return state.log; },
    get before() { return state.before; },
    set before(fn) { state.before = fn; },
    get clockOffsetMs() { return state.clockOffsetMs; },
    set clockOffsetMs(ms) { state.clockOffsetMs = ms; },
    open: state.open,
    get anonymousPage() { return state.anonymousPage; },
    set anonymousPage(page) { state.anonymousPage = page; },
    get beforeStranger() { return state.beforeStranger; },
    set beforeStranger(fn) { state.beforeStranger = fn; },
    age(bucket, key, ms) {
      const obj = buckets.get(bucket)?.get(key);
      if (!obj) throw new Error(`the stand-in has no object ${bucket}/${key}`);
      obj.modified = wholeSecond(obj.modified - ms);
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
