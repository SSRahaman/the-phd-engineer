---
checked: 2026-12-16
review-days: 45
packages:
  npm:express: 5.3.0
  npm:fastify: 5.12.10
  npm:@nestjs/core: 12.7.0
  npm:hono: 5.0.3
  npm:@hono/node-server: 2.1.13
  npm:@hono/zod-validator: 0.9.1
  npm:zod: 4.6.7
  npm:pino: 10.4.0
  npm:pino-http: 11.0.0
  npm:helmet: 9.0.0
  npm:@fastify/helmet: 13.2.1
  npm:cors: 2.8.6
  npm:@fastify/cors: 11.4.3
  npm:express-rate-limit: 8.7.6
  npm:@fastify/rate-limit: 11.3.0
  npm:supertest: 7.3.2
  npm:vitest: 5.1.2
  npm:@types/node: 26.6.12
runtimes:
  node: 22.12 or newer covers all four frameworks; lines 22, 24 and 26 are LTS
  typescript: 6 is the version the NestJS 12 upgrade command moves a project to
docs:
  - https://expressjs.com/en/guide/migrating-5/
  - https://fastify.dev/docs/latest/Guides/Migration-Guide-V5/
  - https://docs.nestjs.com/migration-guide
  - https://hono.dev/docs/guides/migrating-to-v5
  - https://nodejs.org/en/about/previous-releases
---
# Node.js back-ends — current versions, supported lines and what each major changed

This page lists the versions read from the npm registry on the check date, which Node.js lines each framework runs on, what the newest major of each framework removed, and how to check again.

> **Checked 2026-12-16.** Before you rely on a version, default or API below, check the registry
> and the framework's own migration guide, linked at the end. Past 45 days, or when the project
> pins another major, treat this file as a lead, not a fact.

## Versions on the check date

Read with `npm view <package> version dist-tags` on 2026-12-16. Nothing was installed.

| Package | Version | Notes |
|---|---|---|
| `express` | 5.3.0 | The `latest-4` tag is 4.22.3. The 5.x line is the active one and the npm default. |
| `fastify` | 5.12.10 | The `next` tag is a 6.0.0 alpha. The documentation read for this skill was at 5.12.9. |
| `@nestjs/core` | 12.7.0 | The `legacy` tag is 11.2.13. |
| `hono` | 5.0.3 | The `latest-4` tag is 4.13.27. |
| `@hono/node-server` | 2.1.13 | The adapter that runs Hono on Node.js. |
| `@hono/zod-validator` | 0.9.1 | |
| `zod` | 4.6.7 | Only the error-formatting page was read for this skill. |
| `pino` / `pino-http` | 10.4.0 / 11.0.0 | Fastify's logger is Pino. Pino's own documentation was not read. |
| `helmet` / `@fastify/helmet` | 9.0.0 / 13.2.1 | The header list in this skill comes from the Express security page, not from Helmet's documentation. |
| `cors` / `@fastify/cors` | 2.8.6 / 11.4.3 | Options not read. |
| `express-rate-limit` / `@fastify/rate-limit` | 8.7.6 / 11.3.0 | The first was read on its registry page; the second was not read. |
| `supertest` | 7.3.2 | Its own documentation was not read; the Fastify and NestJS testing pages show how they use it. |
| `vitest` | 5.1.2 | The Hono and NestJS documentation write their test examples with it. |
| `@types/node` | 26.6.12 | |

## Node.js lines

From the Node.js "previous releases" page on the check date:

| Line | State | Newest release seen |
|---|---|---|
| 27 | Alpha (first alpha 29 October 2026) | 27.0.0-alpha |
| 26 "Lithium" | LTS, shown as the latest LTS | 26.15.0 |
| 24 "Krypton" | LTS | 24.24.0 |
| 22 "Jod" | LTS | 22.24.0 |
| 25, 23, 20, 18 and older | End of life | 20 ended at 20.20.2 |

The page marks each of 22, 24 and 26 only as "LTS"; it does not say on that table which is
in active support and which is in maintenance. It does say that production services should
run an LTS line, and that from Node 27 there is one major a year and every major becomes LTS.

What each framework needs:

| Framework | Node.js it needs | Where it was read |
|---|---|---|
| Express 5 | 18 or newer | Express migration guide |
| Fastify 5 | 20 or newer. The Fastify LTS table lists 20 and 22 for the 5.x line and names no newer line. | Fastify v5 migration guide and LTS page |
| NestJS 12 | 20.19 or newer, or 22.12 or newer, to run an app. Its command-line tool needs 22.22.3, 24.15 or 26 and newer. | NestJS migration guide |
| Hono 5 | 22.12 or newer | Hono v5 migration guide |

