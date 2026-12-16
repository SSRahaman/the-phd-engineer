import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// `next` ships CommonJS files with no `exports` map, so Node's ESM resolver wants the ".js" that
// the bundler adds on its own (the same hook test/secLimits.test.ts uses to load the proxy).
register(
  "data:text/javascript," + encodeURIComponent(`
    export async function resolve(spec, ctx, next) {
      if (/^next\\/(server|dist\\/.+)$/.test(spec) && !spec.endsWith(".js")) return next(spec + ".js", ctx);
      return next(spec, ctx);
    }`),
  import.meta.url,
);

/*
  The sign-in-free dashboard and the name it is called by.

  >>> WHY these tests: with no sign-in, the dashboard trusts a browser request that says it is
  "same origin". A website the owner only VISITS can earn that label: it is served from its own
  name, then re-points that name at 127.0.0.1 (DNS rebinding). Its requests now reach the local
  dashboard, same-origin as far as the browser can tell, with no credential to forge. The one
  thing the page cannot fake is the `Host` header — so the gate refuses any name that someone on
  the public internet could own. A mistake here is not a bug a screen shows; it is every project
  readable, and every write tool callable, by any page the owner opens.

  The first half pins the rule (pure functions). The second half runs the real gate, src/proxy.ts,
  the way Next calls it.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-local-host";
delete process.env.PHD_AUTH;
delete process.env.PHD_MODE;
delete process.env.K_SERVICE;
delete process.env.PHD_PUBLIC_URL;
delete process.env.PHD_ALLOWED_HOSTS;

const { hostnameOf, isPrivateHostname, localRequestOk, HOST_REFUSED } = await import("../src/lib/auth/policy");
const { allowedLocalHosts } = await import("../src/lib/runtime");
const { NextRequest } = await import("next/server");
const { default: proxy } = await import("../src/proxy");
const { mintToken } = await import("../src/lib/auth/tokens");
const { createUser } = await import("../src/lib/auth/users");

const owner = (await createUser({ email: "local-host-owner@example.com", name: "Owner", role: "owner", passwordHash: null }))!;
const { raw: TOKEN } = await mintToken({ kind: "api", name: "local-host", userId: owner.id, scopes: ["read"] });

const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });

test("local host: a Host header is reduced to its name, or to nothing", () => {
  assert.equal(hostnameOf("localhost:3000"), "localhost");
  assert.equal(hostnameOf("LocalHost"), "localhost");
  assert.equal(hostnameOf("127.0.0.1:4319"), "127.0.0.1");
  assert.equal(hostnameOf("[::1]:3000"), "[::1]");
  assert.equal(hostnameOf("[::1]"), "[::1]");
  assert.equal(hostnameOf("mac-mini.local:3000"), "mac-mini.local");
  // a final dot is the same name, written in full: it must not slip past a suffix check
  assert.equal(hostnameOf("evil.example.:3000"), "evil.example");
  assert.equal(hostnameOf("localhost."), "localhost");
  for (const bad of ["", " ", "a b", "evil.example/path", "user@localhost", "localhost:port", "[::1", "[::1]x", "[zz]", "evil..example", ".", "a".repeat(301)]) {
    assert.equal(hostnameOf(bad), null, JSON.stringify(bad));
  }
});

test("local host: private means a name nobody on the internet can point at this computer", () => {
  for (const name of [
    "localhost", "app.localhost", "127.0.0.1", "192.168.1.20", "10.0.0.5", "0.0.0.0", "[::1]", "[fe80::1]",
    "mac-mini", "mac-mini.local", "phd.test", "dash.internal", "nas.home.arpa",
    // one word is private whatever it spells: public DNS has no one-word names to hand out
    "evillocal",
  ]) {
    assert.equal(isPrivateHostname(name), true, name);
  }
  for (const name of [
    "evil.example", "evil.example.com", "abc.ngrok.app", "dash.example.com",
    // look-alikes: the private word must be the END of the name, as a whole label
    "localhost.evil.example", "local.evil.example", "notlocal.example", "127.0.0.1.evil.example", "evil-localhost.com", "xlocal.com", "evil.notlocal",
    // not an address a browser would send as one
    "256.1.1.1", "1.2.3", "1.2.3.4.5", "",
  ]) {
    assert.equal(isPrivateHostname(name), false, name);
  }
});

test("local host: every name a request states must pass — Host, X-Forwarded-Host, Origin", () => {
  const none: string[] = [];
  assert.equal(localRequestOk(h({ host: "localhost:3000" }), none), true);
  assert.equal(localRequestOk(h({ host: "localhost:3000", origin: "http://localhost:3000" }), none), true);
  assert.equal(localRequestOk(h({ host: "127.0.0.1:3000", origin: "null" }), none), true);
  assert.equal(localRequestOk(h({}), none), false, "no Host at all");
  assert.equal(localRequestOk(h({ host: "evil.example:3000" }), none), false);
  assert.equal(localRequestOk(h({ host: "evil.example:3000", "sec-fetch-site": "same-origin" }), none), false);
  // a hostile page posting at localhost: the Host is ours, the Origin is not
  assert.equal(localRequestOk(h({ host: "localhost:3000", origin: "https://evil.example" }), none), false);
  assert.equal(localRequestOk(h({ host: "localhost:3000", origin: "not a url" }), none), false);
  assert.equal(localRequestOk(h({ host: "localhost:3000", origin: "chrome-extension://abcdefgh" }), none), false);
  // page script can set X-Forwarded-Host: it may only ever make the answer stricter
  assert.equal(localRequestOk(h({ host: "evil.example:3000", "x-forwarded-host": "localhost" }), none), false);
  assert.equal(localRequestOk(h({ host: "127.0.0.1:3000", "x-forwarded-host": "evil.example" }), none), false);
  assert.equal(localRequestOk(h({ host: "127.0.0.1:3000", "x-forwarded-host": "localhost, evil.example" }), none), false);
  assert.equal(localRequestOk(h({ host: "127.0.0.1:3000", "x-forwarded-host": "phd.test" }), none), true);
  // the owner's own list
  assert.equal(localRequestOk(h({ host: "dash.example.com" }), ["dash.example.com"]), true);
  assert.equal(localRequestOk(h({ host: "dash.example.com:8443", origin: "https://dash.example.com:8443" }), ["dash.example.com"]), true);
  assert.equal(localRequestOk(h({ host: "other.example.com" }), ["dash.example.com"]), false);
  assert.equal(localRequestOk(h({ host: "evil-dash.example.com" }), ["dash.example.com"]), false);
});

test("local host: the owner's list comes from PHD_ALLOWED_HOSTS and PHD_PUBLIC_URL", () => {
  try {
    assert.deepEqual(allowedLocalHosts(), []);
    process.env.PHD_ALLOWED_HOSTS = " Dash.Example.com:8443 , tunnel.example.net ,, not a host ";
    process.env.PHD_PUBLIC_URL = "https://phd.example.org/";
    assert.deepEqual(allowedLocalHosts().sort(), ["dash.example.com", "phd.example.org", "tunnel.example.net"]);
    process.env.PHD_PUBLIC_URL = "nonsense";
    assert.deepEqual(allowedLocalHosts().sort(), ["dash.example.com", "tunnel.example.net"]);
  } finally {
    delete process.env.PHD_ALLOWED_HOSTS;
    delete process.env.PHD_PUBLIC_URL;
  }
});

/* ── the real gate ─────────────────────────────────────────────────────────────── */

