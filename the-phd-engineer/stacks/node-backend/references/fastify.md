# Fastify 5 — plugins, the request lifecycle, schemas, errors and server options

This page covers Fastify 5: how encapsulation scopes everything you register, the fixed order of hooks, JSON-schema validation and serialisation, type providers, the error handler, logging, and the server options that matter in production.

The Fastify documentation read for this skill was at version 5.12.9.

## Encapsulation: the idea everything else rests on

Every call to `register` creates a new context. A context can use the decorators, hooks and
plugins of its **parents**. It cannot see what its **children** or its **siblings**
registered. Hooks, the error handler, the not-found handler and added schemas are all scoped
this way.

```js
// app.js
import Fastify from 'fastify';

export function build(opts = {}) {
  const app = Fastify(opts);

  app.register(publicRoutes);                 // no auth hook reaches these

  app.register(async function admin(scope) {  // a child context
    scope.addHook('onRequest', requireAdmin); // applies to this context only
    scope.register(adminRoutes);
  });

  return app;
}
```

This is how you protect a group of routes: put them in one context and add the hook there. A
route added to `adminRoutes` later is covered without anyone remembering to add a check.

**`fastify-plugin` removes the wall on purpose.** Wrapping a plugin with `fp(fn)` makes what
it registers visible to the parent context. Use it for things the whole app should share (a
database decorator, a shared hook). Do not wrap a plugin that holds routes you meant to
isolate. Plugins registered inside a wrapped plugin still get their own context.

A plugin signals that it is ready by returning a promise or by calling `done`. In Fastify 5
it must be one or the other: an `async` plugin that also takes `done` is an error. A plugin
that takes longer than `pluginTimeout` (10 seconds by default) to load fails start-up.

## The request lifecycle

The order is fixed. Pick the hook by what must already have happened.

| Step | What is true here |
|---|---|
| Routing | The route is known. |
| `onRequest` | Headers only. `request.body` is always `undefined`. The cheapest place to reject a caller with no credentials. |
| `preParsing` | The raw body stream can still be changed. |
| Parsing | The body is read and parsed. |
| `preValidation` | The body exists but is not validated yet. |
| Validation | The route schema is applied. A failure answers 400. |
| `preHandler` | Everything is parsed and valid. The place for checks that need the body. |
| Handler | Your code. |
| `preSerialization` | Not called for a string, a buffer, a stream or `null`. |
| `onSend` | The payload is serialised. |
| `onResponse` | The response has been sent. For statistics only. |

An error thrown in a hook or the handler goes to the `onError` hooks (for logging and
headers; they must not send a reply) and then to the error handler.

To answer early from a hook:

```js
// async hook: send, then return the reply so Fastify stops the chain
app.addHook('onRequest', async (request, reply) => {
  if (!request.headers.authorization) {
    reply.code(401).send({ error: 'Sign in first' });
    return reply;
  }
});
```

Never mix the callback style and the `async` style in one hook: taking `done` in an `async`
hook runs the rest of the chain twice. An arrow function has no `this`; use a normal function
where the hook needs the Fastify instance as `this`.

## Schemas: validation in, serialisation out

A route's `schema` validates `body`, `querystring`, `params` and `headers` with Ajv, and
serialises each response with a compiled serialiser.

```js
app.post('/users', {
  schema: {
    body: {
      type: 'object',
      required: ['email', 'name'],
      additionalProperties: false,
      properties: {
        email: { type: 'string', format: 'email', maxLength: 254 },
        name: { type: 'string', minLength: 1, maxLength: 100 },
      },
    },
    response: {
      201: {
        type: 'object',
        properties: { id: { type: 'string' }, email: { type: 'string' }, name: { type: 'string' } },
      },
    },
  },
}, async (request, reply) => {
  const user = await users.create(request.body);
  reply.code(201);
  return user;          // only id, email and name leave, whatever else the object holds
});
```

What to know:

- **Fastify 5 wants the full JSON schema** (`type: 'object'` and `properties`). The old
  shorthand that listed properties directly is gone.
