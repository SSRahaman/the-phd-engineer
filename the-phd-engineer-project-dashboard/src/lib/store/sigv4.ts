import { createHash, createHmac } from "node:crypto";

/**
 * AWS Signature Version 4 — how a request to an S3-protocol store proves who sent it.
 *
 * >>> WHY this is written here and not taken from an SDK: the S3 protocol is spoken by Amazon S3
 * and by other stores (Utho object storage among them), and the app needs a dozen plain HTTP
 * calls of it. Signing those is one page of hashing. An SDK would add a large dependency to an
 * image whose other storage backend never loads it, for the same dozen calls.
 *
 * >>> HOW it is known to be right: test/sigv4.test.ts reproduces, byte for byte, the five
 * signatures Amazon publishes in its own description of the scheme (four signed requests and one
 * signed URL). If a rule below is changed, those five stop matching.
 *
 * >>> RESTRICTION: pure functions. Nothing here reads the environment, keeps a credential, logs,
 * or talks to the network. The secret key comes in as an argument and leaves only as an HMAC.
 */

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** Present for temporary credentials (a role). It is sent with the request and is part of what is signed. */
  sessionToken?: string;
}

/** SHA-256 of nothing — the payload hash of every request without a body. */
export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
/** The payload "hash" of a signed URL: whoever uses the URL sends the body, so it cannot be hashed now. */
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

const ALGORITHM = "AWS4-HMAC-SHA256";

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/**
 * Percent-encode the way the signature expects: the UTF-8 bytes of everything except
 * `A-Z a-z 0-9 - . _ ~` become `%XX` with UPPER-case hex, and a space is `%20`, never `+`.
 * `keepSlash` leaves `/` alone — for an object key in a path, where a slash separates folders.
 * >>> RULE: this one function produces both what is signed and what is put in the URL, so the
 * two can never disagree about how a character is written.
 */
