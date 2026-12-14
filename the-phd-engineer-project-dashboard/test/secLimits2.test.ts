import { test } from "node:test";
import assert from "node:assert/strict";
import { register, createRequire } from "node:module";
import http from "node:http";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";

// `next` ships CommonJS files with no `exports` map, so Node's ESM resolver wants the ".js" that
// the bundler adds on its own (the same hook as test/secLimits.test.ts).
register(
  "data:text/javascript," + encodeURIComponent(`
    export async function resolve(spec, ctx, next) {
      if (/^next\\/(server|dist\\/.+)$/.test(spec) && !spec.endsWith(".js")) return next(spec + ".js", ctx);
      return next(spec, ctx);
    }`),
  import.meta.url,
);

/*
  The production body guard (server/bodyGuard.cjs), driven through a REAL http.Server whose request
  listener does what Next's own server does with a body (next-server runMiddleware + router-server):

   - tee the body with Next's own getCloneableBody (next/dist/server/body-streams), capped at
     next.config's proxyClientMaxBodySize;
   - run the real src/proxy.ts through Next's own adapter, on the proxy's copy;
   - `await finalize()` in a finally — Next waits for the WHOLE upload here, even after the proxy
     refused, and only then sends the proxy's answer;
   - send the proxy's answer, or run a stand-in route that reads the copy Next kept for it.

  >>> WHY: that wait is the hole. An anonymous client that sends 8 MB and stops sending never gets
  its 401, and Next holds the 8 MB until Node's 5-minute request timeout. These tests measure the
  memory (process.memoryUsage().arrayBuffers) with and without the guard.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-limits2";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "http://127.0.0.1";

// A server made with Node's own createServer, kept from BEFORE the guard is loaded: the control.
const plainCreateServer = http.createServer;
const require = createRequire(import.meta.url);
const guard = require("../server/bodyGuard.cjs") as {
  maxBodyFor(path: string): number; pathOf(target: string): string; LINGER_MS: number;
  MAX_PUBLIC_BODY: number; MAX_JSON_BODY: number; MAX_UPLOAD_BODY: number;
};

const { getCloneableBody } = await import("next/dist/server/body-streams");
const { adapter } = await import("next/dist/server/web/adapter");
const { signalFromNodeResponse } = await import("next/dist/server/web/spec-extension/adapters/next-request");
const { default: proxy } = await import("../src/proxy");
const policy = await import("../src/lib/auth/policy");
const { mintToken } = await import("../src/lib/auth/tokens");
const { createUser } = await import("../src/lib/auth/users");
const nextConfig = (await import("../next.config")).default;

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const CAP = nextConfig.experimental!.proxyClientMaxBodySize as number;
const CHUNK = 64 * 1024;
const MB = 1_000_000;

const owner = (await createUser({ email: "limits2-owner@example.com", name: "Owner", role: "owner", passwordHash: null }))!;
const { raw: TOKEN } = await mintToken({ kind: "api", name: "limits2", userId: owner.id, scopes: ["write"] });
const bearer = { authorization: `Bearer ${TOKEN}` };

/* ── a server that handles a body the way Next does ── */

type Route = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

/** What the stand-in route saw, and how much of each body reached Next's copy. */
const seen = { routeCalls: 0, listenerCalls: 0, nextCopyBytes: new Map<string, number>() };

/** The stand-in route: reads the body Next kept for it, answers with its size. */
const echoRoute: Route = async (req, res) => {
  seen.routeCalls++;
  let n = 0;
  for await (const c of req as AsyncIterable<Buffer>) n += c.length;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ got: n }));
};

/** The listener: the body handling of next-server's runMiddleware and router-server, around the real proxy. */
function nextLike(route: Route) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    seen.listenerCalls++;
    const port = (req.socket.localAddress && (req.socket.address() as AddressInfo).port) || 0;
    const tag = String(req.headers["x-test-tag"] || "");
    if (tag) { seen.nextCopyBytes.set(tag, 0); req.on("data", (c: Buffer) => seen.nextCopyBytes.set(tag, seen.nextCopyBytes.get(tag)! + c.length)); }
    const method = req.method!;
    const hasBody = method !== "GET" && method !== "HEAD";
    const body = getCloneableBody(req as never, CAP);
    let result: { response: Response } | undefined;
    try {
      try {
        result = await adapter({
          handler: proxy,
          request: {
            headers: req.headers, method, url: `http://127.0.0.1:${port}${req.url}`, page: {},
            nextConfig: { basePath: "", i18n: undefined, trailingSlash: false, experimental: {} },
            body: hasBody ? body.cloneBodyStream() : undefined,
            signal: signalFromNodeResponse(res),
            waitUntil: undefined,
          },
          page: "middleware",
        } as never) as { response: Response };
      } finally {
        // >>> next-server.js runMiddleware: the proxy's answer waits for the end of the upload.
        if (hasBody) await body.finalize();
      }
    } catch {
      if (!res.headersSent && !res.destroyed) { res.statusCode = 500; res.end(); }
      return;
    }
    // router-server.js / resolve-routes.js: an answer already sent is left alone.
    if (res.closed || res.writableEnded) return;
    const r = result!.response;
    if (r.headers.get("x-middleware-next") === "1") return route(req, res);
    res.statusCode = r.status;
    for (const [k, v] of r.headers) res.setHeader(k, v);
    res.end(Buffer.from(await r.arrayBuffer()));
  };
}

