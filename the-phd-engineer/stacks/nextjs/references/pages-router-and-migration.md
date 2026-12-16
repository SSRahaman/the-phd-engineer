# Next.js — the Pages Router, static exports and moving to the App Router

This page is for keeping a `pages/` application healthy, for deciding whether a static export fits, and for moving routes to the App Router one at a time.

> **Re-read on 2026-12-16:** what version 16 removed that a Pages Router project is likely to
> use, the support window, and the fact that Proxy does not run in a static export.
> **Carried over from the earlier version of this skill and not re-read on that date:** the
> Pages Router model, its data fetching functions, API Routes, the static export limits and the
> migration steps. They describe long-standing behaviour. Check a detail against the official
> docs before you build on it.

The App Router is the default for new work. The Pages Router is still supported and still runs
many production applications, and both can live in one project.

## A Pages Router project is on the same release line

`pages/` is not a separate product. It ships in the same `next` package, so:

- **The patched releases apply to it.** A Pages Router application below 16.5.2 on the 16 line,
  or below 15.5.31 on the 15 line, is exposed to the December 2026 advisories that touch shared
  parts: the image optimizer, the build folder, and the request boundary. See
  [`security-advisories.md`](security-advisories.md).
- **Version 14 and below get no security releases.** A Pages Router application that stayed on
  an old major because "it still works" is the common case of an unsupported install. Say so
  first, before any other finding.
- **`middleware.ts` became `proxy.ts` in version 16** for both routers, and the vendor's position
  that it is not an authorization boundary covers both. Check access in `getServerSideProps` and
  in every API Route, not only at the edge of the application.

Version 16 also removed things an older Pages Router project often uses:

- **AMP.** Its APIs and configuration are gone.
- **`serverRuntimeConfig` and `publicRuntimeConfig`**, with `next/config`. Read environment
  variables instead.
- **`next lint`.** Run ESLint directly.
- **`next/legacy/image` and `images.domains`** are deprecated. Move to `next/image` and
  `images.remotePatterns`.

## The Pages Router model

Files in `pages/` map to URLs: `pages/about.tsx` is `/about`, and `pages/blog/[slug].tsx` is
`/blog/:slug`. `pages/_app.tsx` wraps every page (global CSS, providers). `pages/_document.tsx`
customizes the HTML shell. `<Head>` from `next/head` sets the title and meta tags per page.
Navigation uses `next/link` and `useRouter` from **`next/router`**, which is a different import
from the App Router's `next/navigation`. Mixing the two is a common migration bug.

## Data fetching functions

A page fetches through named exports on its module, not by awaiting inside components:

| Function | Runs | Use for |
|---|---|---|
| `getStaticProps` | At build time | Data known at build. Add `revalidate` to regenerate on a timer. |
| `getServerSideProps` | On every request | Per-request or per-user data. **This is where the access check goes.** |
| `getStaticPaths` | At build time | With a dynamic route, lists the paths to prerender. `fallback` controls the rest. |
| `getInitialProps` | Legacy | Avoid in new code. |

Everything a `get*Props` function returns as `props` is serialized into the page. Return the
fields the page shows, not the database row.

## API Routes

`pages/api/*` handlers take Node's `req` and `res`. You branch on `req.method`, read `req.body`
and write the status and headers yourself. **Each one is a public endpoint**: verify the
session, validate the input and check ownership inside it. The App Router equivalent is a Route
Handler, which uses the Web `Request` and `Response`.

## Static exports

`output: "export"` compiles the application to static HTML, CSS and JavaScript, for any static
host. Anything that needs a server at run time is unavailable:

- No API Routes, Route Handlers or Server Actions.
- No `getServerSideProps`, and no regeneration after the build.
- No `rewrites`, `redirects` or `headers` from the config.
- **No Proxy.** A static export has no request-time code, so nothing in `proxy.ts` runs. Do not
  ship an export believing a redirect or a header set there protects it.
- No image optimization with the default loader. Configure a custom loader or turn optimization
  off.

Behind your own web server, map clean URLs to the emitted `.html` files. Choose a static export
only when the site is truly static. Otherwise use `output: "standalone"`, which gives a small
self-hosted server and keeps the dynamic features.

## Moving to the App Router

`app/` and `pages/` work side by side, and that is the point: move **one route at a time**.
Never rewrite the whole application in one change.

1. Add `app/` next to `pages/` and create the root `app/layout.tsx`.
2. Move one route. A new page is a Server Component by default.
3. Keep working stateful UI as it is: put `'use client'` at the top of that component and import
   it into the new Server Component.
4. Translate the data fetching. `getServerSideProps` becomes an `await` in the Server Component.
   `getStaticProps` becomes an `await` with explicit caching. `getStaticPaths` becomes
   `generateStaticParams`.
5. **Move the access check with the data.** What `getServerSideProps` checked now has to be
   checked in the data access layer that the Server Component and its actions call. A check left
   behind in a layout or in Proxy is the bug this migration most often introduces. See
   [`proxy-and-request-boundary.md`](proxy-and-request-boundary.md).
6. Turn `next/head` usage into the `metadata` export or `generateMetadata`.
7. Replace `next/router` with `next/navigation` in the components you moved.
8. Run the route's tests, then delete the old file. A route that exists in both routers is a
   build error.

Upgrade the framework version separately from the router migration, with the codemods in
[`upgrading-to-16.md`](upgrading-to-16.md). Two large changes in one branch hide each other's
failures.

## Sources

- https://nextjs.org/docs/app/guides/upgrading/version-16
- https://nextjs.org/support-policy
- https://nextjs.org/docs/app/api-reference/file-conventions/proxy
- https://nextjs.org/blog/december-2026-security-release
