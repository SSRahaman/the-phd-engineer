# HTTP servers & clients, TLS, crypto

## Hardening a native `node:http` server

A Node server exposed without limits is a DoS target. Configure explicitly:

```js
const server = http.createServer(app);
server.headersTimeout = 60_000;      // slow-header (Slowloris) defense
server.requestTimeout = 300_000;     // whole-request deadline
server.keepAliveTimeout = 5_000;     // idle keep-alive reap (< LB idle timeout!)
server.maxRequestsPerSocket = 1000;  // recycle sockets
server.on("clientError", (err, socket) =>
  socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"));
```

- Attach `'error'`/`'clientError'` handlers — unhandled socket errors crash
  the process.
- `keepAliveTimeout` must be **longer** than any upstream load balancer's idle
  timeout? No — the classic 502 bug is Node reaping the socket *before* the LB
  does; set Node's keepAliveTimeout slightly **above** the LB's idle timeout
  (e.g. ALB 60s → Node 65s), and `headersTimeout > keepAliveTimeout`.
- Body size: enforce a max (framework option or manual byte counting) before
  buffering.
- **Topology:** Node doesn't face the internet directly. Put Nginx/Caddy/a
  cloud LB in front for TLS termination, static files, normalization, IP
  rules; bind Node to localhost/private network. This also blunts request
  smuggling — and keep the proxy and Node agreeing on hop-by-hop headers.

## Outbound: Agents, fetch, Undici

- `http.Agent`/`https.Agent` pool sockets. Tune `keepAlive: true`,
  `maxSockets` (per origin), `maxTotalSockets`, `maxFreeSockets` — unbounded
  agents can exhaust file descriptors during traffic spikes; too-small pools
  serialize requests.
- **Global `fetch()` is Undici** (Node 26 ships Undici 8) — spec-compliant,
  keep-alive by default, `AbortSignal.timeout(ms)` for deadlines:
  `await fetch(url, { signal: AbortSignal.timeout(5000) })`. For advanced
  pooling/interception use `undici`'s `Agent`/`setGlobalDispatcher`.
- Always set explicit timeouts on outbound calls; Node's defaults are
  effectively "wait forever".

## TLS (`node:tls`)

- **OpenSSL security level is 2 since Node 24.5** (OpenSSL 3.2+): RSA/DH keys
  < 2048 bits and legacy ciphers now fail with errors like
  `ERR_SSL_EE_KEY_TOO_SMALL`. Fix = reissue proper certs, not lowering
  `--openssl-legacy-provider`/security level.
- **SNI** (`SNICallback`) lets one listener serve many hostnames with distinct
  certs — multi-tenant TLS. **ALPN** negotiates http/1.1 vs h2.
- Renegotiation DoS: clients can force expensive handshakes;
  `tls.CLIENT_RENEG_LIMIT` (default 3) + `CLIENT_RENEG_WINDOW` bound it —
  don't raise them.
- Verify peer certs (`rejectUnauthorized: true` is the default — never ship
  `false`; for private CAs use the `ca` option). `checkServerIdentity` for
  custom pinning.
- `--use-system-ca` / `NODE_EXTRA_CA_CERTS` for corporate roots — do not
  disable verification instead.

## Crypto (`node:crypto`)

- **Secret comparison:** `crypto.timingSafeEqual(a, b)` (equal-length Buffers)
  for webhook signatures, tokens, password hashes. `===`/`==` leaks timing.
- **Passwords:** `crypto.scrypt` (or argon2 via a vetted package) with unique
  salts; pbkdf2 acceptable with high iterations. Run in the async form (uses
  the threadpool) — the `*Sync` variants block the loop.
- **Random:** `crypto.randomBytes`/`randomUUID`/`randomInt` — never
  `Math.random()` for anything security-relevant.
- AEAD encryption: `aes-256-gcm` with a fresh 12-byte IV per message and
  authTag checked on decrypt. WebCrypto (`globalThis.crypto.subtle`) is also
  available and portable.
- Hashing streams: `createHash("sha256")` is fine; MD5/SHA-1 only for
  non-security checksums.

## Official docs
- HTTP: https://nodejs.org/api/http.html
- HTTPS: https://nodejs.org/api/https.html
- TLS: https://nodejs.org/api/tls.html
- Crypto: https://nodejs.org/api/crypto.html
- Net: https://nodejs.org/api/net.html
- Undici/fetch: https://nodejs.org/api/globals.html#fetch · https://undici.nodejs.org
