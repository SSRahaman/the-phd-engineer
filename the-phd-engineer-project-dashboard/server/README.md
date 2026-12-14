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
| Counted body bytes pass the path's limit (chunked or not) | No more bytes reach Next. Answers 413 if no answer has started, otherwise drops the connection. |
| `src/proxy.ts` refuses the request (401, 403, 413, a redirect) | The proxy calls `refused()`. The guard ends the body where Next sees it, so Next sends the proxy's answer at once. |
| An answer goes out while the upload is still unfinished | Closes the connection 500 ms later (`LINGER_MS`), so the client can read the answer first. Whatever Next held for the request is let go. |

Measured on a real `next build` standalone server: 10 anonymous 8 MB uploads that stopped sending held 80 MB, and none was answered. With the guard, all 10 got their 401, and the memory was back to the baseline a second later. The same held for 30 anonymous 30 MB uploads to `/api/claude/sync`.

**Rules**

- The limits table must equal `maxBodyFor()` in `src/lib/auth/policy.ts`. Change both together; `test/secLimits2.test.ts` compares them over a list of paths.
- A body is ended early only when the proxy says so (`refused()`), never because of a count. A body cut short and then handed to a route would be saved truncated. An over-limit body gets a 413 and its connection is closed; Next's copy of it never ends.
- `refused()` acts only on the request whose call into the app is running (AsyncLocalStorage). No request can end another request's body.
- Only servers created with their request listener passed to `createServer()` are guarded, which is how Next's start-server creates its server. A warning is logged otherwise. Check this when upgrading Next.

**Tests**: `test/secLimits2.test.ts` drives a real `http.Server` whose listener handles a body exactly as Next's server does: Next's own tee, the real proxy through Next's adapter, and `finalize()` before the answer.