type Init = { method?: string; headers?: Record<string, string>; body?: string };
async function gate(path: string, host: string | null, init: Init = {}) {
  const headers: Record<string, string> = { ...(host ? { host } : {}), ...(init.headers ?? {}) };
  const res = await proxy(new NextRequest(`http://127.0.0.1:3000${path}`, { method: init.method ?? "GET", headers, body: init.body }));
  return { res, through: res.headers.get("x-middleware-next") === "1" };
}

test("gate, no sign-in: the owner's own names reach every page and route, as before", async () => {
  for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "192.168.1.20:3000", "mac-mini:3000", "mac-mini.local:3000", "phd.test"]) {
    assert.equal((await gate("/projects", host)).through, true, `page via ${host}`);
    assert.equal((await gate("/api/projects", host, { headers: { "sec-fetch-site": "same-origin" } })).through, true, `api via ${host}`);
    const post = await gate("/api/mcp", host, { method: "POST", headers: { "sec-fetch-site": "same-origin", origin: `http://${host}`, "content-type": "application/json" }, body: "{}" });
    assert.equal(post.through, true, `mcp via ${host}`);
  }
});

test("gate, no sign-in: a page that re-pointed its own name at this computer is refused everywhere", async () => {
  // exactly what the browser sends once evil.example resolves to 127.0.0.1: its own name, and "same-origin"
  const rebound = { "sec-fetch-site": "same-origin" };

  const page = await gate("/projects", "evil.example:3000", { headers: rebound });
  assert.equal(page.through, false);
  assert.equal(page.res.status, 403);
  assert.match(page.res.headers.get("content-type") ?? "", /^text\/plain/);
  const text = await page.res.text();
  assert.equal(text, HOST_REFUSED);
  assert.ok(!text.includes("evil"), "the refusal echoes nothing from the request");

  const api = await gate("/api/projects", "evil.example:3000", { headers: rebound });
  assert.equal(api.res.status, 403);
  assert.deepEqual(await api.res.json(), { error: HOST_REFUSED, code: "host_not_allowed" });

  const write = await gate("/api/projects", "evil.example:3000", { method: "POST", headers: { ...rebound, origin: "http://evil.example:3000", "content-type": "application/json" }, body: "{}" });
  assert.equal(write.res.status, 403);

  // the MCP endpoint answers in its own protocol's shape (403: an invalid Origin, as the transport asks)
  const mcp = await gate("/api/mcp", "evil.example:3000", { method: "POST", headers: { ...rebound, origin: "http://evil.example:3000", "content-type": "application/json" }, body: "{}" });
  assert.equal(mcp.res.status, 403);
  const body = await mcp.res.json() as { jsonrpc: string; id: null; error: { code: number; message: string } };
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.id, null);
  assert.equal(body.error.message, HOST_REFUSED);

  assert.equal((await gate("/projects", null)).res.status, 403, "no Host header at all");
  assert.equal((await gate("/projects", "localhost.evil.example:3000")).res.status, 403, "a look-alike");
});

