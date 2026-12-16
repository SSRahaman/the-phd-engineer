# Next.js — App Router file conventions, routing and navigation

This page lists the special files of the `app/` directory, the folder syntax for every routing shape, how params reach a component in version 16, and how links prefetch.

> **Re-read on 2026-12-16:** asynchronous `params` and `searchParams`, the generated prop types,
> the `default.js` rule for parallel routes, link prefetching in 16.4 and 16.5, state kept across
> navigation under Cache Components, and why a layout is the wrong place for an access check.
> **Carried over from the earlier version of this skill and not re-read on that date:** the
> special files table, the routing shapes table and the navigation hooks table. Check a row
> against the official file convention reference before you build on a detail of it.

The App Router is file-system based. Nested folders in `app/` define the URL, and specific file
names map to React's component hierarchy. A folder becomes a public route only when it holds a
`page` file (which renders UI) or a `route` file (an endpoint). That rule is what makes
colocation safe: utilities, tests and components can sit next to a route without being exposed,
because only `page` and `route` open the segment.

## Special files

Each file name has a defined role. Most "how do I" routing questions are answered by picking the
right file.

| File | Role | Key behaviour |
|---|---|---|
| `layout.tsx` | Shell that wraps child segments | Keeps its state and does not re-render when the user moves between its child pages. The root layout is required and renders `<html>` and `<body>`. |
| `page.tsx` | The UI of one route segment | Makes the segment routable. Receives `params` and `searchParams`. |
| `template.tsx` | Like a layout, but remounts on every navigation | For when fresh state on each navigation is what you want, such as an enter animation. |
| `loading.tsx` | Instant loading UI | Wraps the segment in `<Suspense>`. The fallback streams at once while the page's async work resolves. |
| `error.tsx` | Error boundary for the segment | A Client Component that receives `error` and `reset`. It does not catch errors thrown by the layout at the same level: put that boundary one level up. |
| `global-error.tsx` | Root error boundary | Replaces the root layout when the root itself throws, so it renders its own `<html>` and `<body>`. |
| `not-found.tsx` | 404 UI | Rendered when `notFound()` is called or no route matches. |
| `forbidden.tsx`, `unauthorized.tsx` | 403 and 401 UI | Rendered by `forbidden()` and `unauthorized()`. The earlier version of this skill says they need the `authInterrupts` config flag. |
| `default.tsx` | Fallback for a parallel route slot | Rendered for a slot that has no match for the current URL, for example after a full reload. **In version 16 every slot must have one: the build fails without it.** |
| `route.ts` | Endpoint for the segment | Web `Request` in, `Response` out. It cannot share a segment with `page.tsx`. |

**Why layout or template matters:** a layout keeps its subtree mounted, so scroll position, an
open panel or the value of an input survive navigation between sibling pages. A template throws
that away on purpose.

**A layout is not a gate.** It does not re-render on navigation between its children, and it
does not control whether the rest of the route renders. An access check belongs in the data
access layer, called from the page and from every action. See
[`proxy-and-request-boundary.md`](proxy-and-request-boundary.md).

## Routing shapes

| Pattern | Syntax | What it does |
|---|---|---|
| Dynamic segment | `[slug]` | One variable segment. `app/blog/[slug]/page.tsx` serves `/blog/hello`, and the value arrives in `params.slug`. |
| Catch-all | `[...slug]` | Captures the rest of the path as an array. `/shop/a/b` gives `['a', 'b']`. |
| Optional catch-all | `[[...slug]]` | Like catch-all, and also matches the parent path with no segment. |
| Route group | `(marketing)` | Organises files or shares a layout without adding to the URL. |
| Parallel routes | `@analytics` | Renders several independent slots into one layout. Each slot is a prop of the layout. Each needs a `default.tsx`. |
| Intercepting routes | `(.)photo`, `(..)feed` | Renders another route in the current context: a thumbnail opens in a modal over the feed, and a direct link loads the full page. `(.)` is the same level, `(..)` one level up, `(...)` from the root. |
| Private folder | `_components` | Opts the folder out of routing. |

