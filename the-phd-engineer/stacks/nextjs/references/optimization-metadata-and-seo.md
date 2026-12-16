# Next.js — images, fonts, scripts, CSS, metadata and SEO

This page covers the built-in components that protect loading speed and layout stability, what version 16 changed in `next/image`, and the file conventions for metadata, social images and sitemaps.

> **Re-read on 2026-12-16:** the version 16 changes to `next/image`, the asynchronous `id` and
> `params` in sitemap and image functions, and the two image optimizer advisories of December
> 2026.
> **Carried over from the earlier version of this skill and not re-read on that date:** fonts,
> scripts, CSS, metadata, social images, robots, manifest, JSON-LD and the sitemap size limit.
> Check a detail against the official docs before you build on it.

Next.js ships components for the things that most often hurt Largest Contentful Paint and
Cumulative Layout Shift. Use them instead of writing your own: they exist because the plain
approach makes those numbers worse.

## Images: `next/image`

`next/image` serves modern formats, builds a responsive `srcset`, lazy-loads below the fold, and
reserves space so the page does not jump when the image arrives. To reserve space it needs
dimensions: explicit `width` and `height`, or `fill` inside a sized and positioned parent, or a
statically imported file whose size is read at build time.

- Mark the image that is the largest thing in the first screen (usually the hero) so it is not
  lazy-loaded. The earlier version of this skill names the `priority` prop for that. Check the
  image component reference for the current name before you add it.
- Give `sizes` with `fill` and with responsive layouts, so the browser picks the right width.
- A remote image needs its host listed under `images.remotePatterns`. This is a security
  boundary: without it your optimizer is an open proxy that fetches and resizes anything.

### What version 16 changed

| Setting or behaviour | Version 16 |
|---|---|
| Local image with a query string | Needs `images.localPatterns` with a matching `search`. |
| `images.minimumCacheTTL` | Default went from 60 seconds to 4 hours. |
| `images.imageSizes` | `16` was removed from the default list. |
| `images.qualities` | Default is `[75]`. List every other value you use. |
| Local IP addresses | The optimizer refuses them unless `images.dangerouslyAllowLocalIP` is set. Leave it off outside a private network. |
| Redirects | The optimizer follows at most 3, set by `images.maximumRedirects`. |
| `next/legacy/image` | Deprecated. Use `next/image`. |
| `images.domains` | Deprecated. Use `images.remotePatterns`. |

After an upgrade, look at the pages with the most images: a `quality` you did not list, a query
string on a local image, or an image behind a redirect chain can stop loading.

### The optimizer is an attack surface

Two of the December 2026 advisories are denial of service through the image optimizer, one with
TIFF input and one with a PNG of extreme aspect ratio. Both are fixed in 16.5.2 and 15.5.31.
What follows from them on any version:

- Stay on a patched release. See [`security-advisories.md`](security-advisories.md).
- Keep `remotePatterns` as narrow as the product allows: exact hosts, and a path prefix where one
  exists. A wide pattern lets anyone hand your server an image of their choosing.
- Do not turn on `dangerouslyAllowSVG` or `dangerouslyAllowLocalIP` without a written reason.
- 16.5 added an experimental `imgOptSafeMode` option. Read the release post before you rely on it.

## Fonts: `next/font`

`next/font` hosts the font files on your own origin at build time. A Google font is downloaded
during the build, so the browser makes no request to Google at run time. It also reserves the
font's metrics, so text does not shift when the font loads. Load a font once in the root layout
and expose it as a CSS variable or a class name. Prefer a variable font, and subset to the
characters you need.

## Scripts: `next/script`

Third-party scripts are the usual cause of a blocked main thread. `next/script` lets you say when
each one loads with `strategy`:

| Strategy | Loads | Use for |
|---|---|---|
| `beforeInteractive` | Before hydration, blocking | The rare script that must run first, such as a consent check. |
| `afterInteractive` (default) | After the page is interactive | Analytics, tag managers. |
| `lazyOnload` | When the browser is idle | Chat widgets, low-priority embeds. |

Default to `afterInteractive`, push what is not essential to `lazyOnload`, and keep
`beforeInteractive` for the script that truly must run first. Under a nonce-based Content
Security Policy, pass the nonce to `<Script>`. See
[`config-turbopack-and-security.md`](config-turbopack-and-security.md).

## CSS

- **Tailwind CSS** is the common choice. For its own rules, read the `tailwindcss` guide in this
  family.
- **CSS Modules and global CSS** are built in. Import a CSS Module in any component. Import
  global CSS in the root layout only.
- **Sass:** under Turbopack, the default bundler in version 16, an import that starts with `~`
  does not resolve. Write the package name without it.
- **CSS-in-JS** libraries that build styles at run time need a style registry to work with Server
  Components, and cannot run inside one. Prefer Tailwind or CSS Modules in the App Router unless
  the project already depends on such a library.
- `next build` orders, splits and minifies CSS so a route loads only what it uses.

## Metadata and viewport

Metadata is exported from the route it describes, so it moves with the route:

- **Static:** `export const metadata: Metadata = { ... }` in a layout or a page.
- **Dynamic:** `export async function generateMetadata(props)`. `props.params` and
  `props.searchParams` are Promises in version 16, so `await` them. A `fetch` it shares with the
  page is made once.
- **`generateViewport`** for the theme colour and viewport settings.

Metadata merges down the layout tree. Set the site defaults in the root layout and override per
route.

## Social images, robots, manifest and JSON-LD

These are file conventions under `app/` too:

- `opengraph-image.tsx` and `twitter-image.tsx` build a share image from JSX with
  `ImageResponse`. `generateImageMetadata` produces several. **In version 16 the `params` and
  the `id` these functions receive are Promises.**
- `robots.ts` produces `robots.txt`. `manifest.ts` produces the web app manifest. `favicon`,
  `icon` and `apple-icon` files are the app icons.
- **JSON-LD:** render a `<script type="application/ld+json">` in the Server Component for the
  page. Build the JSON from an object, and escape `<` in the output so a value from your data
  cannot close the script element.

## Sitemaps at scale

`sitemap.ts` exports a function that returns `MetadataRoute.Sitemap`. One sitemap file may hold
at most 50,000 URLs, so a large catalogue is split with `generateSitemaps`. **In version 16 the
`id` the sitemap function receives is a Promise**:

```ts
// app/product/sitemap.ts
import type { MetadataRoute } from "next";

const PAGE = 50_000;

export async function generateSitemaps() {
  const count = await db.product.count();
  return Array.from({ length: Math.ceil(count / PAGE) }, (_, id) => ({ id }));
}

export default async function sitemap(props: {
  id: Promise<string>;
}): Promise<MetadataRoute.Sitemap> {
  const id = Number(await props.id);
  const products = await db.product.page(id, PAGE);
  return products.map((p) => ({
    url: `https://shop.example/product/${p.slug}`,
    lastModified: p.updatedAt,
  }));
}
```

Each `{ id }` becomes one sitemap file. Reference them from a sitemap index, and check the
generated URLs after a build. The upgrade guide gives the exact type of `id`.

## Sources

- https://nextjs.org/docs/app/guides/upgrading/version-16
- https://nextjs.org/blog/next-16-5
- https://nextjs.org/blog/december-2026-security-release
