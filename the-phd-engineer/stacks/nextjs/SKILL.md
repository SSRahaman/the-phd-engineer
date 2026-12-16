---
name: nextjs
description: >-
  Use this when building, reviewing, upgrading or securing a Next.js application: the App Router
  (the app/ directory, React Server Components, 'use client' and 'use server', layouts, pages,
  Route Handlers, Server Actions), Cache Components ('use cache', cacheLife, cacheTag, updateTag,
  revalidateTag), proxy.ts (the file that was middleware.ts), next/image, next/font, metadata and
  sitemaps, next.config, Turbopack, the Pages Router and the move to version 16. Use it whenever
  the project depends on next or the user mentions Next.js, Server or Client Components, caching
  or revalidation, middleware, a Next.js security advisory or an upgrade, even if they do not say
  best practice. Version 16 renamed middleware to proxy, removed synchronous request APIs and made
  Turbopack the default, and the security release of December 2026 patched every earlier 16.x and
  15.x release, so remembered habits and remembered version numbers are both unsafe here.
---

# Next.js — the App Router written for version 16, on a release that has the security fixes

> **Versions checked 2026-12-16.** APIs and defaults in this stack move. Before you rely on a
> version, a default or an API shape from this skill, open
> [`references/versions.md`](references/versions.md). If it is more than 30 days old,
> or the project pins another major, check the official registry and the official changelog first.
> When this skill and the live docs disagree, the live docs win, and you say so in the log.

