# Testing a Node.js back-end — requests in memory, real dependencies swapped, every refusal covered

This page shows how to test routes in Express 5, Fastify 5, NestJS 12 and Hono 5 without opening a port where the framework allows it, how to replace a dependency for a test, and which cases every route needs.

## The one structural rule

**Building the app and starting the server are two different functions.** A test imports the
builder, gets a fresh app, and never calls `listen` on a fixed port. Every framework's
testing page starts from this split.

```js
// app.js: builds, does not listen
export function build(opts = {}) {
  const app = fastify(opts);
  app.register(routes);
  return app;
}

// server.js: the only file that listens
const app = build({ logger: true });
await app.listen({ port: Number(process.env.PORT), host: '0.0.0.0' });
```

Everything the app needs from outside (database, clock, mail sender, configuration) comes in
through `opts`, a plugin, a provider or a middleware-set variable, so a test can pass its own.

## Fastify 5: `inject`

`inject` runs a request through the whole lifecycle in memory, after loading the plugins. No
socket is opened.

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../app.js';

test('POST /users refuses a body without an email', async (t) => {
  const app = build();
  t.after(() => app.close());

  const response = await app.inject({
    method: 'POST',
    url: '/users',
    payload: { name: 'Ada' },
  });

  assert.equal(response.statusCode, 400);
  assert.match(response.json().message, /email/);
});
```

- The request object takes `method`, `url`, `query`, `payload`, `headers` and `cookies`.
- The response has `statusCode`, `headers`, `body` (a string) and `json()`.
- **Always close the instance** with `t.after(() => app.close())`, or an open pool keeps the
  test process alive.
- To test one plugin, register it on a fresh instance and inject against that.
- When a real socket is needed: `await app.listen()` (port 0 by default) and read the port
  from `app.server.address().port`. With SuperTest: `await app.ready()`, then
  `supertest(app.server)`.

## Hono 5: `app.request`

`app.request` takes a path or a `Request` and returns the `Response`. Nothing listens.

```js
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';

describe('POST /posts', () => {
  it('creates a post', async () => {
    const res = await app.request('/posts', {
      method: 'POST',
      body: JSON.stringify({ title: 'Hello' }),
      headers: new Headers({ 'Content-Type': 'application/json' }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ title: 'Hello' });
  });
});
```

- **Send the content-type header.** A `json` or `form` validator does not see the body
  without it, and the test fails for a reason that has nothing to do with the route.
- The third argument is the environment: `app.request('/posts', {}, { DATABASE_URL: '...' })`
  fills `c.env`. That is how bindings and configuration are faked.
- A `FormData` body works the same way for form routes.
- Hono's examples use Vitest. A typed test client exists on a separate helper page that was
  not read for this skill.

## NestJS 12: the testing module

Install `@nestjs/testing` as a development dependency. The documentation's examples use
Vitest.

**Unit test of a provider:**

```ts
const moduleRef = await Test.createTestingModule({
  providers: [
    UsersService,
    { provide: UsersRepository, useValue: { findById: vi.fn().mockResolvedValue(null) } },
  ],
}).compile();

const service = moduleRef.get(UsersService);
await expect(service.getOrThrow('u1')).rejects.toBeInstanceOf(NotFoundException);
```

- `moduleRef.get()` for default-scoped providers, `moduleRef.resolve()` for request-scoped
  and transient ones.
- `.useMocker(factory)` supplies a mock for every dependency you did not list.
- `compile()` creates no HTTP adapter. Pipes, guards and filters bound to routes do not run
  in a unit test of a service.

**End-to-end test of the HTTP layer:**

```ts
let app: INestApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailSender)
    .useValue({ send: vi.fn() })
    .compile();

  app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));   // the same set-up main.ts does
  await app.init();
});

afterAll(() => app.close());

it('GET /cats needs a token', () =>
  request(app.getHttpServer()).get('/cats').expect(401));
