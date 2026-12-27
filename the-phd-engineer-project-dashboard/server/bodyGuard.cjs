"use strict";
/*
  The production server's request-body guard. It is loaded before Next's standalone server:

      node --require ./server/bodyGuard.cjs server.js          (the Dockerfile's CMD)

  >>> WHY it exists: for every request the proxy (src/proxy.ts) runs on, Next copies the body into a
  buffer it keeps for the route (next/dist/server/body-streams), up to `proxyClientMaxBodySize`
  (32 MiB, next.config.ts), as fast as the bytes arrive and BEFORE the proxy has decided anything.
  Next also holds back the proxy's answer (a 401, a 413) until the upload has ENDED. So an anonymous
  client that sent a large body and then stopped sending kept up to 32 MiB in memory per connection
  until Node's 5-minute request timeout; about 30 such connections fill a 1 GiB instance.
  Nothing inside Next can reach that buffer or that wait. This file sits in front of Next, in the
  same process, and works on the raw Node request:

   1. A declared Content-Length over the path's limit gets a 413 at once (and no `100 Continue`).
      Next never sees the request.
   2. Body bytes are counted as Node's HTTP parser hands them over. Past the path's limit no more
      reach Next: the client gets a 413 and the connection is closed.
      So every 413 the server sends comes from 1 or 2 and says `Connection: close`, even for a body
      that was sent whole: the guard counts before the proxy, with the same limits.
   3. When src/proxy.ts answers a request itself (401, 403, a redirect), it calls `refused()`
      here. No route will read that body. If the body is already in, nothing more is done and the
      connection stays open for the client's next request. If it is not, the guard ends it where
      Next sees it: Next stops waiting and sends the proxy's answer at once.
   4. A response that goes out while its upload is still unfinished says `Connection: close`, even
      if its route set `Connection: keep-alive` itself (/api/live does). The guard then ends its
      side of the connection at once and drops it LINGER_MS later. Everything Next held for that
      request is let go at the drop.

  >>> RULE: the guard never closes a connection after an answer that told the client to keep it
  open. A client (or Cloud Run's front end) that reuses it would see its next request fail.
  >>> RULE: the limits below must equal maxBodyFor() in src/lib/auth/policy.ts. This file is plain
  CommonJS loaded outside Next's bundle, so it cannot import that TypeScript. test/secLimits2.test.ts
  compares the two, rule by rule (policy.ts exports its lists for that): change both together.
  >>> RESTRICTION: a body is ENDED early only on the proxy's word (`refused()`), never because of a
  count. A body cut short and then handed to a route would be saved truncated. An over-limit body is
  refused and its connection closed instead; the count itself never ends it.
  >>> RESTRICTION: only servers created with their request listener passed to createServer() are
  guarded. That is how Next's start-server creates its server (`node server.js` and `next start`);
  a warning is logged otherwise. Next's opt-in Switchyard server (`next start
  --experimental-new-server`, __NEXT_EXPERIMENTAL_SWITCHYARD=1) is not covered.
*/

// This file is CommonJS on purpose: `node --require` loads it before Next, outside any bundler.
/* eslint-disable @typescript-eslint/no-require-imports */
const http = require("node:http");
const https = require("node:https");
const { AsyncLocalStorage } = require("node:async_hooks");

const MAX_PUBLIC_BODY = 64_000;
const MAX_JSON_BODY = 8_000_000;
const MAX_UPLOAD_BODY = 32_000_000;
const UPLOAD_PATHS = [
  /^\/api\/uploads$/, /^\/api\/drive\/upload$/, /^\/api\/projects\/[^/]+\/assets$/, /^\/api\/claude\/sync$/,
  // The skills library: a .zip in one request, and one part of a file in an upload session.
  /^\/api\/skills\/import$/, /^\/api\/skills\/uploads\/[^/]+\/blobs\/[^/]+$/,
];
// The public paths under /api/ (lib/auth/policy.ts isPublicPath). Every path outside /api/ gets the small limit anyway.
const PUBLIC_API_EXACT = new Set(["/api/health", "/api/shared"]);
const PUBLIC_API_PREFIXES = ["/api/auth/", "/api/oauth/", "/api/cron/"];

