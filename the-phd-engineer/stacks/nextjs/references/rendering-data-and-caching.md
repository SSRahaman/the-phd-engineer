# Next.js — rendering, data fetching and the caching model

This page covers where code runs, how to fetch without waterfalls, how Cache Components cache and invalidate, the older caching model, Route Handlers, mutations and streaming.

> **Re-read on 2026-12-16:** Cache Components (`cacheComponents`, `'use cache'` and its two
> variants, `cacheLife` and its profiles, `cacheTag`), `revalidateTag`, `updateTag`, `refresh`,
> and the rule for streaming Route Handlers.
> **Carried over from the earlier version of this skill and not re-read on that date:** the
> Server and Client Component guidance, request memoization, the older `fetch`-driven caching
> model, the Route Handler basics and the streaming section. They describe long-standing
> behaviour. Check a detail against the official docs before you build on it.

This is where the App Router differs most from a single-page React app and from the old
`getServerSideProps` model, and where the subtle bugs live.

## Server and Client Components

Everything in `app/` is a **Server Component** unless it, or a module that imports it, begins
with `'use client'`.

- **A Server Component can** fetch data directly, read server-only secrets, keep heavy
  dependencies out of the browser bundle, and be `async`. **It cannot** use state, effects, event
  handlers or browser APIs.
- **A Client Component can** use `useState`, `useEffect`, event handlers, refs and browser APIs.
  Its JavaScript ships to the browser.

Choose a Client Component only when you need local state, an effect, an event handler, a
browser-only API or a client-only library. Otherwise stay on the server.

Two patterns keep the boundary healthy:

- **Push `'use client'` to the leaves.** It pulls the whole import subtree into the browser
  bundle, so the higher it sits, the more ships. Make the interactive widget the Client
  Component, not its container.
- **Pass Server Components as `children` to a Client Component.** A client shell (a collapsible,
  a tab bar) can wrap server-rendered content it receives as props, without that content becoming
  client code.

**Never import server-only code into a client module.** Put `import "server-only"` at the top of
a module that touches the database or a secret, so a wrong import fails the build instead of
leaking. See [`server-actions-security.md`](server-actions-security.md).

## Fetching data without waterfalls

Fetch in the Server Component that renders the data, close to where it is used. Identical
`fetch` requests within one render pass are memoized, so two components asking for the same URL
cause one network call. That removes the old reason to pass data down through props or keep a
global store only to avoid a duplicate request.

Awaits that do not depend on each other should not run one after another:

```tsx
// One after another: posts does not start until user finishes.
const user = await getUser(id);
const posts = await getPosts(id);

// Together.
const [user, posts] = await Promise.all([getUser(id), getPosts(id)]);
```

Give independent slow sections their own `<Suspense>` boundary, so each streams in when it is
ready and the page does not wait for the slowest.

A database client or an ORM is not `fetch`, so request memoization does not apply. Wrap the
function in React's `cache()` to share one result within a render pass, or use `'use cache'` to
keep it across requests. `cache()` only dedupes inside a render: in a Server Action or a Route
Handler the wrapper does nothing.

## Cache Components: the current model

Turn it on in `next.config.ts`:

```ts
const nextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
};
```

- The older Partial Prerendering flags were removed in version 16. `cacheComponents` is what
  replaced them.
- Set `partialPrefetching: true` with it. Leaving it unset logs a warning.
- Cache Components need the Node.js runtime.
- The model is "dynamic by default, cached where you say so". Nothing is cached until you mark it.

### `'use cache'`

Put the directive at the top of an async function, a component or a file. Its output is cached,
and the cache key is built for you from the function's identity, its serializable arguments and
the values it closes over. `getProduct("1")` and `getProduct("2")` are separate entries.

```tsx
import { cacheLife, cacheTag } from "next/cache";

export async function getProduct(id: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(`product-${id}`);
  return db.product.findUnique({ where: { id } });
}
```

Rules that cause most of the bugs:

- **A cached function cannot read `cookies()`, `headers()` or `searchParams`.** Read them outside
  and pass what you need as an argument, so the value becomes part of the key.
- **That argument must identify whose data it is.** A cached function that returns one user's
  data and takes no user id as an argument serves that data to everyone. Pass the id, or use
  the private variant.
- **Set `cacheLife` explicitly.** The default profile never expires: it is stale after 5 minutes,
  revalidates after 15 minutes, and has no expiry. Relying on it hides a decision.
- **Arguments and return values must be serializable.**
- The directive does nothing in `proxy.ts`.
- Very short-lived entries are left out of prerenders. They are fetched at request time.
- The browser holds a cached page for at least 30 seconds, whatever the profile says.

### `cacheLife` profiles

| Profile | Stale | Revalidate | Expire |
|---|---|---|---|
| `default` | 5 minutes | 15 minutes | never |
| `seconds` | 30 seconds | 1 second | 1 minute |
| `minutes` | 5 minutes | 1 minute | 1 hour |
| `hours` | 5 minutes | 1 hour | 1 day |
| `days` | 5 minutes | 1 day | 1 week |
| `weeks` | 5 minutes | 1 week | 30 days |
| `max` | 5 minutes | 30 days | 1 year |

Define a profile of your own in `next.config.ts` when none of these matches the data.

### Variants