export function uriEncode(value: string, keepSlash = false): string {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const unreserved =
      (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2d || byte === 0x2e || byte === 0x5f || byte === 0x7e;
    if (unreserved || (keepSlash && byte === 0x2f)) out += String.fromCharCode(byte);
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** Query parameters in their signed form: each name and value encoded, sorted by encoded name, then value. */
export function canonicalQuery(params: ReadonlyArray<readonly [string, string]>): string {
  return params
    .map(([name, value]) => [uriEncode(name), uriEncode(value)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

/** `20130524T000000Z` — the time format of the scheme. Its first eight characters are the date of the key. */
export function amzDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export interface SignatureParts {
  method: string;
  /** The path exactly as it is sent, already encoded with `uriEncode(…, true)`, starting with "/". */
  path: string;
  query: ReadonlyArray<readonly [string, string]>;
  /** The headers that are signed — name and value. `host` must be among them. */
  headers: ReadonlyArray<readonly [string, string]>;
  payloadHash: string;
  /** `amzDate()` of the request. */
  timestamp: string;
  region: string;
  service: string;
  secretAccessKey: string;
}

/** The names of the signed headers, lower-case, sorted, joined with ";" — as the Authorization header lists them. */
export function signedHeaderNames(headers: ReadonlyArray<readonly [string, string]>): string {
  return headers.map(([name]) => name.toLowerCase()).sort().join(";");
}

/** `<date>/<region>/<service>/aws4_request` — what a signing key is good for. */
export function credentialScope(timestamp: string, region: string, service: string): string {
  return `${timestamp.slice(0, 8)}/${region}/${service}/aws4_request`;
}

/**
 * The signature itself (64 hex characters) of one request.
 *
 * Three steps, each a hash of the one before:
 *  1. the canonical request — method, path, query, headers, their names, payload hash;
 *  2. the string to sign — algorithm, time, scope, SHA-256 of (1);
 *  3. HMAC of (2) with a key derived from the secret, the date, the region and the service.
 * >>> WHY the derived key: the secret itself is never used on a request. A signature can only be
 * replayed for the same day, region and service it was made for.
 */
export function signatureOf(p: SignatureParts): string {
  const headers = p.headers
    .map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, " ")] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonical = [
    p.method.toUpperCase(),
    p.path,
    canonicalQuery(p.query),
    headers.map(([name, value]) => `${name}:${value}\n`).join(""),
    headers.map(([name]) => name).join(";"),
    p.payloadHash,
  ].join("\n");
  const scope = credentialScope(p.timestamp, p.region, p.service);
  const toSign = [ALGORITHM, p.timestamp, scope, sha256Hex(canonical)].join("\n");
  const kDate = hmac(`AWS4${p.secretAccessKey}`, p.timestamp.slice(0, 8));
  const kSigning = hmac(hmac(hmac(kDate, p.region), p.service), "aws4_request");
  return hmac(kSigning, toSign).toString("hex");
}

export interface SignRequest {
  method: string;
  /** The Host header: the name, and the port when it is not the scheme's own. */
  host: string;
  path: string;
  query?: ReadonlyArray<readonly [string, string]>;
  /** Headers that go with the request. Every one of them is signed. */
  headers?: Readonly<Record<string, string>>;
  /** SHA-256 of the body in hex — `EMPTY_SHA256` when there is none. */
  payloadHash: string;
  region: string;
  service?: string;
  credentials: SigV4Credentials;
  now?: Date;
}

/**
 * The headers to send with a request so the store accepts it: the caller's own, plus the time,
 * the payload hash, the session token of a role, and `authorization`.
 * >>> RULE: every header given here is signed. A header added AFTER signing (by a proxy, or by
 * the caller) is not covered — so nothing that matters may be added later.
 * `host` is signed but not returned: the HTTP client sets it from the URL, which is built from
 * the same value.
 */
export function signedHeaders(r: SignRequest): Record<string, string> {
  const timestamp = amzDate(r.now ?? new Date());
  const service = r.service ?? "s3";
  const send: Record<string, string> = {};
  for (const [name, value] of Object.entries(r.headers ?? {})) send[name.toLowerCase()] = value;
  send["x-amz-date"] = timestamp;
  send["x-amz-content-sha256"] = r.payloadHash;
  if (r.credentials.sessionToken) send["x-amz-security-token"] = r.credentials.sessionToken;
  const signed: Array<readonly [string, string]> = [["host", r.host], ...Object.entries(send)];
  const signature = signatureOf({
    method: r.method, path: r.path, query: r.query ?? [], headers: signed, payloadHash: r.payloadHash,
    timestamp, region: r.region, service, secretAccessKey: r.credentials.secretAccessKey,
  });
  send.authorization =
    `${ALGORITHM} Credential=${r.credentials.accessKeyId}/${credentialScope(timestamp, r.region, service)},` +
    `SignedHeaders=${signedHeaderNames(signed)},Signature=${signature}`;
  return send;
}

export interface PresignRequest {
  method: string;
  host: string;
  path: string;
  /** The request's own query parameters (a forced download name, for one). They are signed too. */
  query?: ReadonlyArray<readonly [string, string]>;
  /**
   * Headers whoever uses the URL MUST send with exactly these values (besides `host`).
   * A signed `content-length` is what fixes the size of an upload.
   */
  headers?: Readonly<Record<string, string>>;
  /** How long the URL works, in seconds (1 to 604800). */
  expiresSec: number;
  region: string;
  service?: string;
  credentials: SigV4Credentials;
  now?: Date;
}

/**
 * The query string of a signed URL: the request's own parameters, the six `X-Amz-…` ones and the
 * signature. Put it after `https://<host><path>?`.
 * >>> RESTRICTION: a URL signed with a role's temporary credentials stops working when those
 * credentials end, however long `expiresSec` says.
 */
export function presignedQuery(r: PresignRequest): string {
  const timestamp = amzDate(r.now ?? new Date());
  const service = r.service ?? "s3";
  const signed: Array<readonly [string, string]> = [["host", r.host], ...Object.entries(r.headers ?? {}).map(([n, v]) => [n.toLowerCase(), v] as const)];
  const query: Array<readonly [string, string]> = [
    ...(r.query ?? []),
    ["X-Amz-Algorithm", ALGORITHM],
    ["X-Amz-Credential", `${r.credentials.accessKeyId}/${credentialScope(timestamp, r.region, service)}`],
    ["X-Amz-Date", timestamp],
    ["X-Amz-Expires", String(r.expiresSec)],
    ["X-Amz-SignedHeaders", signedHeaderNames(signed)],
    ...(r.credentials.sessionToken ? [["X-Amz-Security-Token", r.credentials.sessionToken] as const] : []),
  ];
  const signature = signatureOf({
    method: r.method, path: r.path, query, headers: signed, payloadHash: UNSIGNED_PAYLOAD,
    timestamp, region: r.region, service, secretAccessKey: r.credentials.secretAccessKey,
  });
  return `${canonicalQuery(query)}&X-Amz-Signature=${signature}`;
}