- **The default Ajv options change the input.** `coerceTypes: 'array'` turns `"42"` into `42`
  where the schema says number, `useDefaults: true` fills defaults, and `removeAdditional:
  true` drops properties the schema does not list. By Ajv's own rule (not restated on the
  Fastify page) that removal applies where the schema sets `additionalProperties: false`, so
  say so explicitly in each object schema.
- **Keep `allErrors` off.** Collecting every error lets one request make the validator do
  unbounded work.
- **The body is validated only for `application/json`** unless the schema lists other content
  types.
- **A response schema is a safety net.** A field you did not list is not sent. Key the
  schemas by status code (`200`, `'2xx'`, `default`).
- **Schemas are code.** Fastify compiles them with `new Function()`. A schema that comes from
  a caller, a database row or a file a user can write is remote code execution. Schemas live
  in the source tree.
- **Do no asynchronous validation in the schema.** A check that needs the database goes in a
  `preHandler` hook.
- A validation failure answers 400 with `statusCode`, `error` and `message`. Set
  `schemaErrorFormatter`, or handle `error.validation` in the error handler, to control the
  wording.

Shared schemas are added with `addSchema()` and referenced with `$ref`; they are encapsulated
like everything else.

## Type providers

A type provider gives handlers TypeScript types inferred from the route schema, so the type
and the run-time check cannot drift apart. The official packages are
`@fastify/type-provider-json-schema-to-ts`, `@fastify/type-provider-typebox` and
`@fastify/type-provider-zod`.

```ts
import Fastify from 'fastify';
import { z } from 'zod/v4';
import { ZodTypeProvider, serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';

const server = Fastify();
server.setValidatorCompiler(validatorCompiler);
server.setSerializerCompiler(serializerCompiler);

server.withTypeProvider<ZodTypeProvider>().post('/users', {
  schema: { body: z.object({ email: z.string().max(254), name: z.string().min(1).max(100) }) },
}, async (request) => {
  return users.create(request.body);   // request.body is typed from the schema
});
```

The imports and the three set-up calls are as the Fastify page shows them. The provider's
types do not carry into a new plugin scope: call `withTypeProvider` again inside each plugin.
With the JSON-schema provider, a schema kept in a variable needs `as const`.

## Errors

Fastify's default error response has `statusCode`, `error`, `message` and, when the error has
one, `code`. The `message` is the raw `error.message` **for every status code, in every
environment**. The Fastify documentation says plainly that there is no development and
production difference and that a database driver's message can expose schema details and
query text. So an app sets its own handler.

```js
app.setErrorHandler(function (error, request, reply) {
  if (error.validation) {
    return reply.code(400).send({ error: 'Invalid request', details: error.validation });
  }
  if (error instanceof AppError) {                      // errors this app raises on purpose
    return reply.code(error.statusCode).send({ error: error.message });
  }
  request.log.error({ err: error }, 'request failed');
  return reply.code(500).send({ error: 'Internal error' });
});
```

- The handler is encapsulated: the closest one in the context chain handles the error. A
  handler that throws passes the error to the parent's handler.
- Throw `Error` instances. A plugin handler that rethrows something else skips the parent
  handler.
- The Fastify page's own example lets any error with a status below 500 through, and then
  warns that a low status alone does not make the message safe. Matching on your own error
  class, as above, avoids the question.
- With a custom handler, the headers and status carried by the error object are not applied
  for you.
- The default handler does not see errors thrown in `onResponse`, the 404 path, or a stream
  that fails after the headers went out. Register `setNotFoundHandler` for the 404 body.
- Built-in error codes are exported: `import { errorCodes } from 'fastify'`. Useful ones to
  recognise are `FST_ERR_VALIDATION`, `FST_ERR_CTP_BODY_TOO_LARGE`,
  `FST_ERR_CTP_INVALID_MEDIA_TYPE`, `FST_ERR_NOT_FOUND` and `FST_ERR_HANDLER_TIMEOUT`.

## Logging

