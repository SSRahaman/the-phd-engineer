---
checked: 2026-12-16
review-days: 30
packages:
  npm:next: 16.5.2
  npm:eslint-config-next: 16.5.2
  npm:@next/codemod: 16.5.2
  npm:react: 19.3.1
  npm:react-dom: 19.3.1
  npm:react-server-dom-webpack: 19.3.1
runtimes:
  node: 20.9 or newer for Next.js 16
  typescript: 5.1 or newer for Next.js 16
  browsers: Chrome 111, Edge 111, Firefox 111, Safari 16.4 or newer
docs:
  - https://nextjs.org/blog/december-2026-security-release
  - https://nextjs.org/support-policy
  - https://nextjs.org/docs/app/guides/upgrading/version-16
  - https://nextjs.org/blog/next-16-5
---
# Next.js — current versions, patched releases and what changed

This page lists the versions read from the official registry on the check date, which releases carry the security fixes, what changed in each release line, and how to check again.

> **Checked 2026-12-16.** Before you rely on a version, default or API below, check the official
> registry, the security posts and the upgrade guide linked at the end. Past 30 days, or when the
> project pins another major, treat this file as a lead, not a fact. Security releases for this
> framework have come about once a month, so a patched version named here goes out of date fast.

| Package | Registry | Version (checked 2026-12-16) | Notes |
|---|---|---|---|
| `next` | npm | 16.5.2 | The framework. Published 2026-12-15 as a security release. The registry also carries a `backport` tag, at 15.5.31, which is the patched release of the 15 line. |
| `eslint-config-next` | npm | 16.5.2 | The lint preset. Version 16 needs ESLint 9 or newer and the flat config format. |
| `@next/codemod` | npm | 16.5.2 | The upgrade codemods. Run with `npx`, not installed. |
| `react` | npm | 19.3.1 | Keep `react` and `react-dom` on the same version. |
| `react-dom` | npm | 19.3.1 | |
| `react-server-dom-webpack` | npm | 19.3.1 | Read because past React Server Components advisories were filed against it. Next.js bundles its own copy; a project rarely installs it directly. |

Other registry tags read on the check date: `rc` 16.5.0-rc.6, `canary` 16.6.0-canary.21,
`next-14` 14.2.35, `next-13` 13.5.11. There is no 15.5.30: the 15 line went from 15.5.29 to 15.5.31.

## Which releases are safe to run

| Line | Status (support policy, read on the check date) | Patched release | Affected by the December 2026 advisories |
|---|---|---|---|
| 16.x | Active LTS | **16.5.2** | every 16.x up to 16.5.1 |
| 15.x | Maintenance LTS. Security releases continue through 31 January 2027. | **15.5.31** | every 15.x up to 15.5.29 |
| 14.x and lower | Unsupported | none | They get no fixes. On the check date the npm advisory database listed 26 advisories against 14.2.35 and 34 against 13.5.11. |

The detail, the advisory list and the commands to check a project are in
[`security-advisories.md`](security-advisories.md).

## What changed recently

The dates are the registry's publish dates for the first release of each line. For 16.0 the notes
come from the version 16 upgrade guide and for 16.5 from its release post. **The release posts of
16.1 to 16.4 were not read on the check date.** What is listed for them is only what the pages
that were read say in passing, so read the posts before you rely on those lines.

- **16.0 (2025-10-22).** `middleware.ts` became `proxy.ts`. Synchronous access to `cookies()`,
  `headers()`, `draftMode()`, `params` and `searchParams` was removed. Turbopack became the
  default for `next dev` and `next build`. Cache Components (`cacheComponents: true`,
  `'use cache'`, `cacheLife`, `cacheTag`, `updateTag`, `refresh`) became stable.
  `revalidateTag` takes a second argument. `next lint`, AMP and runtime config were removed. All
  of it is in [`upgrading-to-16.md`](upgrading-to-16.md).
- **16.1 (2025-12-18).** Not read.
- **16.2 (2026-03-18).** Experimental Subresource Integrity support for Turbopack (from the
  Content Security Policy guide's version table).
- **16.3 (2026-08-03).** The `experimental.viewTransition` flag was removed (upgrade guide).
- **16.4 (2026-10-06).** The `navigation()` function, which keeps content out of a prefetch; an
  experimental garbage collector for Turbopack's disk cache; `eslint-config-next` works with
  ESLint 10; the `experimental.appNewScrollHandler` flag was removed.
- **16.5 (2026-12-02).** Faster and smaller Turbopack builds. `'use cache: remote'` entries can
  be reused across deployments when the function and what it depends on did not change.
  `next build --analyze` writes a bundle report during the build. Turbopack's disk cache cleanup
  is on by default. `<Link prefetch="navigation">` prefetches content that `navigation()` would
  hold back. `next upgrade --ci` sets up a scheduled upgrade workflow. Experimental:
  `experimental.requestInsights`, Route Handlers and Proxy written in Go
  (`experimental.goRoutes`), and a sandboxed image optimizer (`experimental.imgOptSafeMode`). The
  `experimental.lockDistDir` flag was removed.
- **16.5.2 and 15.5.31 (2026-12-15).** Security releases. Eight advisories, six of them high.

## What was read on the check date, and what was carried over

This skill replaces an earlier Next.js skill. Its five older references were kept and corrected
against the pages read on the check date. They were not re-read line by line against the whole
documentation. Each of those five says at its top which parts were re-read.

Read on the check date, at the official site: the December 2026 security release post and three
of its advisories, the support policy, the version 16 upgrade guide, the `proxy.js` file
reference, the data security guide, the authentication guide, the Content Security Policy guide,
the `serverActions` and `cacheComponents` config pages, the `'use cache'` directive, the
revalidating guide, the `updateTag` reference, and the 16.5 release post. The documentation pages
came from the site's stored copies and carry their own "last updated" dates, between 2026-10-12
and 2026-12-15.

## Refresh protocol

1. Read each version from the registry, on the day:
   `npm view next version dist-tags --json`, and the same for every package in the table. This
   reads the registry and installs nothing.
2. Read the security posts published since the last check
   (https://nextjs.org/blog/tag/security lists them). A new one moves the patched release in the
   table above, in [`security-advisories.md`](security-advisories.md), and in the two rules of
   `SKILL.md` that name a version.
3. Do not take `npm audit` as the last word on a release that is days old. On the check date the
   npm advisory database showed no advisory for 16.5.1 and 15.5.29, a day after the vendor had
   published eight.
4. Read the release post of every minor since the last check, and the upgrade guide if the major
   changed.
5. Update the table, the `packages:` lines above, both dates, and "What changed recently". Then
   run `npm run check-skills`.

## Sources of truth

- https://nextjs.org/blog/december-2026-security-release
- https://nextjs.org/support-policy
- https://nextjs.org/docs/app/guides/upgrading/version-16
- https://nextjs.org/blog/next-16-5
- https://nextjs.org/docs/app/guides/content-security-policy
