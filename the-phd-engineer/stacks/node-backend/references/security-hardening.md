# Security hardening — limits, headers, origins, proxies, logs and shutdown

This page lists the settings a Node.js HTTP service needs before it faces the internet, with where each one lives in Express 5, Fastify 5, NestJS 12 and Hono 5, and which official page each rule comes from.

## 1. Limit what a request may cost

| Limit | Express 5 | Fastify 5 | Hono 5 |
|---|---|---|---|
| Body size | `express.json({ limit: '100kb' })` per parser | `bodyLimit` server option, default 1 MiB | `bodyLimit({ maxSize })` from `hono/body-limit` |
| Too large answers | 413 from the parser | `FST_ERR_CTP_BODY_TOO_LARGE` | whatever `onError` returns; set 413 yourself |

- **Set the limit per endpoint, not once.** The OWASP cheat sheet's rule: a JSON API route
  and an upload route do not share one number. Put a second, larger limit at the proxy.
- **Refuse content types the route does not expect** (415) instead of letting a parser guess.
- **Hono's body limit** checks `Content-Length` first and otherwise counts the stream. Its
  page does not describe the Node adapter, so test the limit against the real server.
- **Time is a limit too.** Fastify's `connectionTimeout` and `requestTimeout` default to 0
  (none); its Server page says to set `requestTimeout` when no reverse proxy stands in
  front. `maxParamLength` defaults to 100 characters.
- **Regular expressions on user input can stall the process.** The Express security page
  names `recheck` and `eslint-plugin-redos` for finding them; Fastify refuses unsafe route
  regexes unless `allowUnsafeRegex` is set. Leave it off.
- **Query strings are not flat.** Express parses `?a[b]=c` and repeated keys into objects and
  arrays. Validate the type, not only the presence. The OWASP sheet names `hpp` for repeated
  parameters.
- **Shed load when the event loop is behind.** The OWASP sheet's example is `toobusy-js`
  answering 503. Whatever the tool, answer early instead of queueing without bound.

## 2. Rate limits

Limit the routes that are expensive or guessable first: sign-in, password reset, account
recovery, verification codes. Then a general limit for the API.

```js
// Express 5 with express-rate-limit, as its registry page shows it
import { rateLimit } from 'express-rate-limit';

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});
app.use(limiter);
```

- The default key is the caller's address. Behind a proxy that address is the proxy's unless
  proxy trust is set correctly (section 5). A wrong setting either puts every caller in one
  bucket or lets a caller choose their own.
- The default store is the process's memory. With more than one instance, each instance
  counts alone; the package's page says to use a custom store to share counts across nodes.
- The answer is 429 by default. Send it in the project's error shape.
- Fastify's equivalent is `@fastify/rate-limit`; NestJS has its own throttler package. Their
  option pages were not read for this skill, so read them before writing the configuration.
- A limit at the proxy or the gateway is cheaper than one in the process. Use both where the
  platform offers it.

## 3. Response headers