Node 20 is past its end of life, so a new service starts on 22, 24 or 26 whatever the
framework's own floor is. Hono's "getting started on Node.js" page still lists Node 18 and 20;
the v5 migration guide and the registry's `engines` field say 22.12, and those two win.

## Support windows

- **Express 4** is in maintenance until 31 December 2027 (security patches and high-priority
  fixes only) and at end of life from 1 January 2028, by the Express team's post of
  11 December 2026. A service still on 4 should plan the move to 5.
- **Fastify 4** left long-term support on 30 June 2025. Fastify's policy: each major is
  supported for at least six months from its release, and gets security updates for six more
  months after the next major ships. The end date for 5 was "TBD" on the check date.
- NestJS and Hono support dates were not read.

## What the newest major changed

Short lists of the changes most likely to break remembered code. Each framework's reference
file has the detail.

**Express 5** (from 4)

- A rejected promise from a handler or middleware goes to the error middleware by itself.
- Path patterns: a wildcard must be named (`/*splat`); the optional marker `?` is gone, use
  braces (`/:file{.:ext}`); regular-expression characters in a path string are not supported.
- Removed: `app.del()`, `req.param(name)`, `res.json(obj, status)`, `res.send(status)`,
  `res.sendfile()`, `res.redirect('back')`.
- `req.body` is `undefined` when no parser ran (it was `{}`); `req.query` is read-only and
  uses the simple parser by default; `express.urlencoded` defaults to `extended: false`.
- `express.static` ignores dotfiles by default, so `/.well-known` needs its own mount.
- A codemod exists: `npx codemod@latest @expressjs/v5-migration-recipe`.

**Fastify 5** (from 4)

- Route schemas must be full JSON schemas (`type: 'object'`, `properties`); the shorthand is
  gone.
- `listen` takes an options object only. A custom logger goes in `loggerInstance`.
- `request.routeOptions` replaces the older route accessors; `request.connection` is gone,
  use `request.socket`.
- `decorateRequest` and `decorateReply` no longer accept an object or array as the initial
  value.
- A plugin is either `async` or takes `done`, never both.

**NestJS 12** (from 11)

- Every core package ships as ES modules. A CommonJS project keeps working because Node can
  `require` an ES module; moving the project itself to ES modules is optional.
- `nest upgrade` (with `--dry-run` to preview) moves the packages and applies the mechanical
  changes.
- Standard Schema support: `StandardSchemaValidationPipe` and a `schema` option on `@Body()`,
  `@Query()` and `@Param()`.
- New projects get Vitest for an ES-module project and Jest for a CommonJS one.
- Terminus health indicators use `HealthIndicatorService`; `HealthIndicator` and
  `HealthCheckError` are removed.
- Lifecycle hooks run by module level, which can change the order an app relied on.

**Hono 5** (from 4)

- ES modules only.
- Runtime adapters moved to their own packages: `@hono/cloudflare-workers`, `@hono/bun`,
  `@hono/deno`, `@hono/aws-lambda`, `@hono/vercel` and others. `hono/adapter` stays.
- `c.req.json()` returns `unknown`. `c.json(undefined)` throws.
- A thrown value that is not an `Error` reaches `onError` wrapped in one, with the original
  in `cause`.
- Signed cookies now include the cookie name in the signature, so cookies signed by version 4
  do not verify; treat them as missing and set them again.
- Removed: `app.mount()` (use `mount` from `hono/mount`), `app.fire()`, `c.req.routePath`.

## How to check again

1. Run `npm view express fastify @nestjs/core hono version dist-tags` and compare with the
   table above. No install is needed.
2. Open the four migration guides and the Node.js releases page listed under Sources.
3. Compare the project's `package.json` and its `engines` field with what you found.
4. If a major differs from this file, read that framework's migration guide before using any
   API named in this skill, and note in the log that this file was out of date.

## Sources

- https://expressjs.com/en/guide/migrating-5/
- https://expressjs.com/en/blog/express-4-end-of-life/
- https://fastify.dev/docs/latest/Guides/Migration-Guide-V5/
- https://fastify.dev/docs/latest/Reference/LTS/
- https://docs.nestjs.com/migration-guide
- https://hono.dev/docs/guides/migrating-to-v5
- https://hono.dev/docs/getting-started/nodejs
- https://nodejs.org/en/about/previous-releases
- https://npmjs.com/package/express-rate-limit