function maxBodyFor(pathname, method) {
  // A preflight carries no data, and the MCP endpoint's is let in without a credential (policy.ts).
  if (String(method || "").toUpperCase() === "OPTIONS") return MAX_PUBLIC_BODY;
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

/**
 * How long a connection stays open after its answer went out mid-upload. The guard ends its side
 * (FIN) at once, so the client reads the answer and stops sending; the socket is destroyed
 * LINGER_MS later, and what Next held for the request is let go then.
 */
const LINGER_MS = 500;

function sizeLabel(bytes) {
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  const mb = bytes / 1_000_000;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

/**
 * Answer 413 with the same words the proxy uses, and close the connection after it. Returns false
 * when an answer has already started.
 * >>> Node closes a `Connection: close` response's socket the moment the answer is flushed
 * (socket.destroySoon). A client still uploading then gets a reset instead of the 413 — its unread
 * bytes make the kernel send RST, and the client may drop the answer it had not read yet. So this
 * socket's destroySoon is the guard's lingering close instead.
 */
function tooLarge(ctl, res, max, sent) {
  if (res.headersSent || res.writableEnded || res.destroyed) return false;
  ctl.closing = true;
  if (ctl.socket) ctl.socket.destroySoon = () => closeSoon(ctl);
  // The words of src/proxy.ts: a person reads them below the name of a file that was not uploaded.
  const body = JSON.stringify({ error: `This is too large${sent ? ` (${sizeLabel(sent)})` : ""}. At most ${sizeLabel(max)} can be sent at once. Nothing was saved.` });
  for (const name of res.getHeaderNames()) res.removeHeader(name);
  res.writeHead(413, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    // The headers next.config.ts puts on every response; this answer never passes through Next.
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
    connection: "close",
  });
  res.end(body);
  return true;
}

/**
 * Close a connection whose answer is out: end our side now, and drop the connection LINGER_MS later.
 * Further body bytes are thrown away meanwhile.
 */
function closeSoon(ctl) {
  ctl.closing = true;
  const { socket } = ctl;
  if (ctl.closeTimer || !socket || socket.destroyed) return;
  socket.end();
  ctl.closeTimer = setTimeout(() => socket.destroy(), LINGER_MS);
  ctl.closeTimer.unref();
  socket.once("close", () => clearTimeout(ctl.closeTimer));
}

/**
 * The answer is going out while the upload is unfinished: say `Connection: close`, so no client
 * reuses a connection the guard is about to close. Node then calls socket.destroySoon() once the
 * answer is flushed; that is the guard's lingering close here, for the reason given at tooLarge().
 */
function closeAfterAnswer(ctl) {
  if (ctl.res.headersSent) return;
  ctl.res.shouldKeepAlive = false;
  if (ctl.socket) ctl.socket.destroySoon = () => closeSoon(ctl);
}

/**
 * `headers` (writeHead's object, flat [name, value, ...] list, or list of pairs) with every
 * Connection value set to "close". The same object back when it has none.
 * >>> WHY replaced and not removed: a Connection header the app set itself (/api/live says
 * keep-alive) wins over shouldKeepAlive in Node, so it must go. But Node sends NO Connection header
 * at all once one was removed (res.removeHeader sets _removedConnection), and an HTTP/1.1 client
 * reads no header as keep-alive. "close" both says it and makes Node close after the answer.
 */
function withConnectionClose(headers) {
  const isConnection = (name) => typeof name === "string" && name.toLowerCase() === "connection";
  if (!headers || typeof headers !== "object") return headers;
  if (Array.isArray(headers)) {
    if (Array.isArray(headers[0])) return headers.some(([k]) => isConnection(k)) ? headers.map(([k, v]) => [k, isConnection(k) ? "close" : v]) : headers;
    return headers.some((v, i) => i % 2 === 0 && isConnection(v)) ? headers.map((v, i) => (i % 2 === 1 && isConnection(headers[i - 1]) ? "close" : v)) : headers;
  }
  if (!Object.keys(headers).some(isConnection)) return headers;
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, isConnection(k) ? "close" : v]));
}

/**
 * Count this request's body, and close the connection if its answer goes out before the body is in.
 *
 * >>> HOW the count works: Node's HTTP parser feeds a request body into its IncomingMessage with
 * `stream.push(chunk)`, looked up on the instance. Wrapping that one instance's `push` sees every
 * body byte before Next does, whatever the framing (Content-Length or chunked).
 * >>> WHY an accessor and not a plain property: Next's finalize() copies its own stream's methods
 * onto the request (replaceRequestBody in next/dist/server/body-streams), `push` included. A plain
 * wrapper would be overwritten there: the count would stop, and the parser's next chunk would hit
 * an ended stream and tear the connection down before Next's answer went out. So an assignment only
 * changes what the count forwards to.
 */