```

- **Whatever `main.ts` adds to the app, the test must add too:** global pipes, filters,
  prefix, versioning. The cleanest fix is one `configureApp(app)` function called from both.
- On the Fastify adapter: `moduleRef.createNestApplication<NestFastifyApplication>(new
  FastifyAdapter())`, then `await app.init()` and
  `await app.getHttpAdapter().getInstance().ready()`, and test with `app.inject({ method, url })`.
- Overrides: `overrideProvider`, `overrideGuard`, `overrideInterceptor`, `overrideFilter` and
  `overridePipe`, each followed by `useClass`, `useValue` or `useFactory`.
  `overrideModule(A).useModule(B)` swaps a whole module.
- **A global guard registered with `useClass` cannot be overridden.** Register it as
  `{ provide: APP_GUARD, useExisting: JwtAuthGuard }`, list `JwtAuthGuard` as a provider, and
  the test can call `overrideProvider(JwtAuthGuard).useClass(MockAuthGuard)`.
- File names: `.spec` or `.test` for unit tests, `.e2e-spec` for end-to-end tests.
- Close the app in `afterAll`, or the shutdown hooks and the pool never run.

## Express 5: a real server on a free port

Express has no in-memory request function. Its own pages read for this skill do not cover
testing, and SuperTest's documentation was not read, so the example below uses only what
Node provides: listen on port 0 and call the server with `fetch`.

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { build } from '../app.js';

test('GET /users/:id answers 404 for an unknown id', async (t) => {
  const server = build({ users: fakeUsers() }).listen(0);
  await once(server, 'listening');
  t.after(() => server.close());

  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/users/nope`);

  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'User not found' });
});
```

`app.listen()` returns the Node server, so the same test also proves that the error
middleware, the not-found handler and the body parsers are wired in the right order. If the
project already uses SuperTest, follow its existing tests.

## What to replace, and what to leave real

| Leave real | Replace |
|---|---|
| The router, validation, serialisation, error handler, auth middleware | Outbound HTTP to other companies' services |
| The database, where the project has a test database or a container for it | The clock and random ids, when the assertion depends on them |
| The framework's own request and response objects | Mail, SMS and payment senders |

- **Do not hand-build `req` and `res` objects.** A fake that lacks a method the handler calls
  passes or fails for the wrong reason. Send a request.
- **Do not mock the validator or the guard to get to the handler.** Send a valid request with
  test credentials. A separate test proves the guard refuses.
- Replace at the seam the app already has (the `opts`, the provider, the environment). A
  module-level mock of an import ties the test to the file layout.

## The cases every route needs

| Case | Expect |
|---|---|
| A valid request | the success status, and a body that matches the documented shape exactly |
| Each required field missing, and one field of the wrong type | 400 (or the project's 422), naming the field |
| An unknown extra field | refused or dropped, whichever the schema says; assert it never reaches storage |
| No credentials | 401 |
| Valid credentials for a user who may not do this | 403 |
| Another user's record | 404 or 403, whichever the API promised |
| A record that does not exist | 404 in the project's error shape |
| A body over the limit | 413 |
| The rate limit exceeded, where the route has one | 429 |
| A dependency that throws | 500 with the fixed message; assert the body holds no stack and no internal text |

Two more, once per service and not per route:

- **An unmatched path** answers in the same JSON shape as every other error.
- **Shutdown:** start the app, begin a slow request, send the close call, and assert the
  request still completes and new ones are refused.

## Keeping tests honest

- **Break the protection once.** Remove the guard, loosen the schema, or drop the error
  handler, watch the matching test fail, then put it back. A test that cannot fail proves
  nothing.
- One app instance per test file at most, built fresh, closed at the end. Shared instances
  leak state between tests.
- Assert on status **and** body. A 400 for the wrong reason is still a passing status check.
- Tests that need the network to another company's service are not unit tests. Mark them and
  keep them out of the default run.
- The runner is the project's choice. Fastify's guide uses `node:test`; Hono's and NestJS's
  use Vitest. Do not add a second runner to a project that has one.

## Sources

- https://fastify.dev/docs/latest/Guides/Testing/
- https://hono.dev/docs/guides/testing
- https://docs.nestjs.com/fundamentals/testing
- https://expressjs.com/en/guide/error-handling/
- https://expressjs.com/en/advanced/healthcheck-graceful-shutdown/