`helmet` sets, by default: `Content-Security-Policy`, `Cross-Origin-Opener-Policy`,
`Cross-Origin-Resource-Policy`, `Origin-Agent-Cluster`, `Referrer-Policy`,
`Strict-Transport-Security`, `X-Content-Type-Options`, `X-DNS-Prefetch-Control`,
`X-Download-Options`, `X-Frame-Options` and `X-Permitted-Cross-Domain-Policies`. It removes
`X-Powered-By` and sets `X-XSS-Protection: 0`. (The list is the one on the Express security
page; helmet's own documentation was not read.)

- Express: `app.use(helmet())`, early. Without helmet, at least `app.disable('x-powered-by')`.
- Fastify: `@fastify/helmet`. NestJS: helmet on the Express adapter, `@fastify/helmet` on the
  Fastify adapter.
- Hono ships a secure-headers middleware; its page was not read for this skill.
- **`Strict-Transport-Security` with `includeSubDomains`** only once every subdomain really
  serves HTTPS. Browsers remember it.
- **`Cache-Control: no-store`** is not in helmet's defaults. Set it yourself on responses that
  carry personal or session data.
- A JSON API still benefits from `X-Content-Type-Options` and a strict
  `Content-Security-Policy`: error pages and uploaded files are served from the same origin.

## 4. CORS and CSRF

**CORS decides which other origins may read your responses from a browser. It is not
authentication,** and it does nothing for callers that are not browsers.

- Name the allowed origins. Hono's `cors()` defaults to `origin: '*'`; pass the list.
- Never combine a reflected or wildcard origin with credentials.
- Register CORS before the routes so preflight requests are answered.
- When an origin is matched with a pattern, anchor the end of it. Hono's CSRF page gives the
  same warning: a forward match lets `allowed.example.attacker.test` through.

**CSRF matters when the browser attaches the credential by itself,** which means cookies. A
bearer token the client adds to a header is not sent by a foreign page.

| Framework | What the official pages point to |
|---|---|
| Hono 5 | `csrf()` from `hono/csrf`: checks `Origin` and `Sec-Fetch-Site` on unsafe methods with form content types |
| NestJS 12 on Express | `csrf-csrf` (`doubleCsrf`), after a session or cookie parser; `getSecret` and `getSessionIdentifier` are required |
| NestJS 12 on Fastify, and Fastify 5 | `@fastify/csrf-protection`, registered after a storage plugin such as `@fastify/cookie` |
| Express 5 | a maintained package such as `csrf-csrf`; not the archived `csurf` |

- `SameSite` cookies help and are not the whole defence (OWASP).
- Hono's header check has stated limits: browsers too old to send `Origin`, and proxies that
  strip the headers. Use a token method there.
- State-changing work never hangs off a `GET`.

## 5. Behind a proxy

Both Express and Fastify recommend a reverse proxy in front; Fastify's recommendations page
calls exposing Node directly an anti-pattern.

- **Tell the framework exactly which proxies to believe.** Express:
  `app.set('trust proxy', 1)` for one hop, or the proxy addresses. Fastify: `trustProxy` with
  an address, a range or a list. **Never `true`:** it believes any `X-Forwarded-For` a caller
  sends, and the client address feeds rate limits, logs and `secure` cookies.
- TLS ends at the proxy or the platform. The Express security page suggests ending it at
  Nginx.
- Compress at the proxy for a busy service; the `compression` middleware is the in-process
  option.
- **Containers:** Fastify listens on `localhost` by default, so a readiness probe on the pod
  address fails. Listen on `0.0.0.0` there, and know that it then accepts traffic on every
  interface.

## 6. Redirects and outbound calls

- **Open redirect.** Before `res.redirect(target)` with a target from the request, parse it
  and compare the host to an allow-list:

  ```js
  const target = new URL(req.query.next, 'https://app.example');
  if (target.host !== 'app.example') return res.status(400).json({ error: 'Invalid redirect' });
  res.redirect(target.pathname + target.search);
  ```

- **Outbound requests built from user input** (webhooks, URL previews, imports) need the same
  care in the other direction: an allow-list of hosts or a block on private address ranges
  after DNS resolution. The official pages read for this skill do not cover it; treat it as a
  design review item.
- **Never `eval`, never `child_process.exec` with request data,** and `node:vm` is not a
  sandbox (OWASP).

## 7. Logs

- Use a structured logger (Pino is Fastify's and the one the Express performance page names
  for application logs). `console.log` can be synchronous.
- **Never log passwords, tokens, API keys or the `authorization` header.** Fastify:
  `redact: ['req.headers.authorization']` in the logger options. Add the cookie header and any
  body fields that carry secrets.
- **Strip line breaks and control characters from untrusted values** before logging them, or
  log them as structured fields, so a caller cannot forge log lines.
- **A request id from a header is caller-controlled.** Fastify's `requestIdHeader` performs no
  validation. Generate your own id, and record the incoming one as a separate field.
- Fastify cannot log the body in the request serializer; that needs a hook. Think twice
  before logging bodies at all.
- Log response headers with care: they can hold session cookies.

## 8. Health checks and shutdown

- **Liveness** answers "should the platform restart me"; keep it trivial. **Readiness**
  answers "should traffic come to me"; it fails while starting, while shutting down, and
  when a dependency the service cannot work without is gone.
- **On `SIGTERM`:** fail readiness, stop accepting connections, finish requests in flight,
  close pools and queues, exit. Put a deadline on it.

| Framework | The call |
|---|---|
| Express 5 | `const server = app.listen(port)`, then `server.close(callback)` |
| Fastify 5 | `await app.close()`: runs `preClose` hooks, drains, then `onClose` hooks; answers 503 while closing (`return503OnClosing`) |
| NestJS 12 | `app.enableShutdownHooks()` in `main.ts`, then `onModuleDestroy`, `beforeApplicationShutdown`, `onApplicationShutdown` |
| Hono 5 on Node | the server `serve()` returns: `server.close()` |

- Long-lived connections (WebSockets, server-sent events) do not end by themselves. Fastify's
  Server page says to close them in `preClose`.
- **`uncaughtException` is not a recovery path.** Log, release what you can, exit, and let
  the supervisor start a clean process. The Express performance page says plainly not to
  keep running.
- Emitters, streams and servers need an `'error'` listener; without one the error is thrown.

## 9. The process and its dependencies

- `NODE_ENV=production`. In Express it changes error output and view caching.
- Let a process manager or the platform restart the process when it exits (Express
  performance page).
- **Node's permission model** (`--permission`, stable since v23.5.0 according to the OWASP
  sheet) limits the process to named paths with `--allow-fs-read` and `--allow-fs-write`, and
  blocks child processes, workers, native add-ons and WASI unless `--allow-child-process`,
  `--allow-worker`, `--allow-addons` or `--allow-wasi` is given. Worth trying for a service
  with a narrow job; test it, because a missing grant fails at run time.
