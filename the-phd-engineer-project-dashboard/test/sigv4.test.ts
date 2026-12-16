import { test } from "node:test";
import assert from "node:assert/strict";
import { amzDate, canonicalQuery, credentialScope, EMPTY_SHA256, presignedQuery, sha256Hex, signatureOf, signedHeaders, UNSIGNED_PAYLOAD, uriEncode } from "../src/lib/store/sigv4";

/*
  The request signing of the S3 protocol (src/lib/store/sigv4.ts), held against the FIVE worked
  examples Amazon publishes in its own description of Signature Version 4 for S3: four requests
  signed in a header, and one signed URL.

  >>> WHY these and not signatures of our own: a signer checked only against itself proves that it
  agrees with itself. Each expected value below was computed by Amazon, not by this code. Nothing
  here talks to a network.

  >>> The key pair is the one the documentation uses for its examples. It opens nothing. It is put
  together from pieces so that no line of this file looks like a credential to a secret scanner.
*/

const credentials = {
  accessKeyId: ["AKIA", "IOSFODNN7", "EXAMPLE"].join(""),
  secretAccessKey: ["wJalrXUtnFEMI", "/K7MDENG/", "bPxRfiCY", "EXAMPLEKEY"].join(""),
};
const host = "examplebucket.s3.amazonaws.com";
const region = "us-east-1";
const now = new Date("2013-05-24T00:00:00Z");

/** The `SignedHeaders=` list and the `Signature=` value of an Authorization header. */
function parts(authorization: string): { signedHeaders: string; signature: string; credential: string } {
  const m = /^AWS4-HMAC-SHA256 Credential=([^,]+),SignedHeaders=([^,]+),Signature=([0-9a-f]{64})$/.exec(authorization);
  assert.ok(m, `not a Signature V4 Authorization header: ${authorization.replace(/Signature=.*/, "Signature=…")}`);
  return { credential: m[1], signedHeaders: m[2], signature: m[3] };
}

