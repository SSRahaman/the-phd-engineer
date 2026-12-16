---
name: node-backend
description: >-
  Covers Node.js back-ends built on Express 5, Fastify 5, NestJS 12 or Hono 5: how a request
  travels through each framework, validating every input at the edge, one error handler that
  never leaks internals, authentication and authorisation placed where the framework runs them,
  body limits, security headers, CORS, CSRF, rate limits behind a proxy, structured logs with
  secrets redacted, health checks, graceful shutdown, and tests that call the app without
  opening a port. Use whenever a project has express, fastify, @nestjs/core or hono in its
  package.json, or the user mentions an API, a route, middleware, a plugin, a guard, a pipe or
  a web server in Node, even if they do not ask for best practice. All four frameworks shipped
  a new major between 2024 and 2026, so remembered route syntax, defaults and imports are often
  one major out of date.
---

# Node.js back-ends — Express 5, Fastify 5, NestJS 12 and Hono 5 without the remembered defaults

> **Versions checked 2026-12-16.** APIs and defaults in this stack move. Before you rely on a
> version, a default or an API shape from this skill, open
> [`references/versions.md`](references/versions.md). If it is more than 45 days old,
> or the project pins another major, check the official registry and the official changelog first.
> When this skill and the live docs disagree, the live docs win, and you say so in the log.

This skill covers the HTTP layer of a Node.js service: the framework, the path a request takes
through it, and the work that has to happen at that layer whatever the framework is: validating
input, shaping errors, checking who the caller is, limiting what a caller can send, logging,
answering health checks and shutting down cleanly. It does not cover the runtime underneath
(the event loop, modules, worker threads, TLS, the permission model), which the `nodejs` skill
owns, or the TypeScript language (the `typescript` skill). Databases, queues and model APIs
have their own skills. Next.js route handlers belong to the `nextjs` skill.

**Read the project before you write a route.** Open `package.json` for the framework and its
major version, then find how this project already registers a route, validates a body, raises
an error and writes a test. Follow that pattern. The rules below fill the gaps the project left;
they do not replace a convention the project already has.

## The mental models that prevent the expensive bugs

1. **Every framework is an ordered pipeline, and where a check sits decides whether it runs.**
   Express and Hono run middleware in the order it was registered. Fastify runs named hooks in a
   fixed order (`onRequest`, `preParsing`, `preValidation`, `preHandler`, the handler, then the
   reply hooks). NestJS runs middleware, guards, interceptors, pipes, the handler, then filters.
   A check registered after the route it protects, or in the wrong stage, protects nothing.
2. **Nothing that arrives is typed.** The body, the query string, the path parameters, the
   headers and the cookies are text a stranger chose. A TypeScript annotation on a handler
   argument checks nothing at run time. Each input is parsed against a schema once, at the edge,
   and the handler works only with the parsed result.
3. **An error is a response you design.** Each framework has a default error response and none
   of the defaults is safe to keep: Express prints the stack trace unless `NODE_ENV` is
   `production`, and Fastify sends the raw `error.message` for every status code, in every
   environment. One handler decides what a caller sees; the full error goes to the log.
4. **Behind a proxy the framework does not know who the caller is.** The socket address is the
   proxy's. The real address comes from forwarded headers, and those are trustworthy only for
   the hops you name. Rate limits, logs and "secure cookie" checks are all wrong until the proxy
   setting is right, and wrong in a different way when it trusts everything.
5. **Scope is a feature.** A Fastify plugin sees only what its parents registered. A NestJS
   guard bound to a controller covers that controller only. A Hono or Express middleware
   covers the paths it was mounted on. Protecting "the admin routes" means putting them in one
   scope and binding the check to that scope, so a new route cannot be added outside it by
   accident.
6. **The process will be told to stop.** A deploy sends `SIGTERM`. A service that exits at once
   drops the requests in flight; one that never exits is killed. Stop accepting, finish what is
   running, close the pools, then exit, with a time limit on the whole thing.
7. **The app object is testable without a port.** Fastify has `inject`, Hono has
   `app.request`, NestJS builds a testing module, and Express hands its app to a test client.
   Build the app in one function and call `listen` in another file, and every route can be
   tested in milliseconds.