function watch(req, res, max) {
  const ctl = { req, res, socket: req.socket, forward: req.push, seen: 0, over: false, ended: false, closing: false, closeTimer: null, releasing: false };
  // An HTTP/1.1 request without Content-Length or Transfer-Encoding has no body at all.
  const hasBody = req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"]) > 0;
  // >>> A Content-Length body whose last byte has been counted is in, even before the parser sets
  // req.complete: an answer can go out in between (promises and 'data' listeners run after the
  // parser's body callback, before its message-complete one). A chunked body has no such count.
  const lengthIn = () => req.headers["transfer-encoding"] === undefined && ctl.seen >= Number(req.headers["content-length"]);
  const unfinished = () => ctl.ended || (hasBody && !req.complete && !lengthIn());
  function countedPush(chunk, encoding) {
    if (chunk === null) {
      // The parser's own end of the body. Not passed on for an over-limit body (see the RESTRICTION above).
      if (ctl.over || ctl.ended) return false;
      return ctl.forward.call(this, chunk, encoding);
    }
    if (ctl.over || ctl.ended || ctl.closing) return true;
    ctl.seen += chunk.length;
    if (ctl.seen <= max) return ctl.forward.call(this, chunk, encoding);
    ctl.over = true;
    // This one chunk still goes through, so the proxy, counting its copy, sees the body is over and
    // answers its own 413 (and calls refused(), which lets Next finish). Then nothing more.
    ctl.forward.call(this, chunk, encoding);
    if (!tooLarge(ctl, res, max)) ctl.socket?.destroy();
    return true;
  }
  Object.defineProperty(req, "push", {
    configurable: true,
    get: () => countedPush,
    set: (fn) => { ctl.forward = fn; },
  });
  // >>> Every response's headers pass through writeHead (Node's _implicitHeader calls it too), so
  // this is the last moment to say `Connection: close` for a connection that will be closed.
  // A Connection header the app set (with setHeader, or in writeHead's own headers) becomes "close" too.
  const writeHead = res.writeHead;
  res.writeHead = function guardedWriteHead(...args) {
    if (unfinished() && !res.headersSent) {
      closeAfterAnswer(ctl);
      if (res.hasHeader("connection")) res.setHeader("connection", "close");
      const at = args.findIndex((a) => a !== null && typeof a === "object");
      if (at !== -1) args[at] = withConnectionClose(args[at]);
    }
    return writeHead.apply(this, args);
  };
  res.once("finish", () => { if (unfinished()) closeSoon(ctl); });
  return ctl;
}

/** The request each call into the app belongs to, so `refused()` from the proxy finds its own request. */
const current = new AsyncLocalStorage();

/**
 * The proxy has answered this request itself: end the body where Next sees it, so Next sends that answer now.
 * >>> WHY one turn of the event loop first: the proxy's refusal often runs while Node's parser is
 * still inside the packet that carried the whole body, between its "body" and "message complete"
 * callbacks (promises run in between). Ended right then, a small body that had fully arrived would
 * count as unfinished, and its keep-alive connection would be closed for nothing. setImmediate runs
 * after the parser has handled every byte that has arrived; a body that is in by then ends by itself.
 * >>> `complete` is set first because Node destroys a request that ends before its parser says the
 * message is complete, and takes the connection down with it (IncomingMessage._destroy) — the
 * answer would never go out. From here on no more of this body is delivered, so it is complete for
 * everyone reading it; `ctl.ended` remembers the upload itself is not, so the answer says
 * `Connection: close` and the connection is closed once the answer is out.
 */
function release(ctl) {
  if (ctl.releasing) return;
  ctl.releasing = true;
  setImmediate(() => {
    const { req } = ctl;
    if (ctl.ended || req.complete || req.destroyed) return;
    ctl.ended = true;
    req.complete = true;
    ctl.forward.call(req, null);
  });
}

function guard(listener) {
  return function guardedRequest(req, res) {
    const max = maxBodyFor(pathOf(req.url), req.method);
    const ctl = watch(req, res, max);
    const declared = Number(req.headers["content-length"]) || 0;
    if (declared > max) {
      // Next never sees this request: whatever body arrives before the close is thrown away.
      tooLarge(ctl, res, max, declared);
      return;
    }
    return current.run(ctl, () => listener.call(this, req, res));
  };
}

/** `Expect: 100-continue`: refuse a declared oversize BEFORE the client is told to send its body. */
function checkContinue(req, res) {
  const max = maxBodyFor(pathOf(req.url), req.method);
  const declared = Number(req.headers["content-length"]) || 0;
  if (declared > max) {
    tooLarge(watch(req, res, max), res, max, declared);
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
  What src/proxy.ts and src/lib/auth/clientAddress.ts call. A symbol on globalThis, because the proxy is bundled by Next and cannot
  import this file. It acts only on the request whose call into the app is running (AsyncLocalStorage),
  so no request can end another one's body.
*/
Object.defineProperty(globalThis, Symbol.for("phd.bodyGuard"), {
  value: Object.freeze({
    refused() { const ctl = current.getStore(); if (ctl) release(ctl); },
    // >>> WHY: only the server sees a request's TCP peer. src/lib/auth/clientAddress.ts believes a
    // proxy's address header (PHD_CLIENT_IP_HEADER) only when that peer is this machine. Read-only,
    // and per request: it answers for the request whose call into the app is running.
    peer() { const ctl = current.getStore(); return (ctl && ctl.socket && ctl.socket.remoteAddress) || null; },
  }),
});

module.exports = { maxBodyFor, pathOf, MAX_PUBLIC_BODY, MAX_JSON_BODY, MAX_UPLOAD_BODY, LINGER_MS, UPLOAD_PATHS, PUBLIC_API_EXACT, PUBLIC_API_PREFIXES };