async function listen(create: typeof http.createServer, route: Route = echoRoute) {
  const server = create(nextLike(route) as never);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

type Outcome = { status: number; body: string; headers: http.IncomingHttpHeaders };

/** Send `bytes` of body (chunked unless a Content-Length header is given); `end: false` leaves the upload unfinished. */
function upload(port: number, path: string, bytes: number, opts: { headers?: Record<string, string>; end?: boolean; agent?: http.Agent; method?: string } = {}) {
  const chunk = Buffer.alloc(CHUNK, 0x20);
  const req = http.request({ host: "127.0.0.1", port, path, method: opts.method ?? "POST", headers: { "content-type": "application/json", ...opts.headers }, agent: opts.agent });
  let closedAt = 0;
  const sent = new Promise<number>((done) => {
    let n = 0;
    const pump = () => {
      while (n < bytes) {
        const k = Math.min(CHUNK, bytes - n);
        n += k;
        if (!req.write(chunk.subarray(0, k))) { req.once("drain", pump); return; }
      }
      if (opts.end !== false) req.end();
      else if (n === 0) req.flushHeaders();
      done(n);
    };
    req.on("error", () => done(n));
    req.on("close", () => done(n));
    pump();
  });
  const response = new Promise<Outcome | null>((resolve) => {
    req.on("response", (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => resolve({ status: res.statusCode!, body: b, headers: res.headers }));
      res.on("error", () => resolve({ status: res.statusCode!, body: b, headers: res.headers }));
    });
    req.on("error", () => resolve(null));
  });
  req.on("socket", (s) => s.on("close", () => { closedAt = Date.now(); }));
  return { req, sent, response, closedAt: () => closedAt };
}

const until = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms))]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function heldBuffers(): number { gc(); gc(); return process.memoryUsage().arrayBuffers; }

/* ── the limits table ── */

test("guard: its limit table equals policy.ts maxBodyFor() for every kind of path", () => {
  const paths = [
    "/", "/login", "/setup", "/projects/p1", "/oauth/authorize", "/activate", "/.well-known/oauth-authorization-server",
    "/manifest.webmanifest", "/icon.svg", "/robots.txt",
    "/api/health", "/api/auth/login", "/api/auth/setup", "/api/auth/google/start", "/api/oauth/token", "/api/oauth/register",
    "/api/oauth/device/code", "/api/oauth/revoke", "/api/cron/housekeeping",
    "/api/projects", "/api/projects/p1", "/api/projects/p1/logo", "/api/mcp", "/api/cards/c1", "/api/access/tokens",
    "/api/gcp-icons/overrides", "/api/agent/resolve", "/api/healthz", "/api/authx", "/api/claude/sync/x",
    "/api/uploads", "/api/drive/upload", "/api/projects/p1/assets", "/api/projects/p%201/assets", "/api/claude/sync",
    "/api/uploads/x.png", "/api/projects/p1/assets/a1", "/api/", "/api",
  ];
  for (const p of paths) assert.equal(guard.maxBodyFor(p), policy.maxBodyFor(p), p);
  assert.deepEqual(
    [guard.MAX_PUBLIC_BODY, guard.MAX_JSON_BODY, guard.MAX_UPLOAD_BODY],
    [policy.MAX_PUBLIC_BODY, policy.MAX_JSON_BODY, policy.MAX_UPLOAD_BODY],
  );
});

