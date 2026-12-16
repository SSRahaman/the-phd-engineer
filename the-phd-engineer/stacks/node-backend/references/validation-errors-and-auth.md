# Validation, error shape and authentication — one approach across four frameworks

This page shows where input validation, the error response and the identity check go in Express 5, Fastify 5, NestJS 12 and Hono 5, so the same three decisions are made the same way whichever framework the project uses.

## 1. Validation

### Where it happens

| Framework | Mechanism | The handler reads |
|---|---|---|
| Express 5 | none built in; a small middleware or the first lines of the handler | the value the middleware stored |
| Fastify 5 | the route's `schema` (JSON schema, or Zod or TypeBox through a type provider) | `request.body`, `request.query`, `request.params` |
| NestJS 12 | a pipe: `ValidationPipe` with DTO classes, or `StandardSchemaValidationPipe` with a `schema` on the decorator | the decorated argument |
| Hono 5 | a validator on the route, or `defineHandler` with a schema | `c.req.valid('json')`, or the handler's second argument |

Express is the one where nothing stops you from skipping the step, so make it hard to skip:

```js
// Express 5: one helper, used on every route that takes input
import * as z from 'zod';

export function validate(schemas) {
  return (req, res, next) => {
    const out = {};
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const parsed = schemas[part].safeParse(req[part]);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid request', details: z.flattenError(parsed.error) });
      }
      out[part] = parsed.data;
    }
    req.validated = out;        // req.query is read-only in Express 5, so do not write back to it
    next();
  };
}

app.post('/users', validate({ body: CreateUser }), async (req, res) => {
  res.status(201).json(await users.create(req.validated.body));
});
```

### What a schema must say

- **Every string has a maximum length, every array a maximum size, every number a range.**
  A body limit caps the bytes; the schema caps what your code will loop over.
- **Unknown properties are refused or dropped.** Fastify: `additionalProperties: false`.
  NestJS: `whitelist: true`, with `forbidNonWhitelisted: true` to refuse. Zod objects drop
  unknown keys from the parsed result by default; that default was not re-read for Zod 4, so
  check it in a test.
- **Types from the URL are strings.** A query value or a path parameter arrives as text, and
  a repeated key arrives as an array. Convert in the schema, and decide what an array means
  for a field that expects one value.
- **Headers you act on are input too.** An idempotency key, a tenant header and a webhook
  signature each get a schema or a strict check.
- **The schema is not the place for a database lookup.** "Does this email exist" belongs in
  the service. Fastify's documentation rules out asynchronous validation in the schema
  outright.
- **Content type is part of the contract.** Fastify validates a body only for
  `application/json` unless told otherwise, and Hono's `json` validator sees an empty object
  when the header is missing. Refuse what the route does not expect.

### Reporting a validation failure

Pick one status for "the request did not match the schema" and use it everywhere. Fastify and
the NestJS pipes answer 400 by default; some APIs use 422. Follow the project.

Say which field failed and why, and never echo the rejected value back. With Zod, the
error-formatting helpers are `z.flattenError()` (a flat object with `formErrors` and
`fieldErrors`), `z.treeifyError()` (nested, mirroring the schema) and `z.prettifyError()` (a
readable string for logs). `z.formatError()` is deprecated. Each issue in
`result.error.issues` has a `code`, a `path` and a `message`.

In NestJS, `disableErrorMessages: true` hides the details and `errorFormat: 'grouped'`
changes their layout. In Fastify, `schemaErrorFormatter` or the `error.validation` branch of
the error handler shapes them.

## 2. The error response

### What each framework does when you do nothing

| Framework | Default for an unexpected error | Safe to keep |
|---|---|---|
| Express 5 | status 500; the body includes the stack trace unless `NODE_ENV` is `production` | no |
| Fastify 5 | status 500; `message` is the raw `error.message`, in every environment | no |
| NestJS 12 | status 500; message "Internal server error"; nothing is logged for an `HttpException` | the body yes, the silence no |
| Hono 5 | status 500 when no `onError` is registered | yes, but add logging |

### One design, four places to put it

1. **A small set of error classes the app raises on purpose,** each with a status and a
   message written for the caller: not found, conflict, forbidden, invalid state. NestJS
   already has them (`NotFoundException` and the rest). In the others, write one base class
   with a `statusCode`.
2. **One handler that turns errors into responses.**
   - Express: the four-argument middleware, registered last.
   - Fastify: `setErrorHandler` on the root instance.
   - NestJS: a catch-all filter registered with `APP_FILTER`.
   - Hono: `app.onError`.
3. **The rule inside it:** a known error becomes its status and message; anything else
   becomes a 500 with a fixed message and is logged with its cause and the request id.
4. **A not-found handler** for unmatched routes that answers in the same shape.

```js
// the shape, framework aside
class AppError extends Error {
  constructor(statusCode, message, options) {
    super(message, options);           // options.cause carries the original error to the log
    this.statusCode = statusCode;
  }
}

function toResponse(err) {
  if (err instanceof AppError) return { status: err.statusCode, body: { error: err.message } };
  return { status: 500, body: { error: 'Internal error' } };
}
```