## The rules that matter most

1. **Find the major version first.** Express 5, Fastify 5, NestJS 12 and Hono 5 each removed
   or changed APIs that older examples use. Read the project's `package.json`, then the
   matching part of [`references/versions.md`](references/versions.md), before you write a
   path pattern, an import or an option.
2. **Validate body, query, params and headers with a schema, and use the parsed value.**
   Fastify: a JSON schema on the route. NestJS: a pipe, either `ValidationPipe` with
   `whitelist: true` or `StandardSchemaValidationPipe`. Hono: a validator on the route and
   `c.req.valid()`. Express has none built in: parse in the handler or a small middleware and
   pass the result on. Reject unknown properties or strip them; never spread a raw body into a
   database call.
3. **Register one error handler and make it the only place a 5xx body is written.** Known,
   expected errors map to a 4xx with a message written for the caller. Everything else becomes
   a generic 500 and is logged with its cause. No stack trace, SQL text or file path leaves
   the process.
4. **In Express 5, let rejected promises reach the error middleware, and put that middleware
   last.** A handler that returns a rejected promise now calls `next(err)` for you. The error
   middleware takes four arguments, comes after every route, and starts with
   `if (res.headersSent) return next(err)`.
5. **In Fastify, declare a `response` schema and never accept a schema from a caller.** The
   response schema makes serialisation faster and stops a field you did not list from leaving.
   Schemas are compiled into code with `new Function()`, so a schema built from user input is
   remote code execution.
6. **Put authentication where the framework runs it before the handler, and bind it to a
   scope.** A Fastify `onRequest` or `preHandler` hook inside the plugin that holds the
   protected routes; a NestJS guard registered with `APP_GUARD` or `@UseGuards()`; Express and
   Hono middleware mounted on the path prefix before the routes. Authorisation (may this
   caller do this to this record) is checked again in the handler or service, per record.
7. **Limit the body size, per route where it differs.** `express.json({ limit })`, Fastify's
   `bodyLimit` (1 MiB by default), Hono's `bodyLimit` middleware. Reject content types the
   route does not expect.
8. **Set the proxy trust to a hop count or an address list, never to "everything".** Express
   `app.set('trust proxy', 1)`, Fastify `trustProxy`. Then check that the logged client
   address is the real one before you rely on a rate limit.
9. **Rate-limit sign-in, password reset and every other endpoint that guesses can attack,
   with a shared store.** An in-memory counter resets on every deploy and is separate in every
   instance.
10. **Send the security headers, and configure CORS to named origins.** `helmet` on Express,
    `@fastify/helmet` on Fastify. A CORS origin of `*` with credentials is never the answer;
    list the origins. Cookie sessions need CSRF protection as well as `SameSite`.
11. **Log with the framework's structured logger and redact secrets.** One line per request
    with a request id, the status and the duration. Never log passwords, tokens, API keys or
    the `authorization` header. Do not trust a request id sent by the caller.
12. **Give the load balancer a readiness answer and handle `SIGTERM`.** Liveness says "restart
    me"; readiness says "send me traffic". On `SIGTERM` stop accepting, let requests finish,
    close database pools, and exit; force the exit after a deadline.
13. **Listen on `0.0.0.0` inside a container and nowhere else by default.** Fastify listens on
    `localhost` unless told otherwise, so a container health probe cannot reach it. Outside a
    container, keep the default and put a reverse proxy in front.
14. **Test through the app object.** One test per route for the happy path and one for each
    refusal the route can give: invalid input, no credentials, wrong role, not found, too
    large. Close the app after each test file.

## Workflow: adding or changing an endpoint

1. **Find the precedent.** Locate a route in this project that is close to the one you need
   and read it end to end: registration, validation, the handler, the service it calls, its
   error cases and its test.
2. **Write the contract first.** Method, path, the schema of each input, the success body and
   status, and each error status with the reason. If the project has an OpenAPI file or a
   schema folder, the contract goes there.
3. **Place the checks in the pipeline.** Decide which stage authenticates, which validates and
   which authorises, using the order for this framework in its reference file below.