Logging is off until you ask for it: `Fastify({ logger: true })` or an options object for
Pino. Inside a handler use `request.log`, which carries the request id; elsewhere use
`app.log`.

```js
const app = Fastify({
  logger: {
    level: 'info',
    redact: ['req.headers.authorization', 'req.headers.cookie'],
  },
});
```

- `pino-pretty` is a development dependency, wired through `transport`. Production logs stay
  as JSON lines.
- The default serialisers log the request and only the status code of the response. Logging
  response headers can leak session cookies.
- The request body cannot be read in the request serialiser. If a body must be logged, do it
  in a `preHandler` hook, and redact it.
- `requestIdHeader` is off by default. When it is on, Fastify performs **no validation** on
  the incoming value, so a caller can put anything in your logs. Accept an inbound id only
  from your own proxy; otherwise let `genReqId` make one.
- A ready-made logger object goes in `loggerInstance`, not `logger`.

## Server options that matter

| Option | Default | What to do |
|---|---|---|
| `bodyLimit` | 1048576 bytes (1 MiB) | Lower it where bodies are small. |
| `trustProxy` | `false` | Set it to the proxy's address, a list, or a hop count. |
| `requestTimeout` | `0` (none) | The Fastify page says to set it when no reverse proxy sits in front. |
| `connectionTimeout` | `0` (none) | |
| `keepAliveTimeout` | 72000 ms | |
| `handlerTimeout` | read it on the Server page | When set, the request's signal is aborted at the deadline and a 503 is sent. |
| `return503OnClosing` | `true` | New requests on kept-alive sockets get 503 while the server closes. |
| `forceCloseConnections` | `'idle'` where supported | Idle kept-alive sockets are closed on `close()`. |
| `onProtoPoisoning`, `onConstructorPoisoning` | `'error'` | Leave them. They reject JSON bodies with `__proto__` and `constructor` keys. |
| `routerOptions.maxParamLength` | 100 | |
| `routerOptions.allowUnsafeRegex` | `false` | Leave it. |

`listen` takes an object: `await app.listen({ port: 3000, host: '0.0.0.0' })`. The default
host is `localhost`, which a container's health probe cannot reach; bind `0.0.0.0` inside a
container and only there.

## Closing

`await app.close()` stops accepting connections, runs the `preClose` hooks, waits for
requests in flight, then runs the `onClose` hooks (children before parents). Close database
pools in an `onClose` hook. WebSocket and event-stream connections have to be ended in
`preClose`, because the server will not close them for you.

```js
process.on('SIGTERM', async () => {
  setTimeout(() => process.exit(1), 10_000).unref();
  await app.close();
  process.exit(0);
});
```

The signal handler is ordinary Node.js and not from the Fastify pages; `close()` and its
order are.

## Deployment notes from the Fastify team

- Put a reverse proxy in front. The Fastify recommendations call exposing Node.js directly
  an anti-pattern.
- For the lowest latency give each instance two virtual CPUs; one is fine when throughput
  per CPU matters more.
- A second Fastify instance in the same process, on its own port, is a normal way to serve
  metrics or health checks away from public traffic.

## Not read for this skill

The option lists of `@fastify/helmet`, `@fastify/cors`, `@fastify/rate-limit`,
`@fastify/cookie`, `@fastify/jwt` and `@fastify/bearer-auth`; the Plugins, Decorators, Routes
and Reply reference pages. Read the plugin's own page before using an option.

## Sources

- https://fastify.dev/docs/latest/Reference/Encapsulation/
- https://fastify.dev/docs/latest/Reference/Lifecycle/
- https://fastify.dev/docs/latest/Reference/Hooks/
- https://fastify.dev/docs/latest/Reference/Validation-and-Serialization/
- https://fastify.dev/docs/latest/Reference/Type-Providers/
- https://fastify.dev/docs/latest/Reference/Errors/
- https://fastify.dev/docs/latest/Reference/Logging/
- https://fastify.dev/docs/latest/Reference/Server/
- https://fastify.dev/docs/latest/Guides/Recommendations/
- https://fastify.dev/docs/latest/Guides/Migration-Guide-V5/