test("policy: the project logo route takes JSON { assetId }, so it gets the 8 MB JSON limit, not 32 MB", () => {
  assert.equal(policy.maxBodyFor("/api/projects/p1/logo"), policy.MAX_JSON_BODY);
  assert.equal(guard.maxBodyFor("/api/projects/p1/logo"), policy.MAX_JSON_BODY);
  assert.equal(policy.maxBodyFor("/api/projects/p1/assets"), policy.MAX_UPLOAD_BODY);
});

test("guard: dot segments cannot borrow a larger limit — the path is resolved as Next resolves it", () => {
  for (const [target, path] of [
    ["/_next/static/../../api/uploads", "/api/uploads"],
    ["/api/auth/%2e%2e/uploads", "/api/uploads"],
    ["/api/uploads/../auth/login", "/api/auth/login"],
    ["/api/claude/sync?x=1", "/api/claude/sync"],
    ["http://evil.example/api/oauth/token", "/api/oauth/token"],
  ] as const) {
    assert.equal(guard.pathOf(target), path, target);
    assert.equal(guard.maxBodyFor(guard.pathOf(target)), policy.maxBodyFor(path), target);
  }
  // A target that does not parse gets the smallest limit.
  assert.equal(guard.maxBodyFor(guard.pathOf("http://[bad")), policy.MAX_PUBLIC_BODY);
});

/* ── the attack: anonymous uploads that stop sending ── */

test("guard: 10 anonymous 8 MB uploads that stop sending get their 401 and are freed within a second", async (t) => {
  const N = 10, BYTES = 8 * MB;

  // Control first: Node's plain server, the same Next-like handling. Nothing is answered; everything is held.
  {
    const s = await listen(plainCreateServer);
    const before = heldBuffers();
    const ups = Array.from({ length: N }, () => upload(s.port, "/api/projects", BYTES, { end: false }));
    await Promise.all(ups.map((u) => u.sent));
    await sleep(500);
    const held = heldBuffers() - before;
    const answered = (await Promise.all(ups.map((u) => until(u.response, 1)))).filter((r) => r !== "timeout").length;
    t.diagnostic(`without the guard: ${(held / MB).toFixed(1)} MB held, ${answered} of ${N} answered`);
    assert.equal(answered, 0, "without the guard Next answers nothing until the uploads end");
    assert.ok(held > N * BYTES * 0.8, `the control should hold the bodies (held ${held})`);
    for (const u of ups) u.req.destroy();
    await s.close();
    await sleep(200);
  }

  const s = await listen(http.createServer);
  const before = heldBuffers();
  const ups = Array.from({ length: N }, () => upload(s.port, "/api/projects", BYTES, { end: false }));
  const answers = await until(Promise.all(ups.map((u) => u.response)), 3000);
  assert.notEqual(answers, "timeout", "the 401s never came");
  for (const a of answers as Outcome[]) {
    assert.equal(a.status, 401);
    assert.match(a.body, /unauthorized/);
  }
  const answeredAt = Date.now();
  await sleep(1000);
  const held = heldBuffers() - before;
  t.diagnostic(`with the guard: ${(held / MB).toFixed(1)} MB held one second after the 401s`);
  assert.ok(held < 4 * MB, `still holding ${(held / MB).toFixed(1)} MB a second after answering`);
  await sleep(guard.LINGER_MS);
  for (const u of ups) assert.ok(u.closedAt() > 0 && u.closedAt() - answeredAt <= guard.LINGER_MS + 500, "the connection was left open after the answer");
  await s.close();
});

test("guard: an over-limit body is cut at the path's limit with a 413 — signed in, or not, chunked", async () => {
  const s = await listen(http.createServer);
  try {
    // Signed-in JSON route: 8 MB.
    const big = upload(s.port, "/api/projects", 20 * MB, { headers: { ...bearer, "x-test-tag": "json" }, end: false });
    const a = await until(big.response, 5000);
    assert.notEqual(a, "timeout");
    assert.equal((a as Outcome).status, 413);
    assert.match((a as Outcome).body, /body too large — nothing was saved \(limit 8 MB\)/);
    assert.ok(seen.nextCopyBytes.get("json")! <= policy.MAX_JSON_BODY + CHUNK, `Next's copy took ${seen.nextCopyBytes.get("json")} bytes`);
    await sleep(guard.LINGER_MS + 300);
    assert.ok(big.closedAt() > 0, "the connection of an over-limit upload stays open");

    // A public endpoint, anonymous: 64 KB.
    const pub = upload(s.port, "/api/auth/login", 2 * MB, { headers: { "x-test-tag": "pub" }, end: false });
    const b = await until(pub.response, 3000);
    assert.notEqual(b, "timeout");
    assert.equal((b as Outcome).status, 413);
    assert.match((b as Outcome).body, /limit 64 KB/);
    assert.ok(seen.nextCopyBytes.get("pub")! <= policy.MAX_PUBLIC_BODY + CHUNK, `Next's copy took ${seen.nextCopyBytes.get("pub")} bytes`);
  } finally {
    await s.close();
  }
});

