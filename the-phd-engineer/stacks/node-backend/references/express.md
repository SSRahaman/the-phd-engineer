# Express 5 — what changed from 4, and the settings a production service needs

This page covers Express 5: the changes from version 4 that break remembered code, how errors travel, where the error middleware goes, and the production settings the Express team documents.

## Which Express is this project on

Read `package.json`. Express 5 is the active line and what `npm install express` gives.
Express 4 receives only security patches and high-priority fixes until the end of 2027. The
syntax below is for 5; where a project is still on 4, write to 4 and do not mix the two.

To move a project from 4 to 5, the Express team publishes a codemod:

```sh
npx codemod@latest @expressjs/v5-migration-recipe
```

Run it on a clean branch, read the diff, then run the tests. It rewrites the mechanical
changes; the behaviour changes below still need a person.

## Path patterns

Express 5 uses a newer path matcher. These are the patterns that changed.

| You want | Express 4 | Express 5 |
|---|---|---|
| Match everything below a prefix | `/files/*` | `/files/*splat` (the wildcard must have a name) |
| Match the prefix itself as well | `/files/*` | `/files/{*splat}` |
| An optional part | `/:file.:ext?` | `/:file{.:ext}` |
| Several fixed alternatives | a regular expression inside the string | an array of paths |

The characters `( ) [ ] ? + !` are reserved; escape one with a backslash to match it
literally. Parameter names must be valid JavaScript identifiers. A wildcard parameter's value
is an array of path segments, and `req.params` has no prototype, so test for a key with
`Object.hasOwn(req.params, 'name')`.

## Removed and changed methods

These throw or misbehave in 5.

| Old | Use in 5 |
|---|---|
| `app.del()` | `app.delete()` |
| `req.param('id')` | `req.params.id`, `req.body.id` or `req.query.id`, by name |
| `res.json(obj, 200)` | `res.status(200).json(obj)` |
| `res.send(200)` | `res.sendStatus(200)` |
| `res.sendfile()` | `res.sendFile()` |
| `res.redirect('back')` | `res.redirect(req.get('Referrer') || '/')` |
| `req.acceptsCharset()` and its siblings | the plural forms, `req.acceptsCharsets()` |

Behaviour that changed without a rename:

- `req.body` is `undefined` when no body parser ran. Code that reads `req.body.name` without
  a parser now throws instead of reading from an empty object.
- `req.query` is a read-only getter and uses the simple query parser by default. Nested
  bracket syntax (`?a[b]=1`) is no longer turned into an object unless the app sets the
  extended parser. A repeated key still arrives as an array, so validate the type.
- `express.urlencoded()` defaults to `extended: false`.
- `req.host` keeps the port number.
- `res.status()` accepts only integers from 100 to 999 and throws for anything else.
- `res.clearCookie()` ignores `maxAge` and `expires`.
- `express.static()` ignores dotfiles by default. To serve `/.well-known`, mount it on its
  own with `dotfiles: 'allow'`.
- `app.listen()` passes a listen error (a port in use, for example) to its callback instead
  of throwing.
- The body parsers accept Brotli-compressed bodies.

## How errors travel

- A handler or middleware that **throws synchronously** is caught by Express.
- A handler or middleware that **returns a promise that rejects** calls `next(err)` for you.
  This is new in 5. An `async` handler needs no wrapper and no `try` and `catch` whose only
  job is to call `next`.
- A **callback API** inside a handler still needs you to pass the error on: `next(err)`.
- Code inside a **timer** runs outside the handler; catch there and call `next(err)`.
- A promise chain must be returned (or end in `.catch(next)`), or its rejection is lost.

```js
// Express 5: the rejection reaches the error middleware by itself
app.get('/users/:id', async (req, res) => {
  const user = await users.find(req.params.id);   // may reject
  if (!user) throw new NotFound('No such user');  // a known error, see below
  res.json(user);
});
```

## The error middleware

It has four parameters, and it is registered after every route and every other `app.use()`.