test("gate, no sign-in: a hostile page cannot talk its way past with headers it can set", async () => {
  // X-Forwarded-Host is settable by page script: it must never stand in for Host
  assert.equal((await gate("/api/projects", "evil.example:3000", { headers: { "x-forwarded-host": "localhost:3000", "sec-fetch-site": "same-origin" } })).res.status, 403);
  // a page on another site posting at localhost without a token
  assert.equal((await gate("/api/mcp", "127.0.0.1:3000", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" })).res.status, 403);
  // an Authorization header is not a token. Most GET routes do not check one in this posture, so
  // the gate must: a made-up header may not open the API (this was caught on a real run, not by review)
  for (const authorization of ["Bearer anything", "Bearer ", "Basic dXNlcjpwYXNz", "anything", `Token ${TOKEN}`]) {
    assert.equal((await gate("/api/projects", "evil.example:3000", { headers: { authorization, "sec-fetch-site": "same-origin" } })).res.status, 403, authorization.slice(0, 12));
  }
  // and no header opens a PAGE, not even a real token: pages take no token, so they keep the name rule
  assert.equal((await gate("/projects", "evil.example:3000", { headers: { authorization: "Bearer anything" } })).res.status, 403);
  assert.equal((await gate("/projects", "evil.example:3000", { headers: { authorization: `Bearer ${TOKEN}` } })).res.status, 403);
});

test("gate, no sign-in: a real token opens the API by any name; public paths stay public", async () => {
  // e.g. the agent on another computer, reaching the dashboard by a public name with its token
  assert.equal((await gate("/api/projects", "dash.example.com", { headers: { authorization: `Bearer ${TOKEN}` } })).through, true);
  assert.equal((await gate("/api/mcp", "dash.example.com", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, origin: "https://inspector.example", "content-type": "application/json" }, body: "{}" })).through, true);
  // nothing private is served on these, and an installer or a health check may come by any name
  assert.equal((await gate("/api/health", "dash.example.com")).through, true);
  assert.equal((await gate("/login", "dash.example.com")).through, true);
  // a browser's CORS preflight for the MCP endpoint carries no data
  assert.equal((await gate("/api/mcp", "dash.example.com", { method: "OPTIONS", headers: { origin: "https://inspector.example" } })).through, true);
});

test("gate, no sign-in: the owner can add a name; with sign-in on, the name is free and the credential decides", async () => {
  try {
    assert.equal((await gate("/projects", "dash.example.com")).res.status, 403);
    process.env.PHD_ALLOWED_HOSTS = "dash.example.com";
    assert.equal((await gate("/projects", "dash.example.com")).through, true);
    assert.equal((await gate("/projects", "other.example.com")).res.status, 403);
    delete process.env.PHD_ALLOWED_HOSTS;

    process.env.PHD_PUBLIC_URL = "https://tunnel.example.net";
    assert.equal((await gate("/projects", "tunnel.example.net")).through, true);
    delete process.env.PHD_PUBLIC_URL;

    // sign-in required: no name is refused for being public — the missing credential is what is refused
    process.env.PHD_AUTH = "required";
    const api = await gate("/api/projects", "dash.example.com");
    assert.equal(api.res.status, 401);
    const page = await gate("/projects", "dash.example.com");
    assert.ok(page.res.status >= 300 && page.res.status < 400, "a page sends the visitor to sign in");
  } finally {
    delete process.env.PHD_ALLOWED_HOSTS;
    delete process.env.PHD_PUBLIC_URL;
    delete process.env.PHD_AUTH;
  }
});