test("guard: a declared Content-Length over the limit is refused at once, before Next or a 100 Continue", async () => {
  const s = await listen(http.createServer);
  try {
    const calls = seen.listenerCalls;
    const up = upload(s.port, "/api/oauth/register", 0, { headers: { "content-length": "1000000" }, end: false });
    const a = await until(up.response, 2000);
    assert.notEqual(a, "timeout", "a declared oversize waited for its body");
    assert.equal((a as Outcome).status, 413);
    assert.equal((a as Outcome).headers.connection, "close");
    // The headers next.config.ts gives every response, though this one never reached Next.
    assert.equal((a as Outcome).headers["x-content-type-options"], "nosniff");
    assert.equal((a as Outcome).headers["x-frame-options"], "DENY");
    assert.equal((a as Outcome).headers["referrer-policy"], "strict-origin-when-cross-origin");
    assert.match((a as Outcome).body, /\(1 MB, limit 64 KB\)/);
    assert.equal(seen.listenerCalls, calls, "Next saw a request the guard had refused");

    // With `Expect: 100-continue` the client is never told to send its body.
    let continued = false;
    const req = http.request({ host: "127.0.0.1", port: s.port, path: "/api/projects", method: "POST", headers: { ...bearer, expect: "100-continue", "content-length": String(9 * MB) } });
    req.on("continue", () => { continued = true; });
    req.on("error", () => {});
    const answered = new Promise<number>((r) => req.on("response", (res) => { res.resume(); r(res.statusCode!); }));
    req.flushHeaders();
    const status = await until(answered, 2000);
    assert.equal(status, 413);
    assert.equal(continued, false, "the client was told to send a body that will be refused");
    req.destroy();

    // And an acceptable one still gets its 100 Continue and goes through.
    const ok = http.request({ host: "127.0.0.1", port: s.port, path: "/api/projects", method: "POST", headers: { ...bearer, expect: "100-continue", "content-length": "11" } });
    ok.on("continue", () => ok.end('{"name":""}'));
    const body = new Promise<string>((r) => ok.on("response", (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => r(b)); }));
    ok.flushHeaders();
    const got = await until(body, 2000);
    assert.deepEqual(JSON.parse(got as string), { got: 11 });
  } finally {
    await s.close();
  }
});

/* ── what must keep working ── */

test("guard: legitimate requests are untouched — chunked JSON, a 30 MB sync, streaming, keep-alive", async () => {
  const sse: Route = async (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (let i = 0; i < 3; i++) { res.write(`data: ${i}\n\n`); await sleep(30); }
    res.end();
  };
  const routes: Route = (req, res) => (req.url === "/api/events" ? sse(req, res) : echoRoute(req, res));
  const s = await listen(http.createServer, routes);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    // A sign-in form, chunked (no Content-Length), from a browser.
    const form = JSON.stringify({ email: "a@example.com", password: "pw" });
    const login = upload(s.port, "/api/auth/login", 0, { end: false });
    login.req.end(form);
    assert.deepEqual(JSON.parse((await login.response)!.body), { got: form.length });

    // The device agent's largest kind of sync request, chunked and with a Content-Length.
    const sync = upload(s.port, "/api/claude/sync", 30 * MB, { headers: bearer });
    assert.deepEqual(JSON.parse((await sync.response)!.body), { got: 30 * MB });
    const sync2 = upload(s.port, "/api/claude/sync", 30 * MB, { headers: { ...bearer, "content-length": String(30 * MB) } });
    assert.deepEqual(JSON.parse((await sync2.response)!.body), { got: 30 * MB });

    // Exactly the limit passes.
    const edge = upload(s.port, "/api/projects", policy.MAX_JSON_BODY, { headers: bearer });
    assert.deepEqual(JSON.parse((await edge.response)!.body), { got: policy.MAX_JSON_BODY });

    // Keep-alive: three requests, one connection, a streamed response among them.
    const sockets = new Set<unknown>();
    for (const step of ["post", "events", "post"]) {
      const u = step === "events"
        ? upload(s.port, "/api/events", 0, { method: "GET", headers: bearer, agent })
        : upload(s.port, "/api/projects", 100_000, { headers: bearer, agent });
      u.req.on("socket", (sock) => sockets.add(sock));
      const r = (await u.response)!;
      assert.equal(r.status, 200, step);
      if (step === "events") assert.equal(r.body, "data: 0\n\ndata: 1\n\ndata: 2\n\n");
      else assert.deepEqual(JSON.parse(r.body), { got: 100_000 });
    }
    assert.equal(sockets.size, 1, "keep-alive connections were closed between ordinary requests");
  } finally {
    agent.destroy();
    await s.close();
  }
});

