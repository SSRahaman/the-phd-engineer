import { test } from "node:test";
import assert from "node:assert/strict";

/*
  Routes that are open to anyone, or that take large JSON, hold their OWN body limit on the bytes
  they read — not only a Content-Length check followed by req.json()/req.text(), which reads a
  chunked body (no Content-Length) whole. The proxy counts too; these make each route safe without it.

  Every body here is sent WITHOUT a Content-Length, from a source that counts how many bytes were
  pulled out of it, so "refused" also means "refused after reading little more than the limit".
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-limits2-routes";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";

const { readParams } = await import("../src/lib/auth/oauthHttp");
const register = await import("../src/app/api/oauth/register/route");
const mcp = await import("../src/app/api/mcp/route");
const { signPrincipal, PRINCIPAL_HEADER, localPrincipal } = await import("../src/lib/auth/principal");

const SITE = "https://phd.example.com";
const CHUNK = 64 * 1024;
const PUBLIC_LIMIT = 64_000;

/** A body of `total` bytes, produced only as it is read, that records how much was pulled. */
function source(total: number, fill = 0x61) {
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

const once = (text: string) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } });

function post(path: string, body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) {
  return new Request(`${SITE}${path}`, { method: "POST", body, headers, duplex: "half" } as RequestInit);
}

test("oauth readParams: a chunked body past 64 KB is read no further and gives no fields", async () => {
  for (const type of ["application/x-www-form-urlencoded", "application/json"]) {
    const { stream, meter } = source(2_000_000);
    assert.deepEqual(await readParams(post("/api/oauth/token", stream, { "content-type": type })), {}, type);
    assert.ok(meter.pulled <= PUBLIC_LIMIT + CHUNK, `${type}: read ${meter.pulled} bytes`);
  }
  // A declared oversize is not read at all.
  const { stream, meter } = source(2_000_000);
  assert.deepEqual(await readParams(post("/api/oauth/token", stream, { "content-length": "2000000" })), {});
  assert.ok(meter.pulled <= CHUNK, `read ${meter.pulled} bytes of a declared oversize`);
});

test("oauth readParams: ordinary token requests still parse — form-encoded or JSON, chunked", async () => {
  assert.deepEqual(
    await readParams(post("/api/oauth/token", once("grant_type=refresh_token&refresh_token=phd_r_x&client_id=c1"), { "content-type": "application/x-www-form-urlencoded" })),
    { grant_type: "refresh_token", refresh_token: "phd_r_x", client_id: "c1" },
  );
  assert.deepEqual(
    await readParams(post("/api/oauth/device/code", once('{"client_id":"c1","scope":"read","n":3}'), { "content-type": "application/json" })),
    { client_id: "c1", scope: "read" },
  );
});

test("oauth register: a chunked body past 64 KB is refused after reading about 64 KB", async () => {
  const { stream, meter } = source(2_000_000);
  const res = await register.POST(post("/api/oauth/register", stream, { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" }));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "invalid_client_metadata", error_description: "body too large" });
  assert.ok(meter.pulled <= PUBLIC_LIMIT + CHUNK, `read ${meter.pulled} bytes`);
});

test("oauth register: a real client's metadata, chunked, still registers", async () => {
  const meta = JSON.stringify({ client_name: "Claude Code", redirect_uris: ["http://localhost:53682/callback"], token_endpoint_auth_method: "none" });
  const res = await register.POST(post("/api/oauth/register", once(meta), { "content-type": "application/json", "x-forwarded-for": "203.0.113.8" }));
  assert.equal(res.status, 201, await res.clone().text());
  assert.equal((await res.json()).client_name, "Claude Code");
  const bad = await register.POST(post("/api/oauth/register", once("{nope"), { "x-forwarded-for": "203.0.113.8" }));
  assert.equal((await bad.json()).error_description, "the body must be JSON");
});

const signed = { [PRINCIPAL_HEADER]: signPrincipal({ ...localPrincipal(), kind: "token", scopes: ["read"], tokenId: "t_limits" }) };

test("mcp: a chunked JSON-RPC body past 4 MB is refused with 413 after reading about 4 MB", async () => {
  const { stream, meter } = source(20_000_000);
  const res = await mcp.POST(post("/api/mcp", stream, { ...signed, "content-type": "application/json" }));
  assert.equal(res.status, 413);
  assert.deepEqual((await res.json()).error, { code: -32600, message: "Request too large" });
  assert.ok(meter.pulled <= 4_000_000 + CHUNK, `read ${meter.pulled} bytes`);
});

test("mcp: initialize sent chunked still answers, and a broken body is a parse error", async () => {
  const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  const res = await mcp.POST(post("/api/mcp", once(init), { ...signed, "content-type": "application/json" }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).result.serverInfo.name, "phd-engineer");
  const bad = await mcp.POST(post("/api/mcp", once("{nope"), signed));
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, -32700);
});
