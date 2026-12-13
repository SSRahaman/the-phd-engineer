---
name: nextjs
description: >-
  Use this when building, reviewing, or debugging a Next.js application —
  especially anything on the modern App Router (the `app/` directory, React
  Server Components, `'use client'`/`'use server'`, layouts/pages, route
  handlers, Server Actions, `use cache`/`cacheLife`/`cacheTag`, Partial
  Prerendering, `next/image`/`next/font`/`next/script`, `generateMetadata`,
  `sitemap.ts`, `next.config.js`, Turbopack). Trigger it whenever the user
  mentions Next.js, an `app/` or `pages/` router, Server vs Client Components,
  data fetching/caching/revalidation in Next, Server Actions, Route Handlers,
  Next.js SEO/metadata/sitemaps, Next config or Turbopack, or migrating a
  React/Vite/CRA/Pages-Router app to the App Router — even if they don't say
  "best practices". Prefer this skill over improvising from memory, because
  Next's caching and Server/Client model changed substantially and getting the
  mental model wrong produces subtle data-leak and stale-cache bugs.
---

# Next.js (App Router) — production mental models & best practices

Use this when writing, reviewing, or fixing a Next.js app. The goal is code that
is **correct about the Server/Client boundary**, **correct about caching**, and
**secure by default** — the three areas where Next.js differs most from a plain
React SPA and where the expensive bugs live.

This skill targets the **modern App Router** (React Server Components, the `app/`
directory) as the default. The **Pages Router** (`pages/`, `getServerSideProps`,
API Routes) is still supported and is covered for maintenance and migration in
[references/pages-router-and-migration.md](references/pages-router-and-migration.md).

Version note: the Cache Components model (`cacheComponents: true`, `'use cache'`,
`cacheLife`, `cacheTag`) is the current direction. Older codebases use the
implicit `fetch`-based cache and `unstable_cache`. Detect which one the project
uses before making caching changes — the rules differ and mixing them is a
common source of confusion.

## The mental models that prevent the expensive bugs

