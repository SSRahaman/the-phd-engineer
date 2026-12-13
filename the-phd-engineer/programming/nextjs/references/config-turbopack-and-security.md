# Configuration, Turbopack, data security & debugging

## Table of contents

- [next.config.js — the source of truth](#next-config)
- [Turbopack](#turbopack)
- [Environment variables](#env)
- [Data security: the DAL and Taint APIs](#data-security)
- [Content Security Policy](#csp)
- [Debugging Node & Edge](#debugging)
- [Testing](#testing)
- [Official docs](#official-docs)

<a id="next-config"></a>
## next.config.js — the source of truth

`next.config.js`/`next.config.ts` governs build behavior, routing, and security
headers. The options you'll reach for most:

| Option | Purpose |
|---|---|
| `headers` | Inject HTTP response headers — the place to add `Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-DNS-Prefetch-Control`. |
| `redirects` / `rewrites` | Declarative redirects and internal path rewrites (proxying, multi-zone, i18n). |
| `images` | `remotePatterns` (whitelist remote image hosts — a security boundary), formats, device sizes, custom loader. |
| `output` | `'standalone'` for a minimal self-hosted server bundle; `'export'` for a fully static site (see the migration reference for its limits). |
| `cacheComponents` | Turn on the `'use cache'` / Cache Components model. |
| `cacheLife` | Define custom cache-lifetime profiles used by `cacheLife()`. |
| `optimizePackageImports` | Tree-shake large barrel-file libraries (icon sets, UI kits) so you don't ship the whole package. |
| `serverExternalPackages` | Keep specific packages out of the server bundle (native deps). |
| `turbopack` | Turbopack `resolveAlias`, custom extensions. |
| `experimental` | Bleeding-edge flags (`nextScriptWorkers`, build-cache flags, etc.). |
| `typedRoutes` | Type-checked `<Link href>` and router calls. |
| `reactStrictMode` / `reactCompiler` | React strictness and the React Compiler. |

**Security headers belong here**, applied centrally, rather than being repeated in
handlers. The `Permissions-Policy` header locks down browser features (camera,
mic, geolocation); `Strict-Transport-Security` enforces HTTPS.

<a id="turbopack"></a>
## Turbopack

Turbopack is the Rust-based bundler, now the default dev/build compiler. Why it's
fast: a **unified module graph** across client/server/edge (no stitching separate
compilers), **lazy bundling** in dev (only compiles the modules the current route
needs, so startup and memory stay low), and **function-level incremental caching**
so a hot-module-replacement cycle never redoes prior work.

- Configure via the `turbopack` key (`resolveAlias`, `resolveExtensions`).
- If a legacy Webpack loader/plugin is incompatible, fall back with the `--webpack`
  CLI flag. Prefer fixing forward — Webpack is the legacy path now.

<a id="env"></a>
## Environment variables — the client/server line

The single most important env rule in Next: **only variables prefixed
`NEXT_PUBLIC_` are exposed to the browser**, and they are **inlined into the
client bundle at build time**. Everything else stays server-only.

- **Never put a secret in a `NEXT_PUBLIC_` variable.** It ships to every visitor.
- Server-only secrets (DB URLs, API keys) are read in Server Components, Route
  Handlers, Server Actions, and the DAL — never in Client Components.
- Because `NEXT_PUBLIC_` values are baked at build time, changing one requires a
  rebuild, not just a restart.

<a id="data-security"></a>
## Data security: the Data Access Layer and Taint APIs

Server Components run in a privileged environment, so the danger isn't SQL from
the client — it's **accidentally serializing sensitive server data across the
boundary into a Client Component's props**, where it lands in the HTML/JS payload.

**Data Access Layer (DAL).** Centralize all database/API access and auth checks in
a dedicated module (e.g. `lib/dal.ts`), marked with the `server-only` package so
importing it into client code fails the build. Benefits: auth/authorization checks
live in one place, DB credentials never risk being imported client-side, and the
functions there return **only the fields the UI needs** (a DTO) rather than whole
rows. "Return the shape the view needs, not the row" is the core habit — it means
password hashes and internal IDs never leave the server because you never selected
them into the returned object.

**React Taint APIs** (defense in depth, enable with the `taint` config):
- `experimental_taintObjectReference(msg, obj)` — marks a whole object (e.g. a
  full user record) as never-pass-to-client.
- `experimental_taintUniqueValue(msg, lifetime, value)` — marks a specific string
  (a token, a password) as never-pass-to-client.

If tainted data is passed as a prop to a Client Component, Next **throws and halts
the build/render** before it can cross the network boundary. Taint is a safety net
under the DAL discipline, not a replacement for it — don't rely on it alone.

<a id="csp"></a>
## Content Security Policy

Set CSP via the `headers` config for a static policy, or generate a **per-request
nonce in middleware** for a strict `script-src 'nonce-…'` policy and read it in
your components. A strong CSP is one of the highest-leverage protections against
XSS. See the CSP guide for the nonce pattern.

<a id="debugging"></a>
## Debugging Node & Edge

- **Client logic**: standard breakpoints in Chrome/Firefox DevTools.
- **Server (Node/Edge)**: launch with an inspector —
  `NODE_OPTIONS='--inspect' next dev` (or `--inspect-brk` to pause at startup) —
  then attach Chrome's remote target inspector or `about:debugging` in Firefox.
  Sourcemaps map execution back to your original TypeScript (paths typically
  prefixed `webpack://{app-name}/./`). VS Code's JS debugger attaches the same way.
- Next also ships an **MCP server** (`next dev` MCP) so AI coding agents can read
  the live app state (routes, build info) during development.

<a id="testing"></a>
## Testing

- **Unit/component**: Vitest or Jest with React Testing Library. Async Server
  Components have limited support in some unit runners — test their logic
  functions directly and cover the rendered result with E2E.
- **E2E**: Playwright or Cypress. Remember the preserved-UI-state caveat from the
  routing reference — assert on **visibility**, not mere DOM presence, since
  inactive-but-preserved elements can still be in the DOM.

<a id="official-docs"></a>
## Official docs

Configuration: https://nextjs.org/docs/app/api-reference/config
next.config.js: https://nextjs.org/docs/app/api-reference/config/next-config-js
headers: https://nextjs.org/docs/app/api-reference/config/next-config-js/headers
redirects: https://nextjs.org/docs/app/api-reference/config/next-config-js/redirects
rewrites: https://nextjs.org/docs/app/api-reference/config/next-config-js/rewrites
images: https://nextjs.org/docs/app/api-reference/config/next-config-js/images
output: https://nextjs.org/docs/app/api-reference/config/next-config-js/output
cacheComponents: https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheComponents
cacheLife: https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheLife
optimizePackageImports: https://nextjs.org/docs/app/api-reference/config/next-config-js/optimizePackageImports
serverExternalPackages: https://nextjs.org/docs/app/api-reference/config/next-config-js/serverExternalPackages
taint: https://nextjs.org/docs/app/api-reference/config/next-config-js/taint
turbopack: https://nextjs.org/docs/app/api-reference/config/next-config-js/turbopack
typedRoutes: https://nextjs.org/docs/app/api-reference/config/next-config-js/typedRoutes
reactCompiler: https://nextjs.org/docs/app/api-reference/config/next-config-js/reactCompiler
staleTimes: https://nextjs.org/docs/app/api-reference/config/next-config-js/staleTimes
Turbopack: https://nextjs.org/docs/app/api-reference/turbopack
Fast Refresh: https://nextjs.org/docs/architecture/fast-refresh
Next.js Compiler: https://nextjs.org/docs/architecture/nextjs-compiler
Environment Variables: https://nextjs.org/docs/app/guides/environment-variables
Data Security: https://nextjs.org/docs/app/guides/data-security
Authentication: https://nextjs.org/docs/app/guides/authentication
Content Security Policy: https://nextjs.org/docs/app/guides/content-security-policy
Debugging: https://nextjs.org/docs/app/guides/debugging
Next.js MCP Server: https://nextjs.org/docs/app/guides/mcp
AI Coding Agents: https://nextjs.org/docs/app/guides/ai-agents
Instrumentation: https://nextjs.org/docs/app/guides/instrumentation
OpenTelemetry: https://nextjs.org/docs/app/guides/open-telemetry
Testing: https://nextjs.org/docs/app/guides/testing
Vitest: https://nextjs.org/docs/app/guides/testing/vitest
Jest: https://nextjs.org/docs/app/guides/testing/jest
Playwright: https://nextjs.org/docs/app/guides/testing/playwright
Cypress: https://nextjs.org/docs/app/guides/testing/cypress
Production Checklist: https://nextjs.org/docs/app/guides/production-checklist
Self-Hosting: https://nextjs.org/docs/app/guides/self-hosting
TypeScript: https://nextjs.org/docs/app/api-reference/config/typescript
ESLint: https://nextjs.org/docs/app/api-reference/config/eslint
next CLI: https://nextjs.org/docs/app/api-reference/cli/next
create-next-app: https://nextjs.org/docs/app/api-reference/cli/create-next-app
