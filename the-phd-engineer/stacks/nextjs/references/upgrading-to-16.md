# Next.js — upgrading to version 16

This page lists what version 16 requires, the codemods that do the mechanical part, every breaking change from the official upgrade guide, and the order to work in.

## Before you start

- **Requirements:** Node.js 20.9 or newer, TypeScript 5.1 or newer, and browsers Chrome 111,
  Edge 111, Firefox 111 and Safari 16.4 or newer.
- **Go to the patched release, not to 16.0.** The target is the newest 16.x patch. On the check
  date that was 16.5.2. See [`versions.md`](versions.md).
- **A project on 14 or lower is unsupported today.** The upgrade guide for each major is the
  path. Do not skip reading the guide for 15: asynchronous request APIs arrived there with a
  temporary synchronous fallback, and 16 removed the fallback.
- **Work on a clean branch.** The codemods rewrite files across the project.

## The codemods

| Command | What it does |
|---|---|
| `npx @next/codemod@canary upgrade latest` | Bumps the packages and runs the codemods that apply: moves the Turbopack config, replaces `next lint` with the ESLint CLI, renames `middleware` to `proxy`, removes `unstable_` prefixes from APIs that became stable, removes `experimental_ppr`. |
| `npx @next/codemod@canary next-async-request-api .` | Rewrites synchronous `cookies()`, `headers()`, `draftMode()`, `params` and `searchParams` to the awaited form. |
| `npx @next/codemod@canary middleware-to-proxy .` | Renames the file and the function. |
| `npx @next/codemod@canary next-lint-to-eslint-cli .` | Moves the lint script to the ESLint CLI. |
| `npx next typegen` | Generates the `PageProps`, `LayoutProps` and `RouteContext` helper types for the awaited props. |

The guide also offers `npx next@canary upgrade --agent=latest`, which hands the upgrade to a
coding agent. Whichever you use, read the whole diff: the codemods do the mechanical part and
leave the cases they cannot decide, and those cases are the work that is left.

## Breaking changes

### Request data is asynchronous, with no fallback

`cookies()`, `headers()` and `draftMode()` return Promises. So do the `params` and `searchParams`
props of pages, layouts, route handlers and the metadata functions, the `params` and `id` passed
to the image functions (`opengraph-image`, `twitter-image`, `icon`, `apple-icon`), and the `id`
passed to a sitemap function.

```tsx
// app/blog/[slug]/page.tsx
export default async function Page(props: PageProps<"/blog/[slug]">) {
  const { slug } = await props.params;
  const query = await props.searchParams;
  return <h1>{slug}</h1>;
}
```

### `middleware.ts` is `proxy.ts`

The file and the function are renamed, the runtime is Node.js and cannot be configured, and the
Edge runtime is not supported in `proxy`. Keep the file as `middleware.ts` only when the code
must stay on the Edge runtime. `skipMiddlewareUrlNormalize` is now `skipProxyUrlNormalize`. The
rename is also the moment to move any real authorization out of the file:
[`proxy-and-request-boundary.md`](proxy-and-request-boundary.md).

### Turbopack is the default bundler

- `next dev` and `next build` use Turbopack. A project with a custom `webpack` function in
  `next.config` **fails `next build`** until it either moves that configuration to Turbopack or
  opts out with `next build --webpack` (and `next dev --webpack`).
- `experimental.turbopack` moved to a top-level `turbopack` key.
- Aliases go in `turbopack.resolveAlias`. Sass imports from `node_modules` no longer take the
  `~` prefix.
- The filesystem cache for development is on by default.
- `next dev` writes to `.next/dev`, so a development server and a build no longer fight over
  one folder.

### Caching APIs

- `revalidateTag(tag)` with one argument is deprecated and is a type error in TypeScript. Write
  `revalidateTag(tag, 'max')`, or use `updateTag(tag)` inside a Server Action when the person who
  made the change must see it at once.