```js
// last, after all routes
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);          // let Express close the connection
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  logger.error({ err, path: req.path }, 'request failed');   // the full error goes to the log
  res.status(status).json({ error: status === 500 ? 'Internal error' : err.message });
});
```

Why each line is there:

- **`res.headersSent`.** Once the response has started, a new status cannot be sent. Passing
  the error to the default handler makes Express close the connection.
- **The status comes from a known error only.** The default Express handler takes
  `err.status` or `err.statusCode` from any error; a library error can carry one too. Map the
  errors your code raises on purpose and treat the rest as 500.
- **A 500 never shows `err.message`.** The Express performance page's short example sends
  `err.message` for every status; that is fine for a tutorial and leaks driver and file
  details in production.
- **An error middleware that neither responds nor calls `next` hangs the request.**

The default handler, used when you register none, writes the stack trace into the response
unless `NODE_ENV` is `production`. Do not rely on that variable as the only protection.

## Middleware order

Express runs middleware and routes in the order they were registered. A typical order:

1. `app.set('trust proxy', ...)` and `app.disable('x-powered-by')`
2. security headers (`helmet()`)
3. the request logger
4. body parsers with limits (`express.json({ limit: '100kb' })`)
5. CORS, sessions, CSRF where used
6. rate limits on the routes that need them
7. authentication on the protected prefix: `app.use('/admin', requireUser, adminRouter)`
8. the routes
9. the 404 handler
10. the error middleware

`next('route')` skips the remaining handlers of the current route.

## Production settings the Express team documents

- **Run behind a reverse proxy that terminates TLS**, and set `trust proxy` to the number of
  proxies in front or to their addresses.
- **Set `NODE_ENV=production`.** Express caches view templates and writes less detailed
  error messages.
- **Compress at the proxy** for a busy service; the `compression` middleware is the
  in-process alternative.
- **No synchronous functions after start-up.** `--trace-sync-io` in development prints a
  warning each time one runs.
- **Log with a structured logger.** The Express page names `pino` for application logs and
  `debug` for debugging, and points out that `console.log` can be synchronous.
- **Do not listen for `uncaughtException` to keep the process alive.** Let it exit and let
  the process manager restart it.
- **Use every core.** Run one worker per core with the cluster module or a process manager;
  workers share nothing, so sessions and counters live in a shared store such as Redis.
- **Stop work when the caller has gone.** On Node 26.7 and newer, `req.signal` aborts when
  the client disconnects; pass it to `fetch` and to database calls that accept a signal.

## Health checks and graceful shutdown

The Express page describes two checks a load balancer or Kubernetes uses: liveness (should
this container be restarted) and readiness (may it receive traffic). It gives no endpoint
code. A readiness route that is honest answers 503 once shutdown has begun.

```js
let closing = false;
app.get('/ready', (req, res) => res.sendStatus(closing ? 503 : 200));

const server = app.listen(port, (err) => {
  if (err) { console.error(err); process.exit(1); }
});

process.on('SIGTERM', () => {
  closing = true;
  server.close(async () => {          // stops accepting; calls back when requests finished
    await pool.end();                 // then release what the service holds: pools, locks
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();   // do not wait for ever
});
```

`server.close()` and the `SIGTERM` handler are as the Express page shows them. The `closing`
flag and the timer are additions here: the page says what a service should do (stop
accepting, finish, clean up, exit) and leaves the deadline to you. Choose a deadline shorter
than the one your platform gives before it kills the process.

## Not read for this skill

The `supertest`, `helmet`, `cors`, `compression` and `express-session` packages' own
documentation; the Express 5 API reference pages. Check them before relying on an option
this page does not show.

## Sources

- https://expressjs.com/en/guide/migrating-5/
- https://expressjs.com/en/blog/express-4-end-of-life/
- https://expressjs.com/en/guide/error-handling/
- https://expressjs.com/en/advanced/best-practice-performance/
- https://expressjs.com/en/advanced/best-practice-security/
- https://expressjs.com/en/advanced/healthcheck-graceful-shutdown/