This skill covers writing, reviewing, upgrading and securing a Next.js application. The App
Router is the default subject. The Pages Router is covered for maintenance and migration. The
goal is code that is right in three places where Next.js differs most from a plain React
application and where the expensive bugs live: the line between server and browser, caching, and
who is allowed to do what. It does not teach React itself (hooks, state, effects are the `react`
skill's subject) or TypeScript.
Visual design decisions: consult `ui-ux-pro-max`. The project's own design system, house components and tokens win over both.

**Find the major and the patch before anything else.** Run `npm ls next` and read the lockfile.
Two answers change everything that follows:

- **Is it on a patched release?** On the check date those were **16.5.2** for the 16 line and
  **15.5.31** for the 15 line. Anything lower on those lines is affected by published advisories,
  and version 14 and below get no fixes at all. If the project is below, say so first, before any
  other finding. The list and the commands are in
  [`references/security-advisories.md`](references/security-advisories.md). Check
  [`references/versions.md`](references/versions.md) for its date: this framework has shipped a
  security release about once a month.
- **Which major?** Version 16 removed APIs that version 15 only warned about. Code written from
  memory of an older major fails the build or, worse, runs with a gap in it.

Then find which caching model the project uses (search for `cacheComponents`, `"use cache"` and
`unstable_cache`), and follow that one. Mixing the two models is a common source of stale pages.

## The mental models that prevent the expensive bugs

1. **Server Components are the default, and `'use client'` is a boundary, not a label.** Every
   component under `app/` runs on the server unless its file, or a file that imports it, starts
   with `'use client'`. That directive is an entry point to the browser bundle: the component and
   **everything it imports** ship to the browser. Keep it at the leaves, on the small interactive
   pieces, and leave data fetching, layout and composition on the server.

2. **A Client Component can wrap server-rendered content.** Pass Server Components to it as
   `children` or another prop. A client shell with a server filling keeps interactivity local
   without moving the data layer into the browser.

3. **Fetch where the data is used.** Await in the Server Component that renders it, together
   with `Promise.all` where the requests are independent. Identical `fetch` calls in one render
   pass are made once, so there is no reason to pass data down through props or to add a client
   store only to avoid a duplicate request.

4. **Request data is asynchronous, and reading it makes that part dynamic.** In version 16
   `params`, `searchParams`, `cookies()`, `headers()` and `draftMode()` are Promises with no
   synchronous fallback. Reading one ties that subtree to the request, so it cannot be
   prerendered. Do it low in the tree, inside `<Suspense>`. With Cache Components on, dynamic
   work that blocks the static shell is an error: the framework is showing you where the seam
   between static and dynamic belongs.

5. **Nothing is cached until you say so, and you invalidate by tag.** `'use cache'` marks a
   function or component. Its arguments and closed-over values are the key. Give it a lifetime
   with `cacheLife` and a label with `cacheTag`. After a user's own write, call `updateTag` in the
   Server Action so they see it at once. For a background change, call
   `revalidateTag(tag, "max")`. A cached function cannot read cookies or headers: read them
   outside and pass what identifies the data as an argument, or one user's data is served to
   another.

6. **A Server Action and a Route Handler are public endpoints.** A function marked `'use server'`
   looks like a local call and is reachable by a direct POST from anyone, with any arguments.
   Every action and every `route.ts` handler verifies the session, validates its input and
   checks that this user may touch this record, itself.

7. **`proxy.ts` is a router, not a lock.** The file that was `middleware.ts` is for redirects,
   rewrites and headers. In December 2026 the vendor stated that it is not an authorization
   boundary and that it no longer treats a Proxy bypass as a vulnerability. A layout is not a
   gate either: it does not re-render on navigation and does not decide whether the page below it
   renders. **The check that counts sits next to the data**, in a data access layer that every
   page, action and handler calls.

## The rules that matter most

1. **Stay on a patched release.** Check the project's version against
   [`references/versions.md`](references/versions.md) at the start of any security-relevant
   work, and re-check the vendor's security posts when that file is older than 30 days. On the
   day after the December 2026 release the npm advisory database did not list it yet, so
   `npm audit` passing is not the answer.
2. **Authorize next to the data.** One server-only module verifies the session and returns only
   the fields the view needs. Pages, actions and handlers call it. Proxy may redirect a visitor
   with no session cookie for a better experience, and nothing may rely on that redirect. See
   [`references/proxy-and-request-boundary.md`](references/proxy-and-request-boundary.md).
3. **Treat every action and handler as an API.** Verify, validate with a schema, check
   ownership, return the minimum, and rate-limit what is costly. Do not change data in a render
   or in a `GET`. See [`references/server-actions-security.md`](references/server-actions-security.md).
4. **Keep `'use client'` at the leaves.** Interactive widgets are client. Pages, layouts and data
   fetching stay on the server.
5. **Never let a secret reach the browser.** Anything named `NEXT_PUBLIC_` is written into the
   client bundle. Put `import "server-only"` in modules that touch secrets or the database, and
   return a shaped object, not the database row, to anything that renders.
6. **Await request data, and type it from the route.** `await props.params`. Use `PageProps`,
   `LayoutProps` and `RouteContext` from `npx next typegen` instead of hand-written prop types.
7. **Make the static and dynamic seam explicit.** Wrap request-time work in `<Suspense>` with a
   real fallback, so the shell is served at once.
8. **Cache deliberately.** Every `'use cache'` has an explicit `cacheLife` and a `cacheTag`. Pass
   the identity of the data as an argument. `updateTag` after the user's own write,
   `revalidateTag(tag, "max")` elsewhere. Never cache a mutation.
9. **A streaming `GET` handler exports `HEAD`.** And the build folder is never inside `public/`
   or any served folder. Both come from published advisories and both are right on any version.
10. **Use the built-in components for images, fonts and scripts,** and list remote image hosts
    narrowly in `images.remotePatterns`. The image optimizer fetches what the patterns allow.
    See [`references/optimization-metadata-and-seo.md`](references/optimization-metadata-and-seo.md).
11. **Do SEO through file conventions:** `generateMetadata`, `opengraph-image`, `robots.ts`,
    `sitemap.ts`, and `generateSitemaps` past 50,000 URLs.
12. **Upgrade on a clean branch with the codemods, and migrate routers one route at a time.**
    Never both in one change. See [`references/upgrading-to-16.md`](references/upgrading-to-16.md)
    and [`references/pages-router-and-migration.md`](references/pages-router-and-migration.md).

## Workflow: building or changing an App Router feature

1. **Read first.** The version and patch, the caching model, where the project keeps its data
   access layer and how its existing actions verify a session. Follow that precedent. If there
   is no data access layer, say so and propose one before adding a third way to check access.
2. **Place the route with file conventions.** A segment is public only with `page.tsx` or
   `route.ts`. Add `layout.tsx` for a shell that persists, `loading.tsx` for a streamed skeleton,
   `error.tsx` for an error boundary. Every parallel slot needs a `default.tsx`. The full table
   is in [`references/app-router-and-routing.md`](references/app-router-and-routing.md).
3. **Decide server or client per component.** Default to server. `'use client'` only for state,
   effects, event handlers or browser APIs, at the leaf.
4. **Fetch on the server, in parallel, close to where it renders,** through the data access
   layer. Wrap slow or request-time parts in `<Suspense>`. Details:
   [`references/rendering-data-and-caching.md`](references/rendering-data-and-caching.md).
5. **Mutate with a Server Action.** Verify, validate, check ownership, write, then `updateTag`.
   Use `useActionState` and `useOptimistic` on the client for pending and optimistic states.
6. **Add images, fonts and metadata** with the built-in components and file conventions.
7. **Verify.** `next build` reports the static and dynamic split and, with Cache Components, the
   places that need `<Suspense>`. It does not run a linter in version 16, so run ESLint and the
   type check yourself. Then break each protection once: call the action with no session and
   with another user's id, and confirm it refuses.

## Security checklist

- [ ] `npm ls next` shows a patched release for its line, checked against a `versions.md` that is
      under 30 days old or against the vendor's security posts.
- [ ] Every Server Action and Route Handler verifies the session and checks ownership inside
      itself. None relies on Proxy, a layout or a hidden button.
- [ ] Input to every action and handler is validated with a schema, including values that came
      from `params`, `searchParams`, hidden form fields and bound arguments.
- [ ] Data access is in server-only modules that return shaped objects, not rows.
- [ ] No secret is in a `NEXT_PUBLIC_` variable or passed as a prop to a Client Component.
- [ ] No cached function returns per-user data without that user's identity in its arguments.
- [ ] `proxy.ts` has a matcher, and the matcher does not exclude a path that holds an action or a
      handler on the assumption that Proxy protects it.
- [ ] A streaming `GET` handler has its own `HEAD`. `distDir` is not under a served folder.
- [ ] `images.remotePatterns` lists exact hosts. `dangerouslyAllowSVG` and
      `dangerouslyAllowLocalIP` are off, or the reason is written down.
- [ ] Behind a reverse proxy or on several instances: `experimental.serverActions.allowedOrigins`
      and `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` are set on purpose.
- [ ] A Content Security Policy exists, and the choice between a nonce (dynamic rendering) and a
      static policy was made with the owner. See
      [`references/config-turbopack-and-security.md`](references/config-turbopack-and-security.md).
- [ ] A link target that a user can influence is checked for scheme and origin before it reaches
      `<Link href>` or `redirect()`.

## Testing

- Test the functions a Server Component calls directly. Unit runners have limited support for
  async Server Components, so cover the rendered page end to end.
- Test each action as an endpoint: no session, wrong user, invalid input, then the happy path.
- Test the proxy matcher with the helpers in `next/experimental/testing/server`.
- With Cache Components, assert on visibility, not presence: a page the user left can stay
  mounted and hidden.
- After an upgrade, `next build` is the first test. A removed API fails there, not at run time.

## Reference files

Read the one that matches the task. Do not load them all.

- [`references/versions.md`](references/versions.md) — versions read from the registry on the check date, the patched releases, what changed in 16.0 to 16.5, and how to check again.
- [`references/security-advisories.md`](references/security-advisories.md) — the December 2026 security release, how to check a project, the two workarounds as code, and what to do with an unpatched project.
- [`references/proxy-and-request-boundary.md`](references/proxy-and-request-boundary.md) — `proxy.ts`, why it is not an authorization boundary, the data access layer, the matcher, and passing headers on.
- [`references/server-actions-security.md`](references/server-actions-security.md) — the shape of a safe action, what the framework does and does not protect, origins, the encryption key, taint, and an audit list.
- [`references/app-router-and-routing.md`](references/app-router-and-routing.md) — special files, routing shapes, async params and generated types, links and prefetching, and state across navigation.
- [`references/rendering-data-and-caching.md`](references/rendering-data-and-caching.md) — Server and Client Components, fetching, Cache Components, `cacheLife` profiles, invalidation, the older caching model, Route Handlers and streaming.
- [`references/optimization-metadata-and-seo.md`](references/optimization-metadata-and-seo.md) — `next/image` and what version 16 changed in it, fonts, scripts, CSS, metadata, social images and sitemaps.
- [`references/config-turbopack-and-security.md`](references/config-turbopack-and-security.md) — `next.config`, removed options, Turbopack, environment variables, Content Security Policy, debugging and testing.
- [`references/upgrading-to-16.md`](references/upgrading-to-16.md) — requirements, codemods, every breaking change, and the order that works.
- [`references/pages-router-and-migration.md`](references/pages-router-and-migration.md) — keeping a `pages/` application healthy, static exports, and moving to the App Router route by route.

Each reference says at its top which parts were re-read on the check date and which were carried
over from an earlier version of this skill, and ends with the official pages it was read from.

## Scope note

This skill is for building and reviewing product features. It does not cover writing a hosting
adapter or serving a prerendered shell from your own CDN: those are exact contracts, so read the
vendor's adapter and CDN documentation for them and do not improvise. It recommends no
authentication library: the project's existing session mechanism wins, and the rule that does
not change is where the check sits.