To prerender known paths of a dynamic segment at build time, export `generateStaticParams()`
from it.

## Params and search params in version 16

- `params` and `searchParams` are **Promises**. Synchronous access was removed in version 16.
  `await` them in a Server Component. In a Client Component, read them with React's `use()`, or
  use the navigation hooks below.
- Run `npx next typegen` to generate the helper types, and use them instead of writing prop types
  by hand: `PageProps<'/blog/[slug]'>`, `LayoutProps<'/dashboard'>` and `RouteContext<'/api/items/[id]'>`.
  They follow the folder tree, so they stay right when a route moves.

```tsx
// app/blog/[slug]/page.tsx
export default async function Page(props: PageProps<"/blog/[slug]">) {
  const { slug } = await props.params;
  const { page = "1" } = await props.searchParams;
  return <Article slug={slug} page={Number(page)} />;
}
```

- A value from `params` or `searchParams` is user input. Validate it before it reaches a query.
- Reading `searchParams` ties the page to the request, so that part cannot be prerendered.

## Navigation: links and prefetching

`<Link>` and `useRouter()` move between routes without a full document load, so shared layouts
and their state survive.

- A `<Link>` that enters the viewport prefetches its destination. This is what makes navigation
  feel instant, and it is also why Proxy and any code that runs on a request sees prefetch
  requests as well as real visits.
- `prefetch={false}` turns prefetching off for a link, which suits long lists of rarely used
  links.
- Since 16.4, `await navigation()` (from `next/cache`) inside a component keeps that part out of
  prefetches: it renders only when the user really navigates.
- Since 16.5, `<Link prefetch="navigation">` prefetches everything cached for the target page,
  including the parts behind `await navigation()`. Use it for the one link the user is most
  likely to click next, not for a list.
- **Do not pass a URL that a user can influence to `<Link href>` without checking it.** One of
  the December 2026 advisories is cross-site scripting through a cross-origin `<Link>` prefetch
  with an attacker-influenced target. It is fixed in 16.5.2 and 15.5.31. Checking the scheme and
  the origin of a user-supplied link is right on any version.

Navigation hooks, for Client Components:

| Hook or function | Use |
|---|---|
| `useRouter()` | `push`, `replace`, `refresh`, `back`. Import from `next/navigation`. `next/router` is the Pages Router. |
| `usePathname()` | The current path. |
| `useSearchParams()` | The query string, reactively. |
| `useSelectedLayoutSegment()` and `useSelectedLayoutSegments()` | The active child segment below the calling layout, for highlighting the current tab. |
| `useParams()` | Dynamic params in a Client Component. |
| `redirect()` and `permanentRedirect()` | A redirect from a Server Component, an action or a Route Handler. `notFound()`, `forbidden()` and `unauthorized()` show the matching special file the same way. |

## State across navigation

Keep the state a person set on purpose (an expanded sidebar tree, a filter panel) and reset the
surfaces a click opened for a moment (a dropdown, a command palette). Layouts keep their
subtree's state. A template resets it.

With `cacheComponents: true`, navigation uses React's `<Activity>`: the page the user left stays
mounted and hidden, its state is preserved, and its effects are cleaned up while it is hidden
and run again when it shows. Two consequences:

- An effect that must not run twice, or that holds a connection, has to tolerate being cleaned
  up and started again.
- An element can be in the document and not visible. In end-to-end tests, assert on visibility,
  not on presence.

## Where to check the carried tables

The earlier version of this skill gave these index pages. They were not opened on the check date:
the file conventions reference under `nextjs.org/docs/app/api-reference/file-conventions`, and
the linking and navigating guide under `nextjs.org/docs/app/getting-started`.

## Sources

- https://nextjs.org/docs/app/guides/upgrading/version-16
- https://nextjs.org/blog/next-16-5
- https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheComponents
- https://nextjs.org/docs/app/guides/authentication
- https://nextjs.org/blog/december-2026-security-release
