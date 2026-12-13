# Pages Router (legacy), static exports & migration

The App Router is the modern default, but the **Pages Router** (`pages/`) is fully
supported and still runs vast production codebases. Read this when maintaining a
Pages Router app, doing a static export, or migrating to the App Router.

## Table of contents

- [Pages Router model](#pages-model)
- [Data fetching functions](#data-fetching)
- [API Routes](#api-routes)
- [Static exports (`output: 'export'`)](#static-exports)
- [Migrating to the App Router](#migration)
- [Official docs](#official-docs)

<a id="pages-model"></a>
## Pages Router model

Files in `pages/` map directly to URLs (`pages/about.tsx` → `/about`,
`pages/blog/[slug].tsx` → `/blog/:slug`). Cross-cutting concerns live in
`pages/_app.tsx` (wraps every page — global CSS, providers) and `pages/_document.tsx`
(customizes the HTML shell). `<Head>` from `next/head` sets per-page `<title>`/meta.
Navigation uses `next/link` and the `useRouter` from **`next/router`** (note: a
different import than App Router's `next/navigation`).

<a id="data-fetching"></a>
## Data fetching functions

The Pages Router fetches data through named exports on the page module, not by
awaiting inside components:

| Function | Runs | Use for |
|---|---|---|
| `getStaticProps` | Build time (SSG) | Data known at build; embeds results into static HTML. Add `revalidate` for ISR. |
| `getServerSideProps` | Every request (SSR) | Per-request/personalized data that a CDN can't cache. |
| `getStaticPaths` | Build time | With a dynamic route, enumerates which paths to prerender (from a DB/CMS). Pair with `fallback` for on-demand generation. |
| `getInitialProps` | Legacy | Older combined SSR/CSR fetch; avoid in new code. |

The App Router replaces all of these with `async` Server Components +
`generateStaticParams` + the caching directives — that's the biggest conceptual
shift when migrating.

<a id="api-routes"></a>
## API Routes (`pages/api/`)

Pages Router backends are `pages/api/*` handlers taking Node's `req`
(`http.IncomingMessage`) and `res` (`http.ServerResponse`) — Express-like. You
manually parse `req.body`, set status/headers on `res`, and handle methods with
`if (req.method === ...)`. They're same-origin by default (no CORS headers unless
you add them). The App Router equivalent is Route Handlers (`route.ts`) using Web
`Request`/`Response` — see the rendering/data reference.

<a id="static-exports"></a>
## Static exports (`output: 'export'`)

Setting `output: 'export'` in `next.config` compiles the whole app to static
HTML/CSS/JS — no Node server needed, hostable on Nginx, S3, GitHub Pages, any
static host. The trade-off is that **anything needing a runtime is disabled**:

- No API Routes / Route Handlers, no Server Actions.
- No `getServerSideProps` (SSR), no ISR / on-demand revalidation.
- No dynamic `rewrites`/`redirects`/`headers` from config.
- No Image Optimization with the default loader (configure a custom/unoptimized
  loader).

When hosting the export behind Nginx, configure `try_files` / `location` blocks to
map clean URLs to the emitted `.html` files (e.g. `/blog/post-1` →
`/blog/post-1.html`) so routing resolves without trailing-slash surprises. Choose
static export only when the app is genuinely static; otherwise use `output:
'standalone'` for a small self-hosted Node server that keeps dynamic features.

<a id="migration"></a>
## Migrating to the App Router

**`app/` and `pages/` coexist in the same project** — this is the whole point.
Migrate **incrementally, route by route**, never in a single big-bang rewrite (the
risk profile of an all-at-once conversion is what the framework explicitly steers
you away from).

Recommended approach:
1. Add an `app/` directory alongside `pages/`. Create the root `app/layout.tsx`.
2. Move one route at a time. New pages are Server Components by default.
3. For existing stateful React (hooks, effects, event handlers), wrap it in a
   `'use client'` component and **import that leaf into a new Server Component** in
   `app/`. This preserves working UI while moving the route into the new router.
4. Translate data fetching: `getServerSideProps` → `await` in the Server Component
   (dynamic); `getStaticProps` → `await` with caching / `generateStaticParams`;
   `getStaticPaths` → `generateStaticParams`.
5. Convert `next/head` metadata to the `metadata` export / `generateMetadata`.
6. Swap `next/router` for `next/navigation` in migrated client components.
7. Use the official **codemods** (`npx @next/codemod`) to automate mechanical parts
   of version upgrades and migration.

Migrating from Create React App or Vite follows the same spirit — the dedicated
guides below cover those entry points.

<a id="official-docs"></a>
## Official docs

Pages Router main index: https://nextjs.org/docs/pages
Routing: https://nextjs.org/docs/pages/building-your-application/routing
Pages and Layouts: https://nextjs.org/docs/pages/building-your-application/routing/pages-and-layouts
Dynamic Routes: https://nextjs.org/docs/pages/building-your-application/routing/dynamic-routes
Custom App: https://nextjs.org/docs/pages/building-your-application/routing/custom-app
Custom Document: https://nextjs.org/docs/pages/building-your-application/routing/custom-document
API Routes: https://nextjs.org/docs/pages/building-your-application/routing/api-routes
Rendering (SSR/SSG/CSR): https://nextjs.org/docs/pages/building-your-application/rendering
Data Fetching: https://nextjs.org/docs/pages/building-your-application/data-fetching
getStaticProps: https://nextjs.org/docs/pages/building-your-application/data-fetching/get-static-props
getStaticPaths: https://nextjs.org/docs/pages/building-your-application/data-fetching/get-static-paths
getServerSideProps: https://nextjs.org/docs/pages/building-your-application/data-fetching/get-server-side-props
getInitialProps: https://nextjs.org/docs/pages/api-reference/functions/get-initial-props
Head component: https://nextjs.org/docs/pages/api-reference/components/head
Static Exports: https://nextjs.org/docs/pages/guides/static-exports
Upgrading: https://nextjs.org/docs/app/getting-started/upgrading
Migrating: https://nextjs.org/docs/app/guides/migrating
App Router Migration: https://nextjs.org/docs/app/guides/migrating/app-router-migration
From Create React App: https://nextjs.org/docs/app/guides/migrating/from-create-react-app
From Vite: https://nextjs.org/docs/app/guides/migrating/from-vite
Single-Page Applications: https://nextjs.org/docs/app/guides/single-page-applications
Codemods: https://nextjs.org/docs/app/guides/upgrading/codemods
Version 15 Upgrade: https://nextjs.org/docs/app/guides/upgrading/version-15
Version 16 Upgrade: https://nextjs.org/docs/app/guides/upgrading/version-16