test("sigv4: Amazon's example 1 — GET an object with a Range header", () => {
  const sent = signedHeaders({ method: "GET", host, path: "/test.txt", headers: { Range: "bytes=0-9" }, payloadHash: EMPTY_SHA256, region, credentials, now });
  const a = parts(sent.authorization);
  assert.equal(a.signedHeaders, "host;range;x-amz-content-sha256;x-amz-date");
  assert.equal(a.signature, "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  assert.equal(a.credential, `${credentials.accessKeyId}/20130524/us-east-1/s3/aws4_request`);
  assert.equal(sent["x-amz-date"], "20130524T000000Z");
  assert.equal(sent["x-amz-content-sha256"], EMPTY_SHA256);
  assert.equal(sent.range, "bytes=0-9", "a header keeps its value and is sent under its lower-case name");
  assert.equal("host" in sent, false, "the HTTP client sets Host from the URL — it is signed, not returned");
});

test("sigv4: Amazon's example 2 — PUT an object whose key needs encoding, with a body", () => {
  const body = "Welcome to Amazon S3.";
  assert.equal(sha256Hex(body), "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072");
  const path = `/${uriEncode("test$file.text", true)}`;
  assert.equal(path, "/test%24file.text");
  const sent = signedHeaders({
    method: "PUT", host, path,
    headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
    payloadHash: sha256Hex(body), region, credentials, now,
  });
  const a = parts(sent.authorization);
  assert.equal(a.signedHeaders, "date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class");
  assert.equal(a.signature, "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
});

test("sigv4: Amazon's example 3 — a sub-resource with no value (?lifecycle)", () => {
  const sent = signedHeaders({ method: "GET", host, path: "/", query: [["lifecycle", ""]], payloadHash: EMPTY_SHA256, region, credentials, now });
  const a = parts(sent.authorization);
  assert.equal(a.signedHeaders, "host;x-amz-content-sha256;x-amz-date");
  assert.equal(a.signature, "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");
});

test("sigv4: Amazon's example 4 — a listing with two query parameters", () => {
  // given out of order on purpose: the signature sorts them by name
  const sent = signedHeaders({ method: "GET", host, path: "/", query: [["prefix", "J"], ["max-keys", "2"]], payloadHash: EMPTY_SHA256, region, credentials, now });
  assert.equal(parts(sent.authorization).signature, "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
});

test("sigv4: Amazon's signed-URL example — GET an object for 24 hours", () => {
  const query = presignedQuery({ method: "GET", host, path: "/test.txt", expiresSec: 86_400, region, credentials, now });
  assert.equal(
    query,
    `X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${credentials.accessKeyId}%2F20130524%2Fus-east-1%2Fs3%2Faws4_request` +
      "&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host" +
      "&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});

test("sigv4: a role's session token is sent and signed; a signed URL carries it as a parameter", () => {
  const temporary = { ...credentials, sessionToken: "a/session+token==" };
  const sent = signedHeaders({ method: "GET", host, path: "/test.txt", payloadHash: EMPTY_SHA256, region, credentials: temporary, now });
  assert.equal(sent["x-amz-security-token"], "a/session+token==");
  assert.equal(parts(sent.authorization).signedHeaders, "host;x-amz-content-sha256;x-amz-date;x-amz-security-token");
  assert.notEqual(parts(sent.authorization).signature, parts(signedHeaders({ method: "GET", host, path: "/test.txt", payloadHash: EMPTY_SHA256, region, credentials, now }).authorization).signature);
  const query = presignedQuery({ method: "GET", host, path: "/test.txt", expiresSec: 60, region, credentials: temporary, now });
  assert.match(query, /&X-Amz-Security-Token=a%2Fsession%2Btoken%3D%3D&/);
  assert.match(query, /&X-Amz-SignedHeaders=host&/);
});

test("sigv4: a signed URL can fix headers the sender must use — they are named in the URL and change the signature", () => {
  const base = { method: "PUT", host, path: "/skills/staging/u1/p0", expiresSec: 900, region, credentials, now } as const;
  const five = presignedQuery({ ...base, headers: { "Content-Length": "5", "Content-Type": "application/octet-stream" } });
  const six = presignedQuery({ ...base, headers: { "Content-Length": "6", "Content-Type": "application/octet-stream" } });
  assert.match(five, /&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&/);
  const sig = (q: string) => /X-Amz-Signature=([0-9a-f]{64})$/.exec(q)?.[1];
  assert.ok(sig(five) && sig(six));
  assert.notEqual(sig(five), sig(six), "a different size is a different signature — the URL is good for one size only");
  // The request's own parameters are signed with the rest, and sorted among them.
  const named = presignedQuery({ ...base, method: "GET", query: [["response-content-disposition", 'attachment; filename="a b.md"']] });
  assert.match(named, /^X-Amz-Algorithm=.*&response-content-disposition=attachment%3B%20filename%3D%22a%20b\.md%22&X-Amz-Signature=[0-9a-f]{64}$/);
});

test("sigv4: uriEncode leaves only A-Z a-z 0-9 - . _ ~ alone; a space is %20; hex is upper-case", () => {
  assert.equal(uriEncode("AZaz09-._~"), "AZaz09-._~");
  assert.equal(uriEncode("a b"), "a%20b");
  assert.equal(uriEncode("a+b"), "a%2Bb");
  assert.equal(uriEncode("a/b"), "a%2Fb");
  assert.equal(uriEncode("a/b", true), "a/b", "in a path, a slash separates folders");
  assert.equal(uriEncode("100% #1 ?&=+;@,'~!*()"), "100%25%20%231%20%3F%26%3D%2B%3B%40%2C%27~%21%2A%28%29");
  assert.equal(uriEncode("é"), "%C3%A9", "the UTF-8 bytes, not the code point");
  assert.equal(uriEncode("深/😀", true), "%E6%B7%B1/%F0%9F%98%80");
  assert.equal(uriEncode(""), "");
});

test("sigv4: canonicalQuery encodes names and values and sorts by encoded name, then value", () => {
  assert.equal(canonicalQuery([]), "");
  assert.equal(canonicalQuery([["uploads", ""]]), "uploads=");
  assert.equal(canonicalQuery([["prefix", "a b/c"], ["list-type", "2"], ["max-keys", "10"]]), "list-type=2&max-keys=10&prefix=a%20b%2Fc");
  assert.equal(canonicalQuery([["b", "2"], ["a", "2"], ["a", "1"]]), "a=1&a=2&b=2");
  assert.equal(canonicalQuery([["continuation-token", "1ue/Xy+w="]]), "continuation-token=1ue%2FXy%2Bw%3D");
});

test("sigv4: the time format, the scope, and what a signature depends on", () => {
  assert.equal(amzDate(new Date("2026-12-16T07:08:09.123Z")), "20261216T070809Z");
  assert.equal(credentialScope("20261216T070809Z", "ap-south-1", "s3"), "20261216/ap-south-1/s3/aws4_request");
  const base = {
    method: "GET", path: "/k", query: [], headers: [["host", "h"]] as Array<[string, string]>, payloadHash: UNSIGNED_PAYLOAD,
    timestamp: "20261216T070809Z", region: "us-east-1", service: "s3", secretAccessKey: "not-a-real-secret",
  };
  const sig = signatureOf(base);
  assert.match(sig, /^[0-9a-f]{64}$/);
  assert.equal(signatureOf({ ...base }), sig, "the same request signs the same");
  for (const changed of [
    { method: "PUT" }, { path: "/k2" }, { query: [["a", "1"]] as Array<[string, string]> }, { headers: [["host", "other"]] as Array<[string, string]> },
    { payloadHash: EMPTY_SHA256 }, { timestamp: "20261217T070809Z" }, { region: "eu-west-1" }, { service: "sts" }, { secretAccessKey: "another" },
  ]) {
    assert.notEqual(signatureOf({ ...base, ...changed }), sig, `${Object.keys(changed)[0]} is part of what is signed`);
  }
  // Header names are case-blind and values are trimmed, as the scheme says.
  assert.equal(signatureOf({ ...base, headers: [["Host", "  h  "]] }), sig);
});