- `'use cache: private'` keeps an entry for one user. Use it for per-user data.
- `'use cache: remote'` stores entries in a shared, remote cache handler instead of the
  in-memory default. Since 16.5 its entries can be reused across deployments. Where the function
  reads `process.env` dynamically, the entry stays tied to one deployment.

The default cache is in memory, with least-recently-used eviction. On several instances each
instance has its own. Say which cache a design depends on.

### Invalidating

| Call | Where | What it does |
|---|---|---|
| `updateTag(tag)` | **Server Actions only.** It throws anywhere else. | Expires the tag at once, so the next render in the same request shows the user their own write. A tag is at most 256 characters. |
| `revalidateTag(tag, "max")` | Server Actions and Route Handlers | Marks the tag stale. The next visitor gets the old entry while a fresh one is made. **The one-argument form is deprecated in version 16 and is a TypeScript error.** |
| `revalidatePath(path)` | Server Actions and Route Handlers | Invalidates one path. |
| `refresh()` | Server Actions | Refreshes the client's view of the current route without invalidating a tag. |

Pick by what the user must see: after their own write, `updateTag`. For a webhook or a
background change, `revalidateTag(tag, "max")`.

### The boundary between static and dynamic

Reading `cookies()`, `headers()`, `searchParams`, `draftMode()` or `connection()` makes that part
of the render dynamic. With Cache Components on, uncached or dynamic work that would hold up the
static shell is an **error**, and the fix is to wrap that subtree in `<Suspense>` with a
fallback. The framework is making you say where the seam is, so the shell can be served at once
and the rest streamed. Do not look for a way to silence the error.

## The older caching model

Many projects do not have `cacheComponents` on. There, caching follows `fetch` and the route
segment:

- `fetch(url, { cache: "force-cache" })` caches. `{ cache: "no-store" }` opts out.
- `fetch(url, { next: { revalidate: 60 } })` revalidates on a timer. `{ next: { tags: ["x"] } }`
  tags the entry for `revalidateTag`.
- `unstable_cache(fn, keys, options)` caches data that does not come from `fetch`.
- Route segment config (`export const dynamic`, `revalidate`, `fetchCache`) tunes a whole segment.

**Find out which model the project uses before you touch caching.** Search for `cacheComponents`,
`"use cache"` and `unstable_cache`. Do not mix the two in one project.

## Route Handlers

`route.ts` is the App Router's endpoint. It takes a Web `Request` and returns a `Response`.

- Export a function per HTTP method: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`.
- A `route.ts` and a `page.tsx` cannot share a segment.
- The second argument's `params` is a Promise. Type it with `RouteContext<'/api/items/[id]'>`.
- **Every handler is a public endpoint.** Authenticate, authorize and validate inside it, as you
  would for any API. It is reachable by anyone, not only by your own pages.
- **A handler that streams from `GET` exports its own `HEAD`.** One of the December 2026
  advisories is a denial of service on self-hosted servers through `HEAD` requests to a streaming
  handler that exports `GET` and no `HEAD`. It is fixed in 16.5.2 and 15.5.31, and the explicit
  handler is right on any version:

```ts
export function HEAD() {
  return new Response(null, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}
```

Use a Route Handler for a webhook, an integration, a response that is not HTML, or an API that
outside clients call. For your own forms and mutations, use a Server Action.

## Server Actions and mutations

A Server Action is an async function marked `'use server'`. A form's `action` or a Client
Component calls it, and it runs on the server. **It is also a public endpoint**: anyone can post
to it with any arguments. Verify the session, validate the input and check ownership inside
every action. The full pattern is in [`server-actions-security.md`](server-actions-security.md).

```ts
"use server";
import { updateTag } from "next/cache";

export async function renameProject(id: string, formData: FormData) {
  const session = await verifySession();
  const name = NameSchema.parse(formData.get("name"));
  await projects.rename({ id, ownerId: session.userId, name });
  updateTag(`project-${id}`);
}
```

On the client, `useActionState` gives the pending state and the returned errors, and
`useOptimistic` shows the expected result before the server answers. Return an error the form
can show. Do not throw for an expected failure such as a validation error.

Do not change data while rendering. The vendor's data security guide is plain that a mutation
must never be a side effect of a render. Mutations belong in actions and in handlers for methods
other than `GET`.

## Streaming and Suspense

Streaming sends HTML in pieces as each is ready.

- `loading.tsx` wraps a segment in Suspense. Its fallback is sent at once.
- An explicit `<Suspense>` around a slow subtree sends the rest of the page first and fills the
  gap when the data arrives.

With Cache Components this is how one response mixes prerendered and request-time content: the
static shell is served first, and each Suspense boundary around dynamic work streams in after it.
Your part is to place the boundaries well. Hosting a prerendered shell behind your own CDN, and
writing a deployment adapter, are specialist jobs: follow the official adapter and CDN caching
docs for those, which this skill has not re-read.

## Sources

- https://nextjs.org/docs/app/api-reference/directives/use-cache
- https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheComponents
- https://nextjs.org/docs/app/getting-started/revalidating
- https://nextjs.org/docs/app/api-reference/functions/updateTag
- https://nextjs.org/docs/app/guides/upgrading/version-16
- https://nextjs.org/docs/app/guides/authentication
- https://nextjs.org/docs/app/guides/data-security
- https://nextjs.org/blog/next-16-5
- https://nextjs.org/blog/december-2026-security-release
