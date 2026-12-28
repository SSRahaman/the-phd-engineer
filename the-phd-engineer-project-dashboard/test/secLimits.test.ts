import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { PassThrough } from "node:stream";
import type { IncomingMessage } from "node:http";

// `next` ships CommonJS files with no `exports` map, so Node's ESM resolver wants the ".js" that
// the bundler adds on its own. Only this file imports the proxy (which imports "next/server").
register(
  "data:text/javascript," + encodeURIComponent(`
    export async function resolve(spec, ctx, next) {
      if (/^next\\/(server|dist\\/.+)$/.test(spec) && !spec.endsWith(".js")) return next(spec + ".js", ctx);
      return next(spec, ctx);
    }`),
  import.meta.url,
);

/*
  Request body limits, measured on the bytes that actually arrive.

  >>> WHY these tests: a chunked request (and an HTTP/2 request Cloud Run forwards) carries no
  Content-Length, so every check that read only that header compared the body against 0 and let it
  through. An anonymous caller could then make one instance hold tens of megabytes per request. Each
  test here sends its body WITHOUT a Content-Length, from a source that counts how many bytes were
  pulled out of it, so "refused" also means "refused before reading much more than the limit".

  The proxy is called the way Next calls it: with a NextRequest whose body is Next's own copy of the
  request body (the tee in next/dist/server/body-streams), so the test also sees what that copy holds.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-limits";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";

const { NextRequest } = await import("next/server");
const { getCloneableBody } = await import("next/dist/server/body-streams");
const { default: proxy } = await import("../src/proxy");
const { BodyError, readJson } = await import("../src/lib/api");
const policy = await import("../src/lib/auth/policy");
const { MAX_JSON_BODY, MAX_UPLOAD_BODY, maxBodyFor } = policy;
const { mintToken } = await import("../src/lib/auth/tokens");
const { createUser } = await import("../src/lib/auth/users");
const nextConfig = (await import("../next.config")).default;

const SITE = "https://phd.example.com";
const CHUNK = 64 * 1024;
/** What the public endpoints accept; the policy exports it once the fix is in. */
const PUBLIC_LIMIT = 64_000;

/** A body of `total` bytes, produced only as it is read, that records how much was pulled. */
function source(total: number, fill = 0x20) {
  const meter = { pulled: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (meter.pulled >= total) return c.close();
      const n = Math.min(CHUNK, total - meter.pulled);
      meter.pulled += n;
      c.enqueue(new Uint8Array(n).fill(fill));
    },
  }, { highWaterMark: 0 });
  return { stream, meter };
}

/** A body that sends its bytes and then never ends — a client that stalls or goes away. */
function stalled(first: number) {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (!sent) { sent = true; c.enqueue(new Uint8Array(first).fill(0x20)); }
      return new Promise<void>(() => {});
    },
  }, { highWaterMark: 0 });
}

function proxied(path: string, body: ReadableStream<Uint8Array> | null, headers: Record<string, string> = {}, signal?: AbortSignal) {
  return new NextRequest(`${SITE}${path}`, { method: "POST", body, headers, signal });
}

const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";

const owner = (await createUser({ email: "limits-owner@example.com", name: "Owner", role: "owner", passwordHash: null }))!;
const { raw: TOKEN } = await mintToken({ kind: "api", name: "limits", userId: owner.id, scopes: ["write"] });
const bearer = { authorization: `Bearer ${TOKEN}` };

const PUBLIC_POSTS = ["/api/auth/login", "/api/auth/setup", "/api/auth/join", "/api/auth/google/start", "/api/oauth/register", "/api/oauth/token", "/api/oauth/device/code", "/api/oauth/revoke"];

test("policy: public endpoints and pages take 64 KB, JSON routes 8 MB, uploads keep 32 MB", () => {
  assert.equal(policy.MAX_PUBLIC_BODY, PUBLIC_LIMIT);
  for (const p of [...PUBLIC_POSTS, "/api/cron/housekeeping", "/login", "/setup", "/", "/projects/p1"]) assert.equal(maxBodyFor(p), PUBLIC_LIMIT, p);
  // The logo route takes JSON `{ assetId }`, not the image: it gets the JSON limit.
  for (const p of ["/api/projects", "/api/mcp", "/api/access/oauth/decision", "/api/cards/c1", "/api/projects/p1/logo"]) assert.equal(maxBodyFor(p), MAX_JSON_BODY, p);
  for (const p of ["/api/uploads", "/api/drive/upload", "/api/projects/p1/assets", "/api/claude/sync"]) assert.equal(maxBodyFor(p), MAX_UPLOAD_BODY, p);
});

test("proxy: an anonymous chunked body to a public endpoint is refused past 64 KB, after reading about 64 KB", async () => {
  for (const path of PUBLIC_POSTS) {
    const { stream, meter } = source(2_000_000);
    const res = await proxy(proxied(path, stream, { "content-type": "application/json" }));
    assert.equal(res.status, 413, path);
    assert.match((await res.json()).error, /too large.*64 KB/, path);
    assert.ok(meter.pulled <= PUBLIC_LIMIT + CHUNK, `${path}: read ${meter.pulled} bytes to refuse a 64 KB limit`);
  }
});