4. **Write the handler thin.** It reads parsed input, calls a service, and returns a value or
   throws a known error. No SQL, no `try` and `catch` around everything, no response shaping
   for errors.
5. **Write the tests through the app object,** including the refusals.
6. **Run the project's linter, type check and tests.** Then start the service once and call
   the endpoint for real if you can; say in the log if you could not.

## Review checklist

- [ ] The framework major in `package.json` matches the syntax used (path patterns, imports,
      options).
- [ ] Every input (body, query, params, headers the handler reads) is parsed by a schema;
      unknown properties are rejected or stripped.
- [ ] One error handler; expected errors are 4xx with a caller-facing message; unexpected
      ones are a generic 500 and are logged with the cause.
- [ ] No route sends a stack trace, a driver error or an internal path.
- [ ] Authentication runs before the handler and is bound to a scope, not repeated per route
      by hand; authorisation is checked per record.
- [ ] Body size is limited; unexpected content types are refused.
- [ ] Proxy trust is a hop count or an address list.
- [ ] Sign-in and similar endpoints are rate-limited with a store all instances share.
- [ ] Security headers are set; CORS lists its origins; cookie sessions have CSRF protection.
- [ ] Logs are structured, carry a request id, and redact credentials.
- [ ] A readiness endpoint exists; `SIGTERM` drains and exits within a deadline.
- [ ] Each route has a test for success and for each refusal; tests close the app.

## Testing

Each framework lets a test call the app in memory. Use that first; start a real server only
when the test is about the network itself.

- **Fastify:** `await app.inject({ method, url, payload })`, then `response.statusCode` and
  `response.json()`.
- **Hono:** `await app.request('/path', { method, body, headers })` returns a standard
  `Response`.
- **NestJS:** `Test.createTestingModule(...)`, `createNestApplication()`, `await app.init()`,
  then a test client on `app.getHttpServer()` or `app.inject()` on the Fastify adapter.
- **Express:** hand the app to a test client such as `supertest`, or listen on port `0` and
  use `fetch`.

The patterns, the override tools for replacing a database or a guard in a test, and what each
framework's documentation uses as its runner are in
[`references/testing.md`](references/testing.md). Say in the log which tests you ran and
whether the service was started for real.

## Reference files

- [`references/versions.md`](references/versions.md) — the versions read from the registry on the check date, the Node.js lines, and what each new major removed or changed.
- [`references/express.md`](references/express.md) — Express 5: what changed from 4, path syntax, async errors, the error middleware, production settings, shutdown.
- [`references/fastify.md`](references/fastify.md) — Fastify 5: plugins and encapsulation, the lifecycle and hooks, schemas, type providers, errors, logging, server options.
- [`references/nestjs.md`](references/nestjs.md) — NestJS 12: the request lifecycle, guards, pipes, filters, validation with classes or Standard Schema, lifecycle hooks, the v12 changes.
- [`references/hono-and-edge-runtimes.md`](references/hono-and-edge-runtimes.md) — Hono 5: middleware order, validators, `defineHandler`, the Node adapter, runtime adapters, what moved in v5.
- [`references/validation-errors-and-auth.md`](references/validation-errors-and-auth.md) — one approach to validation, error shape and authentication across the four frameworks, with the code for each.
- [`references/security-hardening.md`](references/security-hardening.md) — body limits, headers, CORS, CSRF, rate limits, proxy trust, logging, health checks, shutdown, and the process-level settings.
- [`references/testing.md`](references/testing.md) — in-memory request tests for each framework, overriding dependencies, and the cases every route needs.

## Scope note

This skill was written from the frameworks' own documentation, the OWASP Node.js security
cheat sheet and the npm registry, all read on the check date. Nothing was installed or run:
the code in the reference files follows the shapes those pages show, and none of it was
executed for this skill. Where a package is named with only its version (for example `helmet`,
`pino`, `@fastify/rate-limit`), its own documentation was not read, and the reference file
says so. Koa, AdonisJS and tRPC are not covered. GraphQL, WebSockets and server-sent events
are mentioned only where a page read for this skill covers them.
