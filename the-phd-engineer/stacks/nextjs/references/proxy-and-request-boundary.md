# Next.js — proxy.ts and where the request boundary really is

This page says what `proxy.ts` (the file that was `middleware.ts`) is for, what it must not be trusted to do, how its matcher works, and where authentication and authorization belong instead.

## What changed, in one paragraph

In version 16 `middleware.ts` was renamed `proxy.ts` and its function `proxy`. The file sits in
the project root, or in `src/` when the project uses it, next to `app/`. A project has one. It
runs on the Node.js runtime. The `runtime` config option is not available in a Proxy file, and
setting it throws. The Edge runtime is not supported in `proxy`. A project that must keep running
that code on the Edge runtime keeps the file named `middleware.ts`. The codemod is
`npx @next/codemod@canary middleware-to-proxy .`, and the config flag
`skipMiddlewareUrlNormalize` became `skipProxyUrlNormalize`.

```ts
// proxy.ts
import { NextResponse, type NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)"],
};
```

The function is the default export or a named export called `proxy`.

## Proxy is a router, not a lock

The vendor's own words, from three pages read on the check date:

- The proxy guide: Proxy is not meant for slow data fetching, and it should not be used as a full
  session management or authorization solution.
- The December 2026 security post: Proxy is not an authorization boundary, and from that release
  on a bypass of it is not classified as a vulnerability.
- The `proxy.js` reference: always verify authentication and authorization inside each Server
  Function rather than relying on Proxy alone.

Three facts make this more than advice.

1. **A matcher that excludes a path also skips the Server Actions on that path.** Server
   Functions are not separate routes. They are handled as `POST` requests to the route where
   they are used. Exclude `/dashboard/public` from the matcher and every action used on that
   page runs with no Proxy in front of it.
2. **Proxy runs before the route is known to be yours.** It sees a URL and headers. It cannot
   know which row of the database the request will touch, so it cannot check ownership.
3. **Bypasses keep being found.** One of the December 2026 advisories is an authorization bypass
   through duplicate query parameters. The vendor fixed it and, in the same post, said it will no
   longer treat that class as a vulnerability.

So Proxy does the cheap, early work, and the real check lives next to the data.

## What Proxy is good for

- Redirects and rewrites that depend on the request: locale, an old URL scheme, an A/B bucket.
- An **optimistic** sign-in check: read the session cookie, and when there is none send the
  browser to the sign-in page. This is a convenience for people, not a defence against attackers.
- Headers for every response, such as a Content Security Policy with a per-request nonce.
- Protecting static routes that share data between users (content behind a paywall), which have
  no request-time code of their own. Even here the page should hold nothing a missing check
  would expose.

Keep it fast. It runs on every matched request, prefetches included, so read the cookie and
decide. Do not query the database there.

## Where the secure check goes

In a data access layer: one server-only module that every read and every write goes through.

```ts
// app/lib/dal.ts
import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { decrypt } from "@/app/lib/session";

export const verifySession = cache(async () => {
  const cookie = (await cookies()).get("session")?.value;
  const session = await decrypt(cookie);
  if (!session?.userId) redirect("/login");
  return { userId: session.userId };
});
```

- Every function in the layer calls `verifySession()` first, then checks that this user may
  touch this record, then returns only the fields the screen needs.
- React's `cache` removes duplicate calls **within one render**. Server Actions and Route
  Handlers are not part of a render, so there the wrapper does nothing and every call runs the
  function. That is correct: an action must check every time.
- Call the layer from pages, from leaf components, from every Server Action and from every Route
  Handler. Client Components cannot import it. A parent Server Component reads what they need
  and passes it down as props.

## Do not put the check in a layout

Two reasons, both from the authentication guide:

- Layouts do not re-render on navigation between their child pages, so a check in a layout does
  not run on every route change.
- A layout does not control whether the rest of the route renders. Route segments and parallel
  route slots are rendered by the router, so a layout that hides or swaps them does not stop them
  from running or from appearing in the payload sent to the browser.

Returning `null` from a layout or a top-level component for a signed-out user is the single-page
habit that fails here: nested segments and Server Actions stay reachable.

## The matcher

- `config.matcher` takes a string, an array, or objects with `source`, `locale`, `has` and
  `missing`. The values must be constants: they are read at build time.
- Without a matcher, Proxy runs on every request, static files and images included.
  `_next/data` routes are always covered, even when the matcher excludes them, so a page and its
  data cannot be protected differently by accident.
- For authentication the vendor recommends running Proxy on all routes and deciding inside the
  function, not carving paths out with the matcher (see fact 1 above).
- For a Content Security Policy, skip prefetches and static assets:

```ts
export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
```

## Where Proxy sits in a request

In order: `headers` from `next.config`, then `redirects` from `next.config`, then Proxy, then
`beforeFiles` rewrites, then the filesystem routes (`public/`, `_next/static/`, pages and app
routes), then `afterFiles` rewrites, then dynamic routes, then `fallback` rewrites.

## Passing data on

- `NextResponse.next({ request: { headers } })` changes the headers the **application** sees.
- `NextResponse.next({ headers })` changes the headers the **browser** gets back.

Mixing the two up is how an internal header ends up sent to every visitor. A request header set
by Proxy is also not proof of anything once the request reaches a Server Action that the matcher
skipped, so do not use "Proxy set this header" as an authorization signal.

Other things to know: `'use cache'` and `'use server'` have no effect inside Proxy, `fetch`
cache options do not cache there, `event.waitUntil()` is best effort, and Proxy is not supported
in a static export.

## Testing a matcher

The framework ships an experimental helper for unit tests, in `next/experimental/testing/server`:
`unstable_doesMiddlewareMatch({ config, nextConfig, url })` answers whether Proxy would run for
a URL, and `isRewrite` and `getRewrittenUrl` inspect a response. The names still say middleware
and are marked unstable, so check them in the installed version before relying on them.

A matcher test is worth having for one reason: it proves that the paths you believe are covered
are covered. It proves nothing about authorization, which is tested where it lives, in the data
access layer and in each action.

## Sources

- https://nextjs.org/docs/app/api-reference/file-conventions/proxy
- https://nextjs.org/docs/app/guides/authentication
- https://nextjs.org/docs/app/guides/content-security-policy
- https://nextjs.org/docs/app/guides/upgrading/version-16
- https://nextjs.org/blog/december-2026-security-release