test("guard: a refusal ends only its own request's body — a signed-in upload running beside it arrives whole", async () => {
  const s = await listen(http.createServer);
  try {
    const slow = upload(s.port, "/api/projects", 0, { headers: bearer, end: false });
    const part = Buffer.alloc(500_000, 0x20);
    const anonymous: ReturnType<typeof upload>[] = [];
    for (let i = 0; i < 6; i++) {
      slow.req.write(part);
      anonymous.push(upload(s.port, "/api/projects", 2 * MB, { end: false }));
      await sleep(20);
    }
    slow.req.end();
    for (const a of await Promise.all(anonymous.map((u) => u.response))) assert.equal(a!.status, 401);
    assert.deepEqual(JSON.parse((await slow.response)!.body), { got: 3_000_000 });
  } finally {
    await s.close();
  }
});

/* ── Dockerfile: the guard is what the image runs ── */

test("Dockerfile: the run stage copies server/ and starts Node with the guard loaded first", () => {
  const docker = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
  const run = docker.slice(docker.lastIndexOf("FROM "));
  assert.match(run, /COPY --from=build --chown=node:node \/app\/server \.\/server/);
  assert.match(run, /CMD \["node", "--require", "\.\/server\/bodyGuard\.cjs", "server\.js"\]/);
  const ignored = readFileSync(new URL("../.dockerignore", import.meta.url), "utf8").split("\n").map((l) => l.trim());
  assert.ok(!ignored.some((l) => l === "server" || l === "server/" || l.startsWith("server/") || l === "*.cjs"), ".dockerignore drops the guard");
});

/* ── next.config: no CSP under /api/ ── */

test("next.config: no Content-Security-Policy from the config reaches any API route, so a route's own CSP stands", async () => {
  const { buildCustomRoute } = await import("next/dist/lib/build-custom-route");
  const rules = (await nextConfig.headers!()).map((r) => ({ ...r, re: new RegExp(buildCustomRoute("header", r).regex) }));
  // Every route under src/app/api, with its [params] filled in, plus files below the byte routes.
  const paths: string[] = [];
  const walk = (dir: URL, at: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) { if (e.name === "route.ts") paths.push(at || "/api"); continue; }
      walk(new URL(`${e.name}/`, dir), `${at}/${e.name.replace(/^\[\.\.\.(.+)\]$/, "a/b").replace(/^\[(.+)\]$/, "x")}`);
    }
  };
  walk(new URL("../src/app/api/", import.meta.url), "/api");
  assert.ok(paths.length > 50, `found only ${paths.length} API routes`);
  paths.push("/api/uploads/x.svg", "/api/drive/d1/raw", "/api/icon-catalog/primitive/a1", "/api/projects/p1/assets/a1");
  for (const path of paths) {
    for (const r of rules) {
      if (!r.re.test(path)) continue;
      assert.ok(!r.headers.some((h) => h.key.toLowerCase() === "content-security-policy"), `${path} gets a CSP from next.config (${r.source})`);
    }
  }

  // Why it matters: Next adds a route's header only when the response does not carry it already.
  const { sendResponse } = await import("next/dist/server/send-response");
  const { NodeNextResponse } = await import("next/dist/server/base-http/node");
  const server = plainCreateServer(async (req, res) => {
    if (req.url === "/config-csp") res.setHeader("content-security-policy", "frame-ancestors 'none'");
    const route = new Response("<svg/>", { headers: { "content-security-policy": "default-src 'none'; sandbox" } });
    await sendResponse(req as never, new NodeNextResponse(res) as never, route);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const csp = (path: string) => new Promise<string | undefined>((r) => http.get({ host: "127.0.0.1", port, path }, (res) => { res.resume(); r(res.headers["content-security-policy"] as string | undefined); }));
  assert.equal(await csp("/route-only"), "default-src 'none'; sandbox");
  assert.equal(await csp("/config-csp"), "frame-ancestors 'none'", "a config CSP replaced the route's sandbox");
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
