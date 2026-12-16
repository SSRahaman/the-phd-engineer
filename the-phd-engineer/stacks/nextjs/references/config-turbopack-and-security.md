# Next.js — configuration, Turbopack, environment variables, security headers and debugging

This page covers the `next.config` options you reach for most, what the move to Turbopack means for a build, the line between server and browser environment variables, Content Security Policy, and testing.

> **Re-read on 2026-12-16:** Turbopack as the default bundler, the options version 16 removed,
> the `distDir` rule, `experimental.serverActions`, Content Security Policy with a nonce, and
> the experimental options of 16.5.
> **Carried over from the earlier version of this skill and not re-read on that date:** the
> general options table, the environment variable rules, debugging and the unit testing notes.
> Check a detail against the official docs before you build on it.

## `next.config`: the options that matter

`next.config.ts` governs the build, routing and response headers.

| Option | Purpose |
|---|---|
| `headers` | Response headers set in one place: `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and a Content Security Policy that needs no nonce. |
| `redirects`, `rewrites` | Declared redirects and internal rewrites. |
| `images` | `remotePatterns`, `localPatterns`, `qualities` and the rest. See [`optimization-metadata-and-seo.md`](optimization-metadata-and-seo.md). |
| `output` | `"standalone"` for a small self-hosted server bundle. `"export"` for a fully static site. |
| `distDir` | Where the build goes. **Never inside `public/` or any folder that is served as static files.** |
| `cacheComponents`, `partialPrefetching` | Turn on Cache Components. Set both. See [`rendering-data-and-caching.md`](rendering-data-and-caching.md). |
| `cacheLife` | Your own cache lifetime profiles. |
| `turbopack` | Turbopack settings, at the top level of the config. |
| `serverExternalPackages` | Keep a package out of the server bundle, for a native dependency. |
| `typedRoutes` | Type-checked `href` values. |
| `experimental.serverActions` | `allowedOrigins` and `bodySizeLimit` for Server Actions. See [`server-actions-security.md`](server-actions-security.md). |

**The `distDir` rule comes from an advisory.** One of the December 2026 advisories is a build
folder that overlaps a served static root: the server's own build output, source maps and
manifests included, becomes downloadable. It is fixed in 16.5.2 and 15.5.31, and the rule holds
on any version. If the folder comes from an environment variable, check the value at config time
and stop the build when it points inside a served folder.

**Removed in version 16.** These fail or are ignored, so delete them when you upgrade:

- `serverRuntimeConfig` and `publicRuntimeConfig`. Read environment variables instead. To read
  one at request time in a prerendered route, call `await connection()` first.
- The `eslint` option, with `next lint`. `next build` no longer runs a linter. Run ESLint as its
  own script, with a flat config.
- The older Partial Prerendering flags. `cacheComponents` replaced them.
- AMP options.

**Experimental in 16.5.** `experimental.requestInsights`, `experimental.goRoutes` and
`experimental.imgOptSafeMode` arrived in 16.5. An experimental option can change or go in any
release. Read the release post, and say in the log that the project depends on one.

## Turbopack

Turbopack is the default bundler for `next dev` and `next build` in version 16.

- **A `webpack` function in the config makes `next build` fail.** Either move what it did to
  Turbopack settings, or build with `next build --webpack` while you migrate. Say which you
  chose: `--webpack` is the way out, not the place to stay.
- Settings live under the top-level `turbopack` key. `turbopack.resolveAlias` replaces a webpack
  alias.
- A Sass import that starts with `~` does not resolve. Write the package name without it.
- `next dev` writes to `.next/dev`, so a dev server and a build no longer overwrite each other.
  A script or an ignore rule that names `.next` paths may need the new folder.
- Since 16.5 the on-disk cache cleans itself up, and `next build --analyze` reports what is in
  the bundles.
- A package that only works through a webpack loader or plugin is a reason to check for a
  Turbopack equivalent before the upgrade, not after the build fails.

## Environment variables: the server and browser line

- **Only a variable whose name starts with `NEXT_PUBLIC_` reaches the browser**, and its value is
  written into the client bundle at build time. Everything else stays on the server.
- **Never put a secret in a `NEXT_PUBLIC_` variable.** It ships to every visitor, and it stays in
  old bundles after you rotate it.
- Because the value is fixed at build time, changing a `NEXT_PUBLIC_` variable needs a rebuild.
- Read server secrets in Server Components, Route Handlers, Server Actions and the data access
  layer. Mark those modules with `import "server-only"`.
- Self-hosting on more than one instance: set `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` so every
  instance can read what another encrypted. See
  [`server-actions-security.md`](server-actions-security.md).

## Content Security Policy

A strict policy is one of the strongest protections against cross-site scripting. There are two
ways to set one, and they have different costs.

**With a nonce, in `proxy.ts`.** Generate a fresh nonce per request, put the policy on the
request headers (so Next.js can read the nonce and add it to its own scripts) and on the
response:

```ts
// proxy.ts
import { NextResponse, type NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}
```

- Read the nonce in a Server Component with `(await headers()).get("x-nonce")` and pass it to
  `<Script nonce={nonce}>`.
- `'unsafe-eval'` is for development only. React uses `eval` there for debugging.
- Give the proxy a matcher that skips static files and prefetch requests. The matcher is in
  [`proxy-and-request-boundary.md`](proxy-and-request-boundary.md).
- **The cost: a nonce needs dynamic rendering.** Every page under the policy renders per request
  (`await connection()`), so static optimization, ISR and CDN caching of the HTML are off, and
  **a nonce-based policy is incompatible with Partial Prerendering**. Decide this with the
  owner. It is a performance decision as much as a security one.

**Without a nonce, in `headers()`.** Set the policy in `next.config.ts`. Pages stay static, and
the policy has to allow `'unsafe-inline'` for scripts, which is much weaker.

**Subresource Integrity (experimental).** `experimental.sri.algorithm` (`"sha256"`, `"sha384"` or
`"sha512"`) adds hashes at build time, keeps static generation, and works in the App Router
only. Turbopack support came in 16.2. It is experimental: read the CSP guide before you depend
on it.

A WebAssembly module needs `'wasm-unsafe-eval'` in `script-src`.

## Debugging

These notes are carried over and were not re-read on the check date.

- Client code: the browser's developer tools.
- Server code: start with an inspector, `NODE_OPTIONS='--inspect' next dev`, and attach the
  browser's remote inspector or the editor's JavaScript debugger. `--inspect-brk` pauses at
  start.
- Next.js exposes development information to coding agents through an MCP server. Read the
  official guide for how to connect to it before you tell someone it is available in their
  version.

## Testing

- **Unit and component:** Vitest or Jest with React Testing Library. Support for async Server
  Components in unit runners is limited, so test the functions they call directly and cover the
  rendered page end to end.
- **End to end:** Playwright or Cypress. With Cache Components a page the user left can stay
  mounted and hidden, so assert on visibility, not on presence in the document.
- **Proxy:** test the matcher with `unstable_doesMiddlewareMatch` from
  `next/experimental/testing/server`. See [`proxy-and-request-boundary.md`](proxy-and-request-boundary.md).
- **Every protection once:** send a Server Action a request without a session, and with another
  user's id. A test that only walks the signed-in path proves nothing about the check.

## Sources

- https://nextjs.org/docs/app/guides/upgrading/version-16
- https://nextjs.org/docs/app/guides/content-security-policy
- https://nextjs.org/docs/app/guides/data-security
- https://nextjs.org/docs/app/api-reference/config/next-config-js/serverActions
- https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheComponents
- https://nextjs.org/docs/app/api-reference/file-conventions/proxy
- https://nextjs.org/blog/next-16-5
- https://nextjs.org/blog/december-2026-security-release
