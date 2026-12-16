# Next.js — security advisories and how to stay patched

This page says which Next.js releases carry the security fixes, what the December 2026 advisories are and how to work around each one that can be worked around, and how to check a project on the day.

> **Checked 2026-12-16.** This framework has had a security release about once a month in 2026.
> The patched versions below were right on the check date and will be wrong after the next
> release. Read the vendor's security posts before you tell anyone a version is safe.

## The rule

Run the newest patch of a supported line, and check the vendor's own security posts, not only
`npm audit`.

| Line | Patched release on the check date | Install |
|---|---|---|
| 16.x (Active LTS) | 16.5.2 | `npm install next@16.5.2` |
| 15.x (Maintenance LTS, security fixes through 31 January 2027) | 15.5.31 | `npm install next@15.5.31` |
| 14.x and lower | none: unsupported | Plan the move to 16. See [`upgrading-to-16.md`](upgrading-to-16.md). |

Move `eslint-config-next` with `next`, so the two stay on the same version.

## Check a project

```sh
npm ls next                                # the version that is really installed
npm view next version dist-tags --json     # the newest release and the backport tag
npm audit                                  # the npm advisory database's view
```

`npm ls next` matters more than `package.json`: a range such as `^16.4.0` says what is allowed,
the lockfile says what is installed, and a deployed container may hold neither.

**`npm audit` can be a day or more behind the vendor.** On the check date the npm advisory
database listed nothing against 16.5.1 or 15.5.29, although the vendor had published eight
advisories against them the day before. For a release that is days old, the vendor's post is the
authority. The post is linked at the end.

## The December 2026 security release (published 2026-12-15)

Fixed in 16.5.2 and 15.5.31. The ranges are the vendor's.

| Advisory | Severity | What it is | Affected | Workaround before upgrading |
|---|---|---|---|---|
| GHSA-4f2j-f7g9-g3gf | High | Platform credentials can be disclosed through Server Action redirect chains (App Router). | 16.0.0 to 16.5.1; 13.0.0 to 15.5.29 | None. Upgrade. |
| GHSA-rq6j-fh97-5944 | High | A `distDir` that overlaps a folder served as static files exposes build output, including the Server Action encryption keys. | 16.0.0 to 16.5.1; 15.0.0 to 15.5.29 | Do not set `distDir` to a location inside `public/` or inside any other folder that is served statically. |
| GHSA-88fg-wmqf-r2vf | High | Denial of service without signing in: a `HEAD` request to a streaming Route Handler that exports `GET` but not `HEAD`, where the producer keeps producing. Self-hosted servers. | 16.0.0 to 16.5.1; 15.5.0 to 15.5.29 | Export a `HEAD` handler from streaming Route Handlers that returns a response without a body. |
| GHSA-v7pf-f7p7-pj9g | High | Cross-site scripting through a cross-origin `<Link>` prefetch when the target is influenced by an attacker. | Not read: the advisory page could not be opened on the check date. | Not read. |
| GHSA-8887-pcm3-cj28 | High | Image Optimization denial of service with a crafted TIFF. | Not read. | Not read. |
| GHSA-7v27-pfr2-q832 | High | Image Optimization denial of service with a PNG of extreme aspect ratio. | Not read. | Not read. |
| GHSA-v3w4-h9c5-whmh | Medium | Authorization bypass in middleware or proxy through duplicate query parameters. | Not read. | Authorize next to the data. See [`proxy-and-request-boundary.md`](proxy-and-request-boundary.md). |
| GHSA-ccxq-p9j9-rxm5 | Medium | Turbopack's font fetching trusts compromised certificate authorities. | Not read. | Not read. |

The post showed no CVE numbers on the check date.

### The two workarounds, as code

A streaming Route Handler with its own `HEAD`:

```ts
// app/api/events/route.ts
export function HEAD() {
  return new Response(null, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

export function GET(request: Request) {
  const stream = new ReadableStream({ /* pushes events until the client leaves */ });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}
```

Without the `HEAD` export the framework answers a `HEAD` by running `GET` and discarding the
body. When the producer pushes without waiting for a reader, every `HEAD` leaves a stream filling
memory. Keep the handler after upgrading: it costs nothing and makes the route safe on any
version.

A build folder that is never served:

```ts
// next.config.ts
const nextConfig = {
  distDir: ".next",          // or another private folder beside it
  // never: distDir: "public/build"
};
```

## The vendor's change of position on Proxy

In the same post the vendor wrote that, starting with this release, bypasses of Proxy (the file
that was middleware) are no longer classified as vulnerabilities, because Proxy is not an
authorization boundary. It asks for authorization checks close to the data: in Server
Components, Server Actions, Route Handlers or a data access layer.

What that means for a review: an application whose only access check is in `proxy.ts` or
`middleware.ts` has no access check the vendor will defend. Treat it as a finding, whatever the
version. The pattern to move to is in
[`proxy-and-request-boundary.md`](proxy-and-request-boundary.md) and
[`server-actions-security.md`](server-actions-security.md).

## Earlier advisories

They were not re-read one by one on the check date. What was read is the count the npm advisory
database gives for single versions: none for 16.4.5 and later, seven for 16.4.4, three for
15.5.28, 26 for 14.2.35 and 34 for 13.5.11. The lesson is the same for all of them: an old patch
of a supported line is not a supported release.

## When you find an unpatched project

1. Say it first, with the installed version, the patched version and the date you checked.
2. Apply the workarounds that exist, in the same change, so the project is safer even if the
   upgrade is delayed.
3. Upgrade on a branch: a patch release inside the same minor line should need no code change.
   Run the project's tests and its build.
4. A deployed application is patched when it is redeployed, not when the lockfile changes. Say
   who has to redeploy.

## Sources

- https://nextjs.org/blog/december-2026-security-release
- https://nextjs.org/support-policy