- `cacheLife` and `cacheTag` are stable: drop the `unstable_` prefix.
- The Partial Prerendering flags (`experimental.ppr`, `experimental_ppr` on a route) are removed.
  The model is turned on with `cacheComponents: true`. `experimental.dynamicIO` and
  `experimental.useCache` are removed for the same reason.
- `refresh()` is new: it refreshes the client router from a Server Action.

Turning `cacheComponents` on is a separate, larger step than the version upgrade. Do the upgrade
first, ship it, and move to Cache Components afterwards. The model is in
[`rendering-data-and-caching.md`](rendering-data-and-caching.md).

### `next/image`

| Change | What to do |
|---|---|
| A local image with a query string needs `images.localPatterns` with a `search` entry | Add the pattern, or drop the query string. |
| `images.minimumCacheTTL` default went from 60 seconds to 4 hours (14400) | Set it if the application relied on the short default. |
| `16` was removed from the default `images.imageSizes` | Add it back only if 16-pixel images are really served. |
| `images.qualities` defaults to `[75]`; a `quality` outside the list is not served as written | List the qualities the application uses. |
| `images.dangerouslyAllowLocalIP` is off by default | Leave it off. It exists for private networks only. |
| `images.maximumRedirects` defaults to 3 | Raise it only for a source that needs it. |
| `next/legacy/image` and `images.domains` are deprecated | Use `next/image` and `images.remotePatterns`. |

### Routing and rendering

- Every parallel route slot needs a `default.js`. A build fails without one.
- The App Router brings the React 19.2 features: View Transitions, `useEffectEvent` and
  `<Activity>`. Read the React version the project resolves from its lockfile, not from here.
- `reactCompiler: true` is stable and needs `babel-plugin-react-compiler` installed. It is not
  turned on by default.
- Next.js no longer overrides `scroll-behavior` during navigation. To get the old behaviour back,
  put `data-scroll-behavior="smooth"` on the `<html>` element.

### Linting

- `next lint` is removed, and `next build` no longer runs the linter. Add `eslint` to the build
  pipeline yourself, or lint stops happening without anyone noticing.
- The `eslint` option in `next.config` is removed.
- `eslint-config-next` 16 uses the flat config format and needs ESLint 9 or newer. From 16.4 it
  works with ESLint 10. It brings `eslint-plugin-react-hooks` 7, whose
  `react-hooks/set-state-in-effect` rule will flag existing code.

### Removed

- AMP support, with its APIs and its configuration.
- `serverRuntimeConfig` and `publicRuntimeConfig`. Read environment variables instead. For a
  value that must be read at request time and not baked in at build, call `await connection()`
  before reading `process.env`.
- Several `devIndicators` options. Read the guide for the list before you delete one.
- `unstable_rootParams`. The replacement is the `next/root-params` module.
- Flags removed in later minors: `experimental.viewTransition` (16.3), `experimental.appNewScrollHandler`
  (16.4), `experimental.lockDistDir` (16.5).

## The order that works

1. Read the installed version (`npm ls next`) and the Node.js version. Fix Node first.
2. On a clean branch, run the `upgrade` codemod. Commit what it did, alone.
3. Run `npx next typegen`, then the type checker. Fix by hand every awaited-props error that the
   codemod did not rewrite.
4. Run `next build`. Fix what it stops on: a `webpack` function, a missing `default.js`, an
   image setting.
5. Put the linter back into the pipeline with the ESLint CLI.
6. Search for what no tool reports: `revalidateTag(` with one argument in JavaScript files,
   `publicRuntimeConfig`, `next/legacy/image`, `images.domains`, a `~` in a Sass import.
7. Rename `middleware.ts`, and review what it was trusted to do.
8. Run the project's tests and open the application. Say what you looked at and what you could
   not.

## Sources

- https://nextjs.org/docs/app/guides/upgrading/version-16
- https://nextjs.org/docs/app/api-reference/file-conventions/proxy
- https://nextjs.org/support-policy
