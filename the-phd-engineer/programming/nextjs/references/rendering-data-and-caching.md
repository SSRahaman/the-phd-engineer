# Rendering, data fetching, mutations & the caching architecture

This is where App Router differs most from a React SPA and from the old
`getServerSideProps` model — and where the subtle bugs live. Read this before
touching data fetching, Server Actions, or caching.

## Table of contents

- [Server vs Client Components](#server-vs-client)
- [Fetching data (and avoiding waterfalls)](#fetching)
- [Cache Components: the current model](#cache-components)
- [The legacy caching model](#legacy-cache)
- [Route Handlers](#route-handlers)
- [Server Actions & mutations](#server-actions)
- [Streaming & Suspense](#streaming)
- [Partial Prerendering & the Adapter API](#ppr)
- [Official docs](#official-docs)

<a id="server-vs-client"></a>
## Server vs Client Components

Everything in `app/` is a **Server Component** unless it (or a module it imports)
begins with `'use client'`. The two run in different worlds:

**Server Components can:** fetch data directly (await a DB/API call), read
server-only secrets, keep heavy dependencies off the client bundle, and render
async. They **cannot** use state/effects/event handlers or browser APIs.

**Client Components can:** use `useState`/`useEffect`/event handlers/refs and
browser APIs. They **cannot** be `async` data-fetchers in the RSC sense and they
ship their JS to the browser.

Decision guide — choose **Client** only when you need at least one of: local
state, effects, event handlers (`onClick`/`onChange`), browser-only APIs
(`localStorage`, `IntersectionObserver`), or a client-only library. Otherwise stay
**Server**.

Two patterns keep the boundary healthy:
- **Push `'use client'` to the leaves.** Make the interactive widget a client
  component, not its container. `'use client'` pulls the whole import subtree into
  the browser bundle, so the higher it sits, the more ships.
- **Pass Server Components as `children` to Client Components.** A client shell can
  wrap server-rendered content it receives as props. This lets you add
  interactivity (a collapsible, a tab bar) around server-fetched content without
  clientizing the content itself.

**Never import server-only code into a client module.** Mark server-only modules
with the `server-only` package so an accidental client import fails at build
rather than leaking a secret into the bundle. See the DAL/Taint section in
[config-turbopack-and-security.md](config-turbopack-and-security.md).

<a id="fetching"></a>
## Fetching data (and avoiding waterfalls)

Fetch **in the Server Component that renders the data**, close to where it's used.
Next **memoizes identical `fetch` requests within one render pass**, so multiple
components requesting the same URL trigger a single network call. This is the
reason you no longer prop-drill or add a global store just to dedupe — that
motivation is gone.

**Avoid request waterfalls.** Sequential `await`s that don't depend on each other
run one after another for no reason. Kick them off together:

```tsx
// Waterfall — bad: user finishes before posts even starts
const user = await getUser(id)
const posts = await getPosts(id)

// Parallel — good
const [user, posts] = await Promise.all([getUser(id), getPosts(id)])
```

For independent slow sections, render them in separate `<Suspense>` boundaries so
each streams in when ready rather than the page waiting on the slowest.

For non-`fetch` data sources (an ORM/DB client), request memoization doesn't apply
automatically — wrap the function in React's `cache()` (dedupe within a render) or
cache it with `'use cache'` (persist across requests) as appropriate.

<a id="cache-components"></a>
## Cache Components: the current model

Enable with `cacheComponents: true` in `next.config`. This replaces implicit,
route-level caching with **explicit, component-level caching**. The model is
"dynamic by default, cached where you say so" — the inverse of the old default.

**`'use cache'`** — put it at the top of a function body (or file, or component) to
make its output cacheable. The **arguments and any closed-over variables become
the cache key automatically**, so `getUser(1)` and `getUser(2)` are distinct
entries with no manual key wiring.

```tsx
async function getProduct(id: string) {
  'use cache'
  cacheLife('hours')       // how long this entry stays fresh
  cacheTag(`product-${id}`) // label for targeted invalidation
  return db.product.find(id)
}
```

Control invalidation with:
- **`cacheLife(profile)`** — time-to-live (built-in profiles like `'seconds'`,
  `'minutes'`, `'hours'`, `'days'`, `'max'`, or a custom profile defined in
  config). Governs staleness.
- **`cacheTag(tag)`** — tag an entry so a mutation can purge exactly it via
  `revalidateTag(tag)`, leaving the rest of the cache warm.
- **`revalidateTag(tag)` / `revalidatePath(path)`** — call from a Server Action or
  Route Handler after a write to invalidate on demand.
- **`updateTag(tag)`** — proactively refresh the client's cached data so the user
  sees the update immediately after their own mutation.

**Variants:** `'use cache: private'` scopes an entry to a single user (safe for
per-user data); `'use cache: remote'` targets a shared/remote cache handler.

**The dynamic-boundary rule (the part people trip on):** reading `cookies()`,
`headers()`, `searchParams`, `draftMode()`, or `connection()` makes the
surrounding render **dynamic** — it can't be cached or prerendered. With Cache
Components on, if uncached/dynamic access sits somewhere that would block the
static shell (e.g. a layout), Next throws a **build-time error** demanding you
wrap it in `<Suspense>`. That's the framework forcing you to declare the
static/dynamic seam so the shell can stream and `loading.js` can show. Fix it by
wrapping the dynamic subtree in Suspense with a sensible fallback — don't try to
suppress the error.

<a id="legacy-cache"></a>
## The legacy caching model (pre–Cache Components)

Many existing codebases don't have `cacheComponents` on. There, caching is
implicit and `fetch`-driven:
- `fetch(url, { cache: 'force-cache' })` (or the default in older versions) caches;
  `{ cache: 'no-store' }` opts out.
- `fetch(url, { next: { revalidate: 60 } })` sets ISR-style time revalidation;
  `{ next: { tags: ['x'] } }` tags for `revalidateTag`.
- `unstable_cache(fn, keys, opts)` caches non-`fetch` data; `unstable_noStore()`
  forces dynamic.
- Route Segment Config (`export const dynamic`, `revalidate`, `fetchCache`, etc.)
  tunes a whole segment.

**Detect which model the project uses before editing caching** (grep for
`cacheComponents`, `'use cache'`, `unstable_cache`). Don't mix idioms — pick the
one the project is on. Full detail:
https://nextjs.org/docs/app/guides/caching-without-cache-components

<a id="route-handlers"></a>
## Route Handlers (`route.ts`)

The App Router's API endpoints. They use standard Web `Request`/`Response` (and
`NextRequest`/`NextResponse` for conveniences like cookies and geo).

- Export functions named for HTTP verbs: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`,
  `HEAD`, `OPTIONS`.
- `GET` runs at request time by default; make it static with
  `export const dynamic = 'force-static'` or by pulling data from a `'use cache'`
  helper.
- **Caching is prohibited on mutation methods** (`POST`/`PUT`/`DELETE`) — they're
  always dynamic.
- A `route.ts` and a `page.tsx` can't live in the same segment.
- **Treat every handler as a public, untrusted endpoint**: authenticate,
  authorize, and validate inputs. It's reachable by anyone, not just your UI.

Use Route Handlers for webhooks, third-party integrations, serving non-HTML
responses, or an API consumed by external clients. For your own app's form
submissions and mutations, prefer Server Actions (below).

<a id="server-actions"></a>
## Server Actions & mutations

A Server Action is an async function marked `'use server'` (at the top of the
function, or a file of them). It can be called from a form's `action` or invoked
from a Client Component, and it runs on the server — no manual endpoint, no
`req.body` parsing, no CORS wiring.

```tsx
// app/actions.ts
'use server'
import { revalidateTag } from 'next/cache'

export async function updateName(formData: FormData) {
  const session = await auth()            // 1. authenticate
  if (!session) throw new Error('unauthorized')
  const name = String(formData.get('name'))
  if (!name || name.length > 100) throw new Error('invalid') // 2. validate
  await db.user.update(session.userId, { name }) // 3. authorize + write
  revalidateTag(`user-${session.userId}`) // 4. invalidate affected cache
}
```

**Security is non-negotiable:** a Server Action compiles to a callable HTTP
endpoint. Anyone can invoke it with arbitrary arguments — so **authenticate,
authorize, and validate inside the action itself**. Never trust that it's only
reached from your form. Validate inputs with a schema (e.g. Zod) at the boundary.

**Client ergonomics:** `useActionState` for pending state and returned errors,
`useOptimistic` for optimistic UI, and the form's `action={serverAction}` for
progressive-enhancement-friendly submits. After a successful write, call
`revalidateTag`/`revalidatePath` (or `redirect`) so the UI reflects the change.

<a id="streaming"></a>
## Streaming & Suspense

Streaming sends HTML in chunks as it becomes ready instead of blocking on the
whole page. You get it two ways:
- **`loading.tsx`** wraps a route segment in Suspense automatically — the skeleton
  streams instantly while the page resolves.
- **Explicit `<Suspense>`** around a slow/dynamic subtree streams the rest of the
  page immediately and fills that hole when its data arrives.

This is the mechanism PPR builds on: static shell now, dynamic holes streamed.

<a id="ppr"></a>
## Partial Prerendering (PPR) & the Adapter API

**PPR** unifies SSG and SSR in one response. At build time Next prerenders the
static parts of a route and **stops at each `<Suspense>` boundary that wraps
dynamic, request-time work**. The build artifact is marked
`renderingMode: 'PARTIALLY_STATIC'` and contains three things: a static HTML
**shell**, an **RSC payload** for the static tree, and an opaque
**`postponedState`** blob capturing exactly where rendering paused.

At request time the CDN serves the static shell instantly (fast TTFB), then asks
the origin to **resume** from `postponedState` — in advanced CDN-to-origin
setups via a `POST` carrying the `next-resume: 1` header with the blob in the
body — and streams the dynamic remainder into the shell.

**For product developers:** you rarely touch this directly. Your job is to place
`<Suspense>` boundaries well so the static/dynamic split is clean — do that and
PPR "just works." The `postponedState` is **immutable**; treat it as opaque.

**For platform engineers** building custom hosting: the **Adapter API**
(`onBuildComplete(context)`, output types, routing info) exposes the build
pipeline and artifacts so you can build CDN caching and Edge integrations that
honor streaming and PPR resume. This is exacting work — follow the adapter docs
precisely rather than improvising; a corrupted `postponedState` breaks dynamic
rendering.

<a id="official-docs"></a>
## Official docs

Server and Client Components: https://nextjs.org/docs/app/getting-started/server-and-client-components
Fetching Data: https://nextjs.org/docs/app/getting-started/fetching-data
Mutating Data: https://nextjs.org/docs/app/getting-started/mutating-data
Caching: https://nextjs.org/docs/app/getting-started/caching
Revalidating: https://nextjs.org/docs/app/getting-started/revalidating
Route Handlers: https://nextjs.org/docs/app/getting-started/route-handlers
Caching (previous model): https://nextjs.org/docs/app/guides/caching-without-cache-components
CDN Caching: https://nextjs.org/docs/app/guides/cdn-caching
Forms: https://nextjs.org/docs/app/guides/forms
How Revalidation Works: https://nextjs.org/docs/app/guides/how-revalidation-works
ISR: https://nextjs.org/docs/app/guides/incremental-static-regeneration
Migrating to Cache Components: https://nextjs.org/docs/app/guides/migrating-to-cache-components
Server Actions: https://nextjs.org/docs/app/guides/server-actions
Streaming: https://nextjs.org/docs/app/guides/streaming
Rendering Philosophy: https://nextjs.org/docs/app/guides/rendering-philosophy
use cache: https://nextjs.org/docs/app/api-reference/directives/use-cache
use cache: private: https://nextjs.org/docs/app/api-reference/directives/use-cache-private
use cache: remote: https://nextjs.org/docs/app/api-reference/directives/use-cache-remote
use client: https://nextjs.org/docs/app/api-reference/directives/use-client
use server: https://nextjs.org/docs/app/api-reference/directives/use-server
route.js: https://nextjs.org/docs/app/api-reference/file-conventions/route
Route Segment Config: https://nextjs.org/docs/app/api-reference/file-conventions/route-segment-config
cacheLife: https://nextjs.org/docs/app/api-reference/functions/cacheLife
cacheTag: https://nextjs.org/docs/app/api-reference/functions/cacheTag
cookies: https://nextjs.org/docs/app/api-reference/functions/cookies
headers: https://nextjs.org/docs/app/api-reference/functions/headers
fetch: https://nextjs.org/docs/app/api-reference/functions/fetch
NextRequest: https://nextjs.org/docs/app/api-reference/functions/next-request
NextResponse: https://nextjs.org/docs/app/api-reference/functions/next-response
refresh: https://nextjs.org/docs/app/api-reference/functions/refresh
revalidatePath: https://nextjs.org/docs/app/api-reference/functions/revalidatePath
revalidateTag: https://nextjs.org/docs/app/api-reference/functions/revalidateTag
updateTag: https://nextjs.org/docs/app/api-reference/functions/updateTag
unstable_cache: https://nextjs.org/docs/app/api-reference/functions/unstable_cache
unstable_noStore: https://nextjs.org/docs/app/api-reference/functions/unstable_noStore
connection: https://nextjs.org/docs/app/api-reference/functions/connection
after: https://nextjs.org/docs/app/api-reference/functions/after
draftMode: https://nextjs.org/docs/app/api-reference/functions/draft-mode
PPR Platform Guide: https://nextjs.org/docs/app/guides/ppr-platform-guide
Adapters: https://nextjs.org/docs/app/api-reference/adapters
Creating an Adapter: https://nextjs.org/docs/app/api-reference/adapters/creating-an-adapter
Adapter API Reference: https://nextjs.org/docs/app/api-reference/adapters/api-reference
Implementing PPR in an Adapter: https://nextjs.org/docs/app/api-reference/adapters/implementing-ppr-in-an-adapter
Edge Runtime: https://nextjs.org/docs/app/api-reference/edge