Rules that keep this honest:

- **Do not trust a status carried by an arbitrary error.** Libraries set `status` and
  `statusCode` on their own errors. Fastify's documentation warns that a status below 500
  does not make the message safe to show.
- **Wrap, do not rewrite.** Raise the known error with the original as `cause`. The log keeps
  the whole chain; the caller sees one sentence. NestJS never serialises `cause`.
- **A 4xx is the caller's problem and is logged quietly; a 5xx is yours and is logged
  loudly.** Fastify's default handler already logs 5xx at `error` and 4xx at `info`.
- **After the headers are sent there is no second response.** Express: pass the error on so
  the connection closes. A stream that fails halfway is a broken connection, not a JSON
  error.
- **Errors outside a request need their own net.** A timer callback or a promise nobody
  awaited never reaches a framework handler. The process-level handlers log and exit; the
  `nodejs` skill covers them.

### Status codes worth getting right

| Situation | Status |
|---|---|
| The body, query or params fail the schema | 400 (or the project's choice of 422) |
| No credentials, or credentials that do not verify | 401 |
| Valid credentials, but this caller may not do this | 403 |
| The record does not exist, or the caller may not know that it exists | 404 |
| The request conflicts with current state (duplicate, stale version) | 409 |
| The body is larger than the limit | 413 |
| The content type is not accepted | 415 |
| Too many requests | 429 |
| The server is shutting down or not ready | 503 |

## 3. Authentication and authorisation

### Where the identity check runs

| Framework | Stage | Scope it with |
|---|---|---|
| Express 5 | middleware mounted before the routes | the path prefix or the router it is mounted on |
| Fastify 5 | an `onRequest` hook (headers only) or `preHandler` (needs the body) | the plugin context that holds the routes |
| NestJS 12 | a guard | `APP_GUARD` for everything, `@UseGuards()` for a controller or route |
| Hono 5 | middleware registered before the routes | the path pattern in `app.use()` |

The check attaches the caller to the request (`req.user`, a Fastify request decorator, the
NestJS request object, `c.set('user', ...)`) and refuses with 401 when it cannot.

**Default to protected.** Bind the check to the widest scope and mark the few public routes,
so a route added next month is covered without anyone thinking about it. In Fastify that
means public routes live in a sibling context; in NestJS, a global guard that reads a
"public" marker; in Express and Hono, public routes are registered before the middleware or
on a separate prefix.

### Authorisation is per record

A role check answers whether this kind of user may call this route. It does not answer
whether this user may read **this** invoice. Load the record with the caller's id in the
query, or compare the owner after loading, in the service. When the caller must not learn
that a record exists, answer 404 for both "missing" and "not yours".

### Sessions and cookies

From the Express security page and the OWASP cheat sheet:

- Set `httpOnly`, `secure` and `sameSite` on every session cookie. Give the cookie your own
  name, not the library's default.
- A server-side session (`express-session`) keeps only an id in the cookie and the data in a
  store; its default in-memory store is not for production. A cookie session
  (`cookie-session`) puts the whole session in the cookie: keep it small and remember the
  client can read it.
- `secure` cookies behind a proxy need the proxy trust setting to be right, or the framework
  believes the connection is plain HTTP.
- `SameSite` is not the only CSRF defence. See the security reference.

### Sign-in endpoints

- Rate-limit by account and address together (consecutive failures for one user name from
  one address) and by address alone over a longer window. The Express page names the
  `rate-limiter-flexible` package for this; the OWASP sheet names `express-rate-limit`.
- Answer a wrong user name and a wrong password the same way, in the same time.
- Never log the password, the token or the `authorization` header.
- Compare secrets and signatures with a constant-time comparison (`crypto.timingSafeEqual`;
  the `nodejs` skill has the details). Hono 5's own `timingSafeEqual` helper takes strings
  only.

### Tokens

Verifying a bearer token is a library's job. Fastify's encapsulation page uses
`@fastify/bearer-auth` registered inside one context as its example of scoped
authentication. Hono ships a bearer-auth middleware whose option names changed in version 5.
The JWT libraries' own documentation was not read for this skill, so this page gives no
algorithm or option advice: read the library's page, pin the accepted algorithms, check the
expiry, the issuer and the audience, and keep the verification key out of the repository.

## Sources

- https://expressjs.com/en/guide/error-handling/
- https://expressjs.com/en/advanced/best-practice-security/
- https://fastify.dev/docs/latest/Reference/Validation-and-Serialization/
- https://fastify.dev/docs/latest/Reference/Errors/
- https://fastify.dev/docs/latest/Reference/Encapsulation/
- https://docs.nestjs.com/pipes
- https://docs.nestjs.com/techniques/validation
- https://docs.nestjs.com/exception-filters
- https://docs.nestjs.com/guards
- https://hono.dev/docs/guides/validation
- https://hono.dev/docs/guides/middleware
- https://zod.dev/error-formatting
- https://cheatsheetseries.owasp.org/cheatsheets/Nodejs_Security_Cheat_Sheet.html