test("proxy: the people who should get in still do — small public bodies with and without Content-Length", async () => {
  const form = new TextEncoder().encode("grant_type=refresh_token&refresh_token=phd_r_x&client_id=c1");
  const withLength = await proxy(new NextRequest(`${SITE}/api/oauth/token`, {
    method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded", "content-length": String(form.byteLength) },
  }));
  assert.ok(passed(withLength), "an OAuth client's form-encoded token request");
  const { stream } = source(PUBLIC_LIMIT);
  assert.ok(passed(await proxy(proxied("/api/auth/login", stream, { "content-type": "application/json" }))), "exactly the limit, chunked");
  assert.ok(passed(await proxy(proxied("/api/auth/logout", null))), "no body at all");
});

test("proxy: a declared Content-Length over the limit is refused without reading a byte", async () => {
  const { stream, meter } = source(1_000_000);
  const res = await proxy(proxied("/api/oauth/register", stream, { "content-length": "1000000" }));
  assert.equal(res.status, 413);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(meter.pulled <= CHUNK, `read ${meter.pulled} bytes of a body it had already refused`);
});

test("proxy: a POST to a page (no page takes a body) is held to the small limit too", async () => {
  const { stream } = source(500_000);
  const res = await proxy(proxied("/login", stream));
  assert.equal(res.status, 413);
});

test("proxy: a signed-in JSON route is limited on bytes read — 8 MB passes, one byte more does not", async () => {
  const ok = source(MAX_JSON_BODY);
  assert.ok(passed(await proxy(proxied("/api/projects", ok.stream, bearer))));
  const over = source(MAX_JSON_BODY + 1);
  const res = await proxy(proxied("/api/projects", over.stream, bearer));
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /too large.*8 MB/);
});

test("proxy: upload routes keep their real ceiling — 32 MB passes, one byte more does not", async () => {
  const ok = source(MAX_UPLOAD_BODY);
  assert.ok(passed(await proxy(proxied("/api/claude/sync", ok.stream, bearer))), "the agent's largest sync request");
  const over = source(MAX_UPLOAD_BODY + 1);
  assert.equal((await proxy(proxied("/api/uploads", over.stream, bearer))).status, 413);
});

test("proxy: a body to a private path without a credential is refused and nothing more is read", async () => {
  const { stream, meter } = source(5_000_000);
  const res = await proxy(proxied("/api/projects", stream));
  assert.equal(res.status, 401);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(meter.pulled <= CHUNK, `read ${meter.pulled} bytes for a request it refused`);
});

test("proxy: a client that stalls mid-body and goes away does not leave the proxy waiting", async () => {
  const ac = new AbortController();
  const pending = proxy(proxied("/api/projects", stalled(1000), bearer, ac.signal));
  setTimeout(() => ac.abort(), 20);
  const res = await Promise.race([pending, new Promise<"hung">((r) => setTimeout(() => r("hung"), 2000))]);
  assert.notEqual(res, "hung", "the proxy is still waiting for a body that will never come");
  assert.equal(passed(res as Response), false, "a body that never finished must not reach the route");
});

/*
  Next's tee: for a request the proxy runs on, Next copies the body into TWO streams — one for the
  proxy, one kept for the route — pushing the SAME Buffer into both. These pin down that the proxy's
  own stream does not keep a queue of chunks after it has decided. That is tidiness, not a memory
  saving: the route's copy references the same bytes until the upload ends, and freeing it is the
  production guard's job (server/bodyGuard.cjs, test/secLimits2.test.ts).
*/
async function throughNextTee(path: string, bytes: number, headers: Record<string, string>) {
  const input = new PassThrough();
  const tee = getCloneableBody(input as unknown as IncomingMessage, 32 * 1024 * 1024);
  const proxyCopy = tee.cloneBodyStream();
  const req = new NextRequest(`${SITE}${path}`, { method: "POST", headers, body: proxyCopy as unknown as ReadableStream<Uint8Array> });
  const verdict = proxy(req);
  const chunk = Buffer.alloc(CHUNK, 0x20);
  for (let sent = 0; sent < bytes; sent += CHUNK) {
    input.write(chunk.subarray(0, Math.min(CHUNK, bytes - sent)));
    await new Promise((r) => setImmediate(r));
  }
  input.end();
  const res = await verdict;
  await tee.finalize();
  await new Promise((r) => setTimeout(r, 10));
  return { res, proxyCopyHeld: proxyCopy.readableLength };
}

test("tee: the proxy's copy of an anonymous body is let go, refused or not", async () => {
  const refused = await throughNextTee("/api/projects", 3_000_000, {});
  assert.equal(refused.res.status, 401);
  assert.equal(refused.proxyCopyHeld, 0, "an unauthenticated request left its body in the proxy's copy");
  const tooBig = await throughNextTee("/api/oauth/token", 3_000_000, {});
  assert.equal(tooBig.res.status, 413);
  assert.equal(tooBig.proxyCopyHeld, 0);
  const fine = await throughNextTee("/api/projects", 3_000_000, bearer);
  assert.ok(passed(fine.res));
  assert.equal(fine.proxyCopyHeld, 0, "a signed-in upload kept a second copy in the proxy's stream");
});

