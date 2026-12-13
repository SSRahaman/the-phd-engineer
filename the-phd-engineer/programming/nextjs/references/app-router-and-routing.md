# App Router: file conventions, routing topologies & navigation

The App Router is file-system-based: **nested directories in `app/` define the
URL**, and **specific filenames map to React's component hierarchy**. A directory
becomes a public route *only* when it contains a `page.tsx`/`page.js` (renders UI)
or a `route.ts` (an API endpoint). That rule is what makes **colocation** safe:
you can drop utilities, tests, and component files next to a route without
exposing them to the web, because only `page`/`route` open the segment up.

## Table of contents

- [Special files (the routing vocabulary)](#special-files)
- [Routing topologies](#routing-topologies)
- [Params, searchParams, and typed props](#params)
- [Navigation: Link, prefetching, and hooks](#navigation)
- [Preserving UI state across navigation](#preserving-ui-state)
- [Official docs](#official-docs)

<a id="special-files"></a>
## Special files (the routing vocabulary)

Each filename has a defined role. Learn these before inventing structure — most
"how do I…" routing questions are answered by picking the right file.

| File | Role | Key behavior |
|---|---|---|
| `layout.tsx` | Persistent shell wrapping child segments | **Preserves state** and does not re-render across navigations within its subtree. The root layout is required and must render `<html>`/`<body>`. |
| `page.tsx` | The unique UI of a route segment | Makes the segment publicly routable. Receives `params` and `searchParams`. |
| `template.tsx` | Like a layout, but **remounts on every navigation** | Use when you deliberately want fresh state / re-run effects per navigation (e.g. enter animations, per-page logging). |
| `loading.tsx` | Instant loading UI | Implicitly wraps the segment in `<Suspense>`; the fallback streams immediately while the page's async work resolves. |
| `error.tsx` | Error boundary for the segment | A **Client Component** receiving `error` + `reset`. Isolates failures to the segment instead of crashing the app. Does not catch errors in the *same-level* layout — put those one level up. |
| `global-error.tsx` | Root-level error boundary | Replaces the root layout when the root itself throws; must render its own `<html>`/`<body>`. |
| `not-found.tsx` | 404 UI | Rendered when `notFound()` is called or a URL doesn't match. |
| `forbidden.tsx` / `unauthorized.tsx` | 403 / 401 UI | Rendered by `forbidden()` / `unauthorized()` (needs `authInterrupts` config). |
| `default.tsx` | Fallback for **parallel routes** | Rendered for a slot that has no match on the current URL (e.g. after a hard refresh). |
| `route.ts` | API endpoint for the segment | Web `Request`→`Response`. Cannot coexist with `page.tsx` in the same segment. |

**Why layout vs template matters:** a layout keeps its subtree mounted, so client
state (scroll position, an open panel, an input's value) survives navigation
between sibling pages. A template throws that away on purpose. Reach for
`template` only when persistence is the *wrong* behavior.

<a id="routing-topologies"></a>
## Routing topologies

Advanced folder syntax lets one directory tree express complex URL and layout
relationships:

| Pattern | Syntax | What it does |
|---|---|---|
| **Dynamic segment** | `[slug]` | One variable segment; the value arrives in `params.slug`. `app/blog/[slug]/page.tsx` → `/blog/hello`. |
| **Catch-all** | `[...slug]` | Captures the rest of the path as an array. `app/shop/[...slug]` → `/shop/a/b` gives `params.slug = ['a','b']`. |
| **Optional catch-all** | `[[...slug]]` | Like catch-all, but *also* matches the parent with no segment (`/shop`). |
| **Route group** | `(marketing)` | Organizes files / applies a shared layout **without adding to the URL**. Lets sibling URL trees use different layouts. |
| **Parallel routes** | `@analytics` | Renders multiple independent slots into one layout simultaneously (dashboards, split views). Each slot is a prop on the layout. Add `default.tsx` for the unmatched case. |
| **Intercepting routes** | `(.)photo`, `(..)feed` | Renders another route *in the current context* — the classic "click a thumbnail → open it in a modal over the feed, but a direct link loads the full page" pattern. `(.)` same level, `(..)` one up, `(...)` from root. |
| **Private folder** | `_components` | Opts the folder out of routing entirely — for implementation details and colocated code you never want routable. |

**Static generation of dynamic routes:** export `generateStaticParams()` from a
dynamic segment to prerender known paths at build time; control what happens for
unknown params with the `dynamicParams` route-segment config (`true` = render on
demand, `false` = 404).

<a id="params"></a>
## Params, searchParams, and typed props

- `params` and `searchParams` are passed to `page.tsx`. In current Next they are
  **async (Promises)** — `await` them (or `use()` them in a Client Component).
  Reading `searchParams` makes the page dynamic (it depends on the request).
- For static routes `params` resolves to an empty object.
- Next generates helper types — `PageProps<'/blog/[slug]'>`, `LayoutProps` — that
  infer `params` and named parallel-route slots from the directory tree. Use them
  instead of hand-writing prop types; they stay correct as the routes change.
- Client Components read the current params/segments via hooks (below), not props.

<a id="navigation"></a>
## Navigation: Link, prefetching, and hooks

Client-side transitions via `<Link>` and `useRouter` avoid full document reloads,
so shared layouts, their state, and scroll position survive navigation.

**Prefetching** is how Next makes navigation feel instant. When a `<Link>` enters
the viewport, Next prefetches the destination:
- **Static routes**: the full Server Component payload is prefetched and cached in
  the client router cache.
- **Dynamic routes**: Next prefetches only down to the nearest `loading.tsx`
  boundary (to avoid hammering the origin), so the *skeleton* appears instantly on
  click while the dynamic part computes.

Tuning:
- On dense pages, set `prefetch` to trigger on hover instead of on viewport
  intersection to save bandwidth (or `prefetch={false}` to disable).
- `useLinkStatus()` exposes a transition's pending state so you can show a spinner
  attached to the specific link the user clicked — valuable on slow networks.

**Navigation hooks (Client Components only):**

| Hook / function | Use |
|---|---|
| `useRouter()` | Imperative `push`/`replace`/`refresh`/`back`. Import from `next/navigation`, **not** `next/router` (that's Pages Router). |
| `usePathname()` | Current path string. |
| `useSearchParams()` | Read query params reactively. |
| `useSelectedLayoutSegment()` / `...Segments()` | The active child segment(s) below the calling layout — ideal for highlighting the active tab/link in a nav. |
| `useParams()` | Dynamic params in a Client Component. |
| `redirect()` / `permanentRedirect()` | Server-side redirect (throw-based) from Server Components, Actions, and Route Handlers. `notFound()`, `forbidden()`, `unauthorized()` similarly trigger the matching special file. |

<a id="preserving-ui-state"></a>
## Preserving UI state across navigation

When a user opens a panel, navigates away, then hits Back, should the panel still
be open? The guideline: **preserve state the user intentionally configured**
(sidebar tree expansion, filter panels, a workspace layout) because resetting it
is annoying; **reset transient, click-triggered surfaces** (dropdowns, command
palettes, tooltips) because returning to a page with a dropdown covering the
content is a poor experience. Layouts preserve subtree state by default; a
`template` resets it. React's Activity mechanism governs finer cases.

This also affects **E2E tests**: elements can remain in the DOM but be visually
hidden due to preserved-but-inactive state, so Playwright/Cypress selectors should
assert on visibility, not just presence, to avoid targeting a hidden element.

<a id="official-docs"></a>
## Official docs

App Router overview: https://nextjs.org/docs/app
Getting Started: https://nextjs.org/docs/app/getting-started
Installation: https://nextjs.org/docs/app/getting-started/installation
Project Structure: https://nextjs.org/docs/app/getting-started/project-structure
Layouts and Pages: https://nextjs.org/docs/app/getting-started/layouts-and-pages
File-system conventions: https://nextjs.org/docs/app/api-reference/file-conventions
layout.js: https://nextjs.org/docs/app/api-reference/file-conventions/layout
page.js: https://nextjs.org/docs/app/api-reference/file-conventions/page
template.js: https://nextjs.org/docs/app/api-reference/file-conventions/template
loading.js: https://nextjs.org/docs/app/api-reference/file-conventions/loading
error.js: https://nextjs.org/docs/app/api-reference/file-conventions/error
not-found.js: https://nextjs.org/docs/app/api-reference/file-conventions/not-found
forbidden.js: https://nextjs.org/docs/app/api-reference/file-conventions/forbidden
unauthorized.js: https://nextjs.org/docs/app/api-reference/file-conventions/unauthorized
default.js: https://nextjs.org/docs/app/api-reference/file-conventions/default
Dynamic Segments: https://nextjs.org/docs/app/api-reference/file-conventions/dynamic-routes
Route Groups: https://nextjs.org/docs/app/api-reference/file-conventions/route-groups
Parallel Routes: https://nextjs.org/docs/app/api-reference/file-conventions/parallel-routes
public folder: https://nextjs.org/docs/app/api-reference/file-conventions/public-folder
src folder: https://nextjs.org/docs/app/api-reference/file-conventions/src-folder
generateStaticParams: https://nextjs.org/docs/app/api-reference/functions/generate-static-params
Linking and Navigating: https://nextjs.org/docs/app/getting-started/linking-and-navigating
Prefetching: https://nextjs.org/docs/app/guides/prefetching
Preserving UI state: https://nextjs.org/docs/app/guides/preserving-ui-state
Link Component: https://nextjs.org/docs/app/api-reference/components/link
useLinkStatus: https://nextjs.org/docs/app/api-reference/functions/use-link-status
usePathname: https://nextjs.org/docs/app/api-reference/functions/use-pathname
useRouter: https://nextjs.org/docs/app/api-reference/functions/use-router
useSearchParams: https://nextjs.org/docs/app/api-reference/functions/use-search-params
useSelectedLayoutSegment: https://nextjs.org/docs/app/api-reference/functions/use-selected-layout-segment
useSelectedLayoutSegments: https://nextjs.org/docs/app/api-reference/functions/use-selected-layout-segments
useParams: https://nextjs.org/docs/app/api-reference/functions/use-params
redirect: https://nextjs.org/docs/app/api-reference/functions/redirect
permanentRedirect: https://nextjs.org/docs/app/api-reference/functions/permanentRedirect
notFound: https://nextjs.org/docs/app/api-reference/functions/not-found
forbidden: https://nextjs.org/docs/app/api-reference/functions/forbidden
unauthorized: https://nextjs.org/docs/app/api-reference/functions/unauthorized