- `npm audit` in CI, and watch the advisory database for the packages in use. Static checks:
  `eslint-plugin-security`.
- Fastify refuses JSON bodies that carry a `__proto__` or `constructor` key by default
  (`onProtoPoisoning` and `onConstructorPoisoning` are `'error'`). Do not relax them. In the
  other frameworks, never merge a request body into an existing object key by key.
- Return only the fields the caller needs. A response schema (Fastify) or an explicit
  mapping does this; `res.json(databaseRow)` does not.

## Not read for this page

Helmet's, `cors`', `compression`'s and `express-session`'s own documentation; the options of
`@fastify/rate-limit`, `@fastify/cors`, `@fastify/helmet` and `@fastify/csrf-protection`;
NestJS's rate-limiting and helmet pages for version 12; Hono's secure-headers page. Where
this page names one of them, it repeats what a page listed below says about it.

## Sources

- https://cheatsheetseries.owasp.org/cheatsheets/Nodejs_Security_Cheat_Sheet.html
- https://expressjs.com/en/advanced/best-practice-security/
- https://expressjs.com/en/advanced/best-practice-performance/
- https://expressjs.com/en/advanced/healthcheck-graceful-shutdown/
- https://fastify.dev/docs/latest/Reference/Server/
- https://fastify.dev/docs/latest/Reference/Logging/
- https://fastify.dev/docs/latest/Guides/Recommendations/
- https://docs.nestjs.com/security/csrf
- https://docs.nestjs.com/fundamentals/lifecycle-events
- https://hono.dev/docs/middleware/builtin/cors
- https://hono.dev/docs/middleware/builtin/csrf
- https://hono.dev/docs/middleware/builtin/body-limit
- https://hono.dev/docs/getting-started/nodejs
- https://npmjs.com/package/express-rate-limit