**1. Server Components are the default; `'use client'` is a boundary, not a
label.** Every component under `app/` runs on the server unless a file (or a file
it's imported from) starts with `'use client'`. That directive marks an *entry
point* to the client bundle: the component and **everything it imports** ship to
the browser and hydrate. So the goal is to keep `'use client'` at the *leaves* of
the tree — the small interactive pieces (a search box, a toggle) — and let the
data-fetching, layout, and composition stay on the server. Pushing `'use client'`
up to a page root drags the whole subtree into the browser, inflating the bundle
and forcing you to fetch data over the network instead of directly.

**2. The server can hand rendered Server Components to client components as
`children`.** You don't convert a subtree to client just because one node needs
interactivity. A Client Component can accept Server Components through props
(`children` or any slot). This "donut" pattern — client shell, server filling —
is how you keep interactivity local without clientizing the data layer.

**3. Data is fetched where it's used, and identical fetches dedupe
automatically.** Fetch at the top of the component that needs the data, in
parallel where you can (`Promise.all`). Next memoizes identical `fetch` requests
within a single render pass, so calling the same endpoint from three nested
components hits the network once. This removes the old reason to prop-drill or add
a global store *just to deduplicate requests*. Don't reintroduce that complexity.

**4. Dynamic request APIs make a boundary dynamic — and that must be
intentional.** Reading `cookies()`, `headers()`, `searchParams`, `draftMode()`,
or `connection()` ties rendering to the individual request, so that subtree can't
be cached/prerendered. That's fine when you *want* per-user output — but if it
happens inside a `layout` or high in the tree, it blocks the whole route (and
skips the `loading.js` fallback). With Cache Components enabled, Next turns this
into a **build-time error** and makes you wrap the dynamic part in `<Suspense>` so
the static shell can stream first. Treat that error as the framework teaching you
where the static/dynamic seam belongs, not as an obstacle.

**5. Caching is opt-in and tag-driven; invalidate by tag, not by nuking the
route.** Mark a function/component cacheable with `'use cache'`; its arguments and
closed-over values form the cache key automatically. Give it a lifetime with
`cacheLife('hours')` and a label with `cacheTag('user-123')`, then purge exactly
that entry from a mutation with `revalidateTag('user-123')`. Targeted
invalidation keeps the rest of the site warm. See
[references/rendering-data-and-caching.md](references/rendering-data-and-caching.md).

**6. Server Actions and Route Handlers are public, untrusted entry points.** A
Server Action (`'use server'`) is reachable as an HTTP endpoint even though it
looks like a local function call. Every action and every `route.ts` handler must
**authenticate and authorize and validate its inputs itself** — never assume the
caller is the UI you wrote. This is the same discipline you'd apply to any API.

## The rules that matter most

1. **Keep `'use client'` at the leaves.** Interactive widgets are client; pages,
   layouts, and data fetching stay server. When a client component needs
   server-rendered content, pass it as `children` rather than clientizing the
   parent. Bundle size and data-locality both depend on this.
2. **Never let secrets reach the client.** Server-only secrets (DB URLs, API
   keys, tokens) must live in server code and *only* server code. Anything with a
   `NEXT_PUBLIC_` prefix is inlined into the browser bundle — never put a secret
   there. Centralize data access in a **Data Access Layer** and consider the React
   **Taint APIs** to make accidental leaks a hard error. See
   [references/config-turbopack-and-security.md](references/config-turbopack-and-security.md).
3. **Fetch where you render; rely on request memoization to dedupe.** Don't
   prop-drill data or add a client store purely to avoid duplicate requests —
   Next already dedupes identical `fetch`es per render. Fetch in parallel to avoid
   request waterfalls.
4. **Make the static/dynamic seam explicit with `<Suspense>`.** Wrap
   request-time/uncached work (cookies, headers, `searchParams`, live queries) in
   Suspense so the static shell and `loading.js` can stream immediately instead of
   the whole route blocking. This is exactly what PPR rewards.
5. **Cache deliberately and invalidate by tag.** Use `'use cache'` + `cacheLife` +
   `cacheTag`, and revalidate with `revalidateTag`/`revalidatePath` from the
   mutation that changed the data. Don't cache mutations (`POST`/`PUT`/`DELETE`).
6. **Mutate with Server Actions, and secure them like endpoints.** Prefer Server
   Actions over hand-rolled API routes for form submissions and mutations, but
   authenticate, authorize, and validate inputs inside every action/handler.
   Revalidate affected tags/paths after a successful write.
7. **Use the built-in optimization primitives.** `next/image` (sizing → no layout
   shift), `next/font` (self-hosted, no FOIT), `next/script` with the right
   `strategy`. Don't hand-roll these — they exist to protect LCP/CLS. See
   [references/optimization-metadata-and-seo.md](references/optimization-metadata-and-seo.md).
8. **Do SEO through file conventions.** `generateMetadata`, `opengraph-image`,
   `robots.ts`, `sitemap.ts` — and `generateSitemaps` to shard past Google's
   50,000-URL-per-file limit. Metadata co-located with routes stays correct as
   routes change.
9. **Migrate incrementally.** `app/` and `pages/` coexist in one project. Move
   route by route, wrapping stateful legacy React in `'use client'` components and
   importing them into new Server Components. Avoid big-bang rewrites. See
   [references/pages-router-and-migration.md](references/pages-router-and-migration.md).

## Workflow: building or changing an App Router feature

1. **Place the route with file conventions.** A segment goes public only when it
   has `page.tsx` or `route.ts`. Add `layout.tsx` for persistent shells,
   `loading.tsx` for a streamed skeleton (it's a Suspense boundary), `error.tsx`
   for an error boundary, and use route groups `(group)`, dynamic `[slug]`,
   parallel `@slot`, or intercepting `(..)` as the topology needs. Details and the
   full convention table: [references/app-router-and-routing.md](references/app-router-and-routing.md).
2. **Decide server vs client per component.** Default to server. Reach for
   `'use client'` only where you need state, effects, event handlers, or
   browser-only APIs — and keep it at the leaf.
3. **Fetch data on the server, in parallel, close to where it renders.** Await in
   the Server Component; wrap the slow/dynamic parts in `<Suspense>` so the rest
   streams. Determine the project's caching model first (Cache Components vs the
   legacy fetch cache) and follow that one.
4. **Mutate with a Server Action.** Validate + authorize inside it, write, then
   `revalidateTag`/`revalidatePath`. Use `useActionState`/`useOptimistic` on the
   client for pending/optimistic UI.
5. **Add optimization + metadata.** `next/image`/`next/font`/`next/script`,
   `generateMetadata`, OG image, sitemap.
6. **Verify.** `next build` surfaces the static/dynamic analysis and (with Cache
   Components) the "wrap this in Suspense" errors. Test the Server/Client boundary
   and that no secret crossed it.

## Reference files

Read the one that matches the task; don't load them all up front.

- **[references/app-router-and-routing.md](references/app-router-and-routing.md)**
  — file-system conventions (`layout`/`page`/`template`/`loading`/`error`/
  `not-found`/`default`), dynamic/catch-all/route-group/parallel/intercepting/
  private folders, `params`/`searchParams`, `<Link>` + prefetching, navigation
  hooks, preserving UI state.
- **[references/rendering-data-and-caching.md](references/rendering-data-and-caching.md)**
  — Server vs Client Components, fetching & the request waterfall, Cache
  Components (`use cache`, `cacheLife`, `cacheTag`, `revalidateTag`), the legacy
  fetch cache & `unstable_cache`, Route Handlers, Server Actions, streaming,
  Partial Prerendering & the Adapter API.
- **[references/optimization-metadata-and-seo.md](references/optimization-metadata-and-seo.md)**
  — `next/image`, `next/font`, `next/script` strategies, CSS/Tailwind/CSS-in-JS,
  `generateMetadata`/`generateViewport`, OG images, `robots`/`manifest`,
  `sitemap.ts` + `generateSitemaps`, JSON-LD.
- **[references/config-turbopack-and-security.md](references/config-turbopack-and-security.md)**
  — `next.config.js` (headers/CSP, redirects/rewrites, images, `output`,
  `cacheComponents`, `optimizePackageImports`), Turbopack, env vars, Data Access
  Layer, React Taint APIs, CSP with nonces, debugging Node/Edge, testing.
- **[references/pages-router-and-migration.md](references/pages-router-and-migration.md)**
  — Pages Router (`getStaticProps`/`getServerSideProps`/`getStaticPaths`, API
  Routes), `output: 'export'` static exports and their limits, and the
  incremental app/pages migration strategy.

Each reference ends with the exact official documentation URLs for its topics, so
you can confirm current behavior against nextjs.org rather than guessing —
important because these APIs move fast.

## Scope note

This covers building product features with Next.js. It does **not** try to teach
platform-engineering the framework internals (writing a custom hosting adapter,
implementing PPR resume in a CDN) beyond a pointer — that's the Adapter API, and
if a task genuinely needs it, read the adapter docs linked in
[references/rendering-data-and-caching.md](references/rendering-data-and-caching.md)
rather than improvising, because the `postponedState` contract is exact and
unforgiving.
