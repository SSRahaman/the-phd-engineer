# Hono 5 — middleware order, validators, the Node adapter and other runtimes

This page covers Hono 5: how middleware and handlers run, validating input, the handler helpers its guide now recommends, running on Node.js with graceful shutdown, the runtime adapters that moved to their own packages, and the changes from version 4.

## Which Hono is this project on

Read `package.json`. Hono 5 is ES modules only and needs Node 22.12 or newer. The `latest-4`
tag still exists for projects that have not moved. TypeScript projects need
`moduleResolution` set to `bundler`, `node16` or `nodenext`.

## How a request runs

A handler returns a `Response`. A middleware either calls `await next()` or returns a
`Response` to stop the chain. Middleware runs in the order it was registered, and the code
after `await next()` runs in reverse order on the way back out.

```ts
import { Hono } from 'hono';

const app = new Hono();

app.use(async (c, next) => {
  const started = Date.now();
  await next();                                   // everything after this line runs on the way out
  c.res.headers.set('Server-Timing', `app;dur=${Date.now() - started}`);
});

app.get('/health', (c) => c.json({ ok: true }));
```

- `next()` never throws. A handler that throws is caught by Hono and sent to
  `app.onError()`; with no error handler the answer is a 500.
- Registration order is the security boundary. `app.use('/admin/*', requireAdmin)` must come
  before the admin routes are added.
- A `HEAD` request is turned into a `GET` before matching, so `app.head()` never runs. To
  treat `HEAD` differently, check `c.req.method === 'HEAD'` in middleware.

Typed middleware is written with `createMiddleware` from `hono/factory`. It can declare the
variables it sets with `c.set('user', user)`, which handlers then read as `c.var.user`.

## Validating input

Hono's own validator takes a target (`json`, `form`, `query`, `header`, `param`, `cookie`)
and a function that returns the checked value or a response.

```ts
import { validator } from 'hono/validator';
import * as z from 'zod';

const CreateUser = z.object({ email: z.string().max(254), name: z.string().min(1).max(100) });

app.post('/users',
  validator('json', (value, c) => {
    const parsed = CreateUser.safeParse(value);
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
    return parsed.data;
  }),
  async (c) => {
    const body = c.req.valid('json');             // typed as the schema's output
    return c.json(await users.create(body), 201);
  });
```

Things that catch people:

- **`json` and `form` need the matching `Content-Type` header.** Without it the validator
  function receives an empty object. This applies to `app.request()` in tests too.
- **Header names are lowercase** in the value: `value['idempotency-key']`.
- **`c.req.json()` returns `unknown` in version 5.** Reading the body without a validator
  gives you nothing typed, on purpose.
- The Hono guide recommends a validator middleware over hand-written checks:
  `zValidator('json', schema)` from `@hono/zod-validator`, or `sValidator('json', schema)`
  from `@hono/standard-validator` for Zod, Valibot or ArkType.

### `defineHandler`

The current best-practices guide writes handlers with `defineHandler` from `hono/handler`.
The schema is declared with the handler, a failed check answers 400 before the handler runs,
and the handler may return a plain object.

```ts
import { defineHandler } from 'hono/handler';

app.post('/users', defineHandler({ json: CreateUser })(async (c, { json }) => {
  return users.create(json);
}));
```

An optional `response` schema strips fields the schema does not list. Middleware that only
one handler needs goes inside its `defineHandler`; shared middleware goes in `app.use()`.
With a typed environment, create the helpers once with `createFactory<Env>()` from
`hono/factory` and use `factory.defineHandler`; do not annotate the argument as `Context` by
hand, which loses the inferred types.

## Structure for a larger app

One `Hono` instance per resource file, mounted on the main app:

```ts
// books.ts
export const books = new Hono().get('/', listBooks).post('/', createBook);

// app.ts
const app = new Hono().route('/books', books);
export type AppType = typeof app;
```

Chaining the routes keeps their types, and exporting `AppType` lets a TypeScript client
(`hc<AppType>(...)` from `hono/client`) call the API with checked paths and bodies.

## Errors

```ts
import { HTTPException } from 'hono/http-exception';

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  console.error(err);                              // the project's logger in real code
  return c.json({ error: 'Internal error' }, 500);
});

app.notFound((c) => c.json({ error: 'Not found' }, 404));
```

In version 5 a thrown value that is not an `Error` arrives in `onError` wrapped in an
`Error`, with the original in `err.cause`. `c.json(undefined)` throws a `TypeError`, so a
handler that may have nothing to send returns `c.body(null, 204)` or a value.

`HTTPException`, `app.notFound` and `c.body` are long-standing Hono APIs, but their pages
were not among those read for this skill; check them in the Hono documentation before you
depend on a detail.

## Built-in middleware read for this skill

**CORS.** `cors()` from `hono/cors`, registered before the routes. The default origin is
`*`. Pass the origins you serve: a string, an array, or a function.

