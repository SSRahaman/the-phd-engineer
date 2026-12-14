"use strict";
/*
  The production server's request-body guard. It is loaded before Next's standalone server:

      node --require ./server/bodyGuard.cjs server.js          (the Dockerfile's CMD)

  >>> WHY it exists: for every request the proxy (src/proxy.ts) runs on, Next copies the body into a
  buffer it keeps for the route (next/dist/server/body-streams), up to `proxyClientMaxBodySize`
  (32 MiB, next.config.ts), as fast as the bytes arrive and BEFORE the proxy has decided anything.
  Next also holds back the proxy's answer (a 401, a 413) until the upload has ENDED. So a client
  that signs in as nobody, sends a large body and then stops sending kept up to 32 MiB in memory per
  connection until Node's 5-minute request timeout; about 30 such connections fill a 1 GiB instance.
  Nothing inside Next can reach that buffer or that wait. This file sits in front of Next, in the
  same process, and works on the raw Node request:

   1. A declared Content-Length over the path's limit gets a 413 at once (and no `100 Continue`).
      Next never sees the request.
   2. Body bytes are counted as Node's HTTP parser hands them over. Past the path's limit no more
      reach Next: the client gets a 413 and the connection is closed.
   3. When src/proxy.ts answers a request itself (401, 403, 413, a redirect), it calls `refused()`
      here. No route will read that body, so the guard ends it where Next sees it: Next stops waiting
      and sends the proxy's answer at once.
   4. When a response has gone out while the upload is still unfinished, the connection is closed
      shortly after. Everything Next held for that request is then let go.

  >>> RULE: the limits below must equal maxBodyFor() in src/lib/auth/policy.ts. This file is plain
  CommonJS loaded outside Next's bundle, so it cannot import that TypeScript. test/secLimits2.test.ts
  compares the two over a list of paths: change both together.
  >>> RESTRICTION: a body is ENDED early only on the proxy's word (`refused()`), never because of a
  count. A body cut short and then handed to a route would be saved truncated. An over-limit body is
  refused and its connection closed instead, and Next's copy of it never ends.
  >>> RESTRICTION: only servers created with their request listener passed to createServer() are
  guarded. That is how Next's start-server creates its server; a warning is logged otherwise.
*/

const http = require("node:http");
const https = require("node:https");
const { AsyncLocalStorage } = require("node:async_hooks");

const MAX_PUBLIC_BODY = 64_000;
const MAX_JSON_BODY = 8_000_000;
const MAX_UPLOAD_BODY = 32_000_000;
const UPLOAD_PATHS = [/^\/api\/uploads$/, /^\/api\/drive\/upload$/, /^\/api\/projects\/[^/]+\/assets$/, /^\/api\/claude\/sync$/];
// The public paths under /api/ (lib/auth/policy.ts isPublicPath). Every path outside /api/ gets the small limit anyway.
const PUBLIC_API_EXACT = new Set(["/api/health"]);
const PUBLIC_API_PREFIXES = ["/api/auth/", "/api/oauth/", "/api/cron/"];

function maxBodyFor(pathname) {
  if (UPLOAD_PATHS.some((re) => re.test(pathname))) return MAX_UPLOAD_BODY;
  if (!pathname.startsWith("/api/") || PUBLIC_API_EXACT.has(pathname) || PUBLIC_API_PREFIXES.some((p) => pathname.startsWith(p))) return MAX_PUBLIC_BODY;
  return MAX_JSON_BODY;
}

/**
 * The path Next will route, from the raw request target. Dot segments ("/a/../api/x", "%2e%2e") are
 * resolved the way Next resolves them, so a request cannot pick up a larger limit than the proxy gives it.
 * A target that does not parse gets the smallest limit.
 */
function pathOf(target) {
  try { return new URL(target || "/", "http://localhost").pathname; } catch { return "/"; }
}

/** How long a connection stays open after its answer went out mid-upload, so the client can read that answer before the close. */
const LINGER_MS = 1000;

function sizeLabel(bytes) {
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  const mb = bytes / 1_000_000;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

/** Answer 413 with the same words the proxy uses. Returns false when an answer has already started. */
function tooLarge(res, max, sent) {
  if (res.headersSent || res.writableEnded || res.destroyed) return false;
  const what = sent ? `${sizeLabel(sent)}, limit ${sizeLabel(max)}` : `limit ${sizeLabel(max)}`;
  const body = JSON.stringify({ error: `body too large — nothing was saved (${what})` });
  for (const name of res.getHeaderNames()) res.removeHeader(name);
  res.writeHead(413, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    connection: "close",
  });
  res.end(body);
  return true;
}