test("next.config: Next's own copy of a body stops just above the largest body any route takes", () => {
  const cap = nextConfig.experimental?.proxyClientMaxBodySize;
  assert.equal(typeof cap, "number");
  // Above the upload limit by more than one socket chunk: a body over the limit is still COUNTED
  // as over by the proxy, instead of reaching the route cut short at Next's cap.
  assert.ok((cap as number) > MAX_UPLOAD_BODY + 1024 * 1024, `cap ${cap}`);
  // And no higher than Cloud Run's own HTTP/1 request ceiling: nothing larger can arrive anyway.
  assert.ok((cap as number) <= 32 * 1024 * 1024, `cap ${cap}`);
});

test("next.config: every response says nosniff, a strict referrer policy and no framing", async () => {
  // Compiled exactly as Next compiles a `headers()` source for its routes manifest.
  const { buildCustomRoute } = await import("next/dist/lib/build-custom-route");
  const rules = (await nextConfig.headers!()).map((r) => ({ ...r, re: new RegExp(buildCustomRoute("header", r).regex) }));
  const applied = (path: string) => {
    const out: Record<string, string> = {};
    for (const r of rules) if (r.re.test(path)) for (const h of r.headers) out[h.key.toLowerCase()] = h.value;
    return out;
  };
  for (const path of ["/", "/login", "/projects/p1", "/api/projects", "/api/uploads/x.png", "/api/icon-catalog/primitive/a1", "/.well-known/oauth-authorization-server"]) {
    const h = applied(path);
    assert.equal(h["x-content-type-options"], "nosniff", path);
    assert.equal(h["referrer-policy"], "strict-origin-when-cross-origin", path);
    assert.equal(h["x-frame-options"], "DENY", path);
  }
  for (const path of ["/", "/login", "/projects/p1", "/oauth/authorize", "/activate"]) {
    assert.equal(applied(path)["content-security-policy"], "frame-ancestors 'none'", path);
  }
  // >>> A Content-Security-Policy set here would REPLACE the one a route sets on stored files
  // (Next only adds a route's header when the config has not already set it): /api is left alone.
  for (const path of ["/api/uploads/x.png", "/api/icon-catalog/primitive/a1", "/api/drive/d1/raw"]) {
    assert.equal(applied(path)["content-security-policy"], undefined, path);
  }
});

/* ── readJson: the route's own limit, on bytes read ── */

function routeRequest(path: string, body: ReadableStream<Uint8Array>) {
  return new Request(`${SITE}${path}`, { method: "POST", body, duplex: "half" } as RequestInit);
}

async function refusal(p: Promise<unknown>): Promise<BodyErrorLike> {
  try { await p; } catch (e) { if (e instanceof BodyError) return e; throw e; }
  assert.fail("the body was accepted");
}
type BodyErrorLike = InstanceType<typeof BodyError>;

test("readJson: a chunked body past a JSON route's 8 MB is refused with 413 after reading about 8 MB", async () => {
  const { stream, meter } = source(20_000_000);
  const e = await refusal(readJson(routeRequest("/api/projects", stream), "any"));
  assert.equal(e.status, 413);
  assert.match(e.message, /8 MB/);
  assert.ok(meter.pulled <= MAX_JSON_BODY + CHUNK, `read ${meter.pulled} bytes`);
});

test("readJson: a public route's body is held to 64 KB without any help from the proxy", async () => {
  const { stream, meter } = source(1_000_000);
  const e = await refusal(readJson(routeRequest("/api/auth/login", stream), "any"));
  assert.equal(e.status, 413);
  assert.match(e.message, /64 KB/);
  assert.ok(meter.pulled <= PUBLIC_LIMIT + CHUNK, `read ${meter.pulled} bytes`);
});

test("readJson: ordinary bodies still parse — chunked, with a BOM, and a large sync piece with its own limit", async () => {
  const enc = new TextEncoder();
  const one = (bytes: Uint8Array) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } });
  assert.deepEqual(await readJson(routeRequest("/api/auth/login", one(enc.encode('{"email":"a@example.com","password":"pw"}'))), "any"), { email: "a@example.com", password: "pw" });
  assert.deepEqual(await readJson(routeRequest("/api/projects", one(enc.encode('﻿{"name":"é"}'))), "any"), { name: "é" });
  const big = enc.encode(JSON.stringify({ chunk: "x".repeat(20_000_000) }));
  const got = await readJson<{ chunk: string }>(routeRequest("/api/claude/sync", one(big)), "any", MAX_UPLOAD_BODY);
  assert.equal(got.chunk.length, 20_000_000);
  const bad = await refusal(readJson(routeRequest("/api/projects", one(enc.encode("{nope"))), "any"));
  assert.equal(bad.status, 400);
});