```ts
import { cors } from 'hono/cors';
app.use('/api/*', cors({ origin: ['https://app.example.org'], credentials: true }));
```

When the origin comes from the environment, build the `cors()` call inside a middleware so
it can read `c.env`.

**CSRF.** `csrf()` from `hono/csrf` checks the `Origin` and `Sec-Fetch-Site` headers on
requests that are not `GET`, `HEAD` or `OPTIONS` and carry a form content type. The request
passes if either check passes. Its limits, from the Hono page: very old browsers send no
`Origin` header, and a reverse proxy that strips these headers defeats it; in those cases use
a token. When you pass a pattern for allowed origins, anchor it at the end; a pattern that
only matches the start of the origin lets `https://yoursite.example.attacker.example` in.

**Body limit.** `bodyLimit({ maxSize: 50 * 1024 })` from `hono/body-limit`, with an optional
`onError` that returns the response (the page's example answers 413). It checks
`Content-Length` first and otherwise counts the stream.

## Running on Node.js

Hono is written against the web-standard `Request` and `Response`. On Node.js the
`@hono/node-server` package adapts it.

```ts
import { serve } from '@hono/node-server';
import { app } from './app.js';

const server = serve({ fetch: app.fetch, port: 8787 });

process.on('SIGINT', () => { server.close(); process.exit(0); });
process.on('SIGTERM', () => {
  server.close((err) => {
    if (err) { console.error(err); process.exit(1); }
    process.exit(0);
  });
});
```

The shutdown handlers are as the Hono page shows them: on Node.js, closing the server is
your job. Add a deadline timer as in the other frameworks.

- **Raw Node objects** are on `c.env.incoming` and `c.env.outgoing` when the app is typed
  with `HttpBindings`.
- **Static files** come from `serveStatic` in `@hono/node-server/serve-static`. Its `root` is
  relative to the working directory. The Hono page warns about file systems that ignore
  case: a route rule for `/private` does not protect `/Private` there. Keep protected files
  outside the served directory.
- **WebSockets** on Node use the `ws` package with `upgradeWebSocket` from
  `@hono/node-server`. The older `@hono/node-ws` package is deprecated.
- **HTTP/2** is available by passing `createServer` from `node:http2`.
- **Behind a proxy,** Hono has no single trust-proxy switch on the pages read for this
  skill. Read the forwarded header your proxy sets, in one middleware, and only when the
  request came from the proxy.
- The Hono Dockerfile example uses a multi-stage build on a Node 22 image, a non-root user,
  and `node` as the command, not a package script.

## Other runtimes

The same app runs on Cloudflare Workers, Bun, Deno, AWS Lambda and Vercel. In version 5 each
adapter is its own package (`@hono/cloudflare-workers`, `@hono/bun`, `@hono/deno`,
`@hono/aws-lambda`, `@hono/vercel`); the old `hono/bun` style imports are gone, and
`hono/cloudflare-pages` was removed. `env()` and `getRuntimeKey()` remain in `hono/adapter`
for code that must run on several runtimes.

What changes between runtimes is everything outside Hono: where configuration and secrets
come from (`c.env` bindings on Workers, `process.env` on Node), which Node built-ins exist,
how long a request may run, and whether there is a process to shut down at all. On Bun, the
server's own request-body limit (128 MiB by default) applies before Hono's `bodyLimit` sees
the request.

Only the Hono pages were read. The runtime vendors' own documentation was not, so check the
limits and APIs of the runtime you deploy to there.

## What version 5 removed or changed

| Version 4 | Version 5 |
|---|---|
| CommonJS and ES module builds | ES modules only (Node 22.12 and newer can still `require` it) |
| `hono/bun`, `hono/cloudflare-workers`, `hono/deno`, `hono/aws-lambda`, `hono/vercel` | `@hono/bun`, `@hono/cloudflare-workers`, `@hono/deno`, `@hono/aws-lambda`, `@hono/vercel` |
| `app.mount()` | `mount` from `hono/mount` |
| `app.fire()` | removed |
| `c.req.routePath`, `c.req.matchedRoutes` | helpers in `hono/route` |
| `c.req.json()` typed as `any` | typed as `unknown` |
| signed cookies signed over the value | the cookie name is part of the signature; old cookies do not verify |
| a `*` anywhere in a segment | a trailing `*` in a segment is a wildcard, one in the middle is not; a lone `*` matches one non-empty segment |

Also changed: the option names for the bearer-auth middleware's messages, the removal of
`pathResolve` from `serveStatic`, and `timingSafeEqual`, which now takes strings only.

## Sources

- https://hono.dev/docs/guides/migrating-to-v5
- https://hono.dev/docs/guides/middleware
- https://hono.dev/docs/guides/validation
- https://hono.dev/docs/guides/best-practices
- https://hono.dev/docs/getting-started/nodejs
- https://hono.dev/docs/middleware/builtin/cors
- https://hono.dev/docs/middleware/builtin/csrf
- https://hono.dev/docs/middleware/builtin/body-limit
