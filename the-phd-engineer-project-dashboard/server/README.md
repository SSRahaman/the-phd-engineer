# server/

Code that runs in the production server process **outside** Next's bundle. The image starts Node with it loaded first:

```
node --require ./server/bodyGuard.cjs server.js        (Dockerfile CMD)
```

The Dockerfile copies this folder into the run stage. `next dev` and the tests do not load it. In those, `src/proxy.ts` still checks and counts every body; only the memory protection below is missing.

## bodyGuard.cjs — request bodies, before Next sees them

**Why it exists.** For every request the proxy runs on, Next copies the request body into a buffer it keeps for the route (`next/dist/server/body-streams`). It fills that buffer as the bytes arrive, before the proxy has decided anything, up to `proxyClientMaxBodySize` (32 MiB). It also holds the proxy's answer back until the upload has **ended**. So an anonymous client could send a large body, stop sending, and never get its 401. Next then held up to 32 MiB for that connection until Node's 5-minute request timeout. About 30 such connections fill a 1 GiB Cloud Run instance. Nothing inside Next can reach that buffer, so the guard works on the raw Node request instead:

| Situation | What the guard does |
|---|---|
| Declared `Content-Length` over the path's limit | Answers 413 with `Connection: close` at once. Next never sees the request. With `Expect: 100-continue`, the client is never told to send. |
| Counted body bytes pass the path's limit (chunked or not) | No more bytes reach Next. Answers 413 with `Connection: close` if no answer has started, otherwise drops the connection. |
| `src/proxy.ts` refuses a request whose body has fully arrived (401, 403, a redirect) | Nothing more. The answer goes out as usual and the connection stays open for the client's next request. |
| `src/proxy.ts` refuses a request whose upload is unfinished | The proxy calls `refused()`. The guard ends the body where Next sees it, so Next sends the proxy's answer at once, with `Connection: close`. |
| Any answer that goes out while its upload is unfinished | The answer says `Connection: close`, even when the route set its own `Connection: keep-alive` (as `/api/live` does). The guard ends its side of the connection at once (the client reads the answer and stops sending), and destroys the socket 500 ms later (`LINGER_MS`). Whatever Next held for the request is let go at that point. |

Every 413 a client gets from the production server comes from the guard (the first two rows) and says `Connection: close`, even when the whole body was sent. The guard counts the bytes before the proxy does, with the same limits, so its 413 always goes out first; the proxy's own 413 is seen only where the guard is not loaded (`next dev`, the tests).

The limits are those of `maxBodyFor()` in `src/lib/auth/policy.ts`: 64 KB for public paths and pages, 8 MB for signed-in JSON routes, 32 MB for the four upload paths. An `OPTIONS` request gets 64 KB on every path: a CORS preflight carries no data, and the MCP endpoint's preflight is let in without a credential.

Measured on a real `next build` standalone server: 10 anonymous 8 MB uploads that stopped sending held 80 MB, and none was answered. With the guard, all 10 got their 401, and the memory was back to the baseline a second later. The same held for 30 anonymous 30 MB uploads to `/api/claude/sync`, and for 10 anonymous `OPTIONS /api/mcp` requests pausing at 8 MB (413 at 64 KB).

**Rules**

- The guard never closes a connection after an answer that told the client to keep it open. A client, or Cloud Run's front end, that reused it would see its next request fail. So an answer that goes out before its upload is in always says `Connection: close`.
- The limits table must equal `maxBodyFor()` in `src/lib/auth/policy.ts`. Change both together. `test/secLimits2.test.ts` compares them rule by rule, for every HTTP method Node accepts: `policy.ts` exports its public paths and upload paths, and a rule added on one side only fails the test.
- A body is ended early only when the proxy says so (`refused()`), never because of a count. A body cut short and then handed to a route would be saved truncated. An over-limit body gets a 413 and its connection is closed; the count itself never ends it.
- `refused()` acts only on the request whose call into the app is running (AsyncLocalStorage). No request can end another request's body.
- `peer()` returns the TCP address the running request's connection came from, or null outside a request. It only reads. `src/lib/auth/clientAddress.ts` uses it to believe a proxy's address header (`PHD_CLIENT_IP_HEADER`) only from this machine; without the guard that header is ignored. Tested in `test/clientIp.test.ts` against a real `http.Server`.
- Only servers created with their request listener passed to `createServer()` are guarded, which is how Next's start-server creates its server (both `node server.js` and `next start`). A warning is logged otherwise. Check this when upgrading Next. Next's opt-in Switchyard server (`next start --experimental-new-server`, `__NEXT_EXPERIMENTAL_SWITCHYARD=1`) is not covered; do not turn it on in production.

**Tests**: `test/secLimits2.test.ts` drives a real `http.Server` whose listener handles a body exactly as Next's server does: Next's own tee, the real proxy through Next's adapter, and `finalize()` before the answer. Besides the attacks above, it checks that a refused request whose body has arrived keeps its keep-alive connection (100 requests through Node's keep-alive agent, and raw pipelined requests), and that every answer the guard closes after says `Connection: close`, including one whose route set its own `Connection: keep-alive`. It also checks that the Dockerfile and `npm start` both load the guard.

## Running it without Docker

Any public server must load the guard; without it, signed-out clients can make the server hold up to 32 MiB per connection. `src/proxy.ts` still refuses them, but cannot free that memory.

- Standalone build (what the image runs). Lay it out as the Dockerfile does, with this folder next to `server.js`, then start Node with it:

  ```
  cp -r .next/static .next/standalone/.next/static
  cp -r server .next/standalone/server
  cd .next/standalone && node --require ./server/bodyGuard.cjs server.js
  ```

- `next start`, from the dashboard folder. `npm start` runs exactly this (the `start` script in `package.json`), with the port from `PORT` (4319 if unset):

  ```
  node --require ./server/bodyGuard.cjs node_modules/next/dist/bin/next start -H 0.0.0.0 -p 4319
  ```

  Plain `next start` (or `npx next start`) does not load the guard. Next prints a warning that `next start` does not suit an `output: "standalone"` build; it still serves the app, guarded.

To check that a running server has the guard, send a request that declares a large body and sends none. With the guard it gets a 413 at once; without it, it waits:

```
curl -sS -m 5 -X POST -H 'Content-Length: 100000000' http://127.0.0.1:4319/api/health
```

The answer is `{"error":"This is too large (100 MB). At most 64 KB can be sent at once. Nothing was saved."}`.

## Known limits

- An upload that pauses below its path's limit is held until Node's request timeout (5 minutes). On public paths and pages that is at most 64 KB per connection. Signed-in uploads to the upload paths can hold up to 32 MB each while in flight; that is legitimate use, and only for signed-in callers.
- After a refusal, the guard waits one turn of the event loop before ending the body, so a body that arrived whole is not mistaken for an unfinished one. A body that arrives a moment later than that is treated as unfinished: the answer says `Connection: close`, and the client opens a new connection for its next request.
- A route can answer before Node has read the end of a chunked body (the final `0` chunk), even when that end is already on its way. The guard cannot tell this apart from an unfinished upload, so the answer says `Connection: close` and the client opens a new connection. A `Content-Length` body is counted to its declared length, so that case keeps its connection.