/** Close a connection whose answer is out, after giving the client a moment to read it. Further body bytes are thrown away meanwhile. */
function closeSoon(ctl) {
  ctl.closing = true;
  const { socket } = ctl;
  if (!socket || socket.destroyed) return;
  socket.end();
  const timer = setTimeout(() => socket.destroy(), LINGER_MS);
  timer.unref();
  socket.once("close", () => clearTimeout(timer));
}

/**
 * Count this request's body, and close the connection if its answer goes out before the body is in.
 *
 * >>> HOW the count works: Node's HTTP parser feeds a request body into its IncomingMessage with
 * `stream.push(chunk)`, looked up on the instance. Wrapping that one instance's `push` sees every
 * body byte before Next does, whatever the framing (Content-Length or chunked).
 */
function watch(req, res, max) {
  const push = req.push;
  const ctl = { req, socket: req.socket, push, seen: 0, over: false, ended: false, closing: false };
  req.push = function countedPush(chunk, encoding) {
    if (chunk === null) {
      // The parser's own end of the body. Not passed on for an over-limit body (see the RESTRICTION above).
      if (ctl.over || ctl.ended) return false;
      return push.call(this, chunk, encoding);
    }
    if (ctl.over || ctl.ended || ctl.closing) return true;
    ctl.seen += chunk.length;
    if (ctl.seen <= max) return push.call(this, chunk, encoding);
    ctl.over = true;
    // This one chunk still goes through, so the proxy, counting its copy, sees the body is over and
    // answers its own 413 (and calls refused(), which lets Next finish). Then nothing more.
    push.call(this, chunk, encoding);
    if (!tooLarge(res, max)) ctl.socket?.destroy();
    return true;
  };
  res.once("finish", () => { if (!req.complete) closeSoon(ctl); });
  return ctl;
}

/** The request each call into the app belongs to, so `refused()` from the proxy finds its own request. */
const current = new AsyncLocalStorage();

/** The proxy has answered this request itself: end the body where Next sees it, so Next sends that answer now. */
function release(ctl) {
  if (ctl.ended || ctl.req.complete || ctl.req.destroyed) return;
  ctl.ended = true;
  ctl.push.call(ctl.req, null);
}

function guard(listener) {
  return function guardedRequest(req, res) {
    const max = maxBodyFor(pathOf(req.url));
    const ctl = watch(req, res, max);
    const declared = Number(req.headers["content-length"]) || 0;
    if (declared > max) {
      // Next never sees this request: whatever body arrives before the close is thrown away.
      ctl.closing = true;
      tooLarge(res, max, declared);
      return;
    }
    return current.run(ctl, () => listener.call(this, req, res));
  };
}

/** `Expect: 100-continue`: refuse a declared oversize BEFORE the client is told to send its body. */
function checkContinue(req, res) {
  const max = maxBodyFor(pathOf(req.url));
  const declared = Number(req.headers["content-length"]) || 0;
  if (declared > max) {
    watch(req, res, max).closing = true;
    tooLarge(res, max, declared);
    return;
  }
  res.writeContinue();
  this.emit("request", req, res);
}

for (const mod of [http, https]) {
  const create = mod.createServer;
  mod.createServer = function createGuardedServer(...args) {
    const at = args.findIndex((a) => typeof a === "function");
    if (at === -1) {
      console.warn("bodyGuard: a server was created without a request listener — its request bodies are not guarded");
    } else {
      args[at] = guard(args[at]);
    }
    const server = create.apply(this, args);
    if (at !== -1) server.on("checkContinue", checkContinue);
    return server;
  };
}

/*
  What src/proxy.ts calls. A symbol on globalThis, because the proxy is bundled by Next and cannot
  import this file. It acts only on the request whose call into the app is running (AsyncLocalStorage),
  so no request can end another one's body.
*/
Object.defineProperty(globalThis, Symbol.for("phd.bodyGuard"), {
  value: Object.freeze({ refused() { const ctl = current.getStore(); if (ctl) release(ctl); } }),
});

module.exports = { maxBodyFor, pathOf, MAX_PUBLIC_BODY, MAX_JSON_BODY, MAX_UPLOAD_BODY, LINGER_MS };
