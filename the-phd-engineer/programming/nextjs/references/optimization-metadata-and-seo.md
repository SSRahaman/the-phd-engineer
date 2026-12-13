# Asset optimization, CSS, metadata & SEO

Next ships built-in primitives that protect the Core Web Vitals — Largest
Contentful Paint (LCP) and Cumulative Layout Shift (CLS). Use them instead of
hand-rolling; they exist precisely because the naive approach regresses these
metrics.

## Table of contents

- [Images](#images)
- [Fonts](#fonts)
- [Scripts](#scripts)
- [CSS, Tailwind & CSS-in-JS](#css)
- [Metadata & viewport](#metadata)
- [OG images, robots, manifest, JSON-LD](#og)
- [Sitemaps at scale](#sitemaps)
- [Official docs](#official-docs)

<a id="images"></a>
## Images — `next/image`

`next/image` gives automatic format negotiation (WebP/AVIF), responsive `srcset`,
lazy loading below the fold, and — most importantly — **reserved space** so the
image doesn't shift layout as it loads (CLS). To reserve space you must give it
dimensions: either explicit `width`/`height`, or `fill` with a sized/positioned
parent, or a statically imported image (dimensions inferred).

- Set `priority` on the LCP image (usually the hero) so it isn't lazy-loaded.
- Use `sizes` with `fill` or responsive layouts so the browser picks the right
  source width.
- Remote images require whitelisting their host under `images.remotePatterns` in
  `next.config` — this is a security boundary, not a nuisance; it prevents your
  optimizer from being used as an open proxy.

<a id="fonts"></a>
## Fonts — `next/font`

`next/font` self-hosts fonts at build time (Google Fonts are downloaded and
served from your origin — no request to Google at runtime, better privacy and no
render-blocking round trip) and reserves metrics to avoid layout shift and FOIT
(flash of invisible text). Load a font once in the root layout and expose it via a
CSS variable or `className`. Prefer `variable` fonts and subset to the characters
you need.

<a id="scripts"></a>
## Scripts — `next/script`

Third-party scripts are the usual main-thread wreckers. `next/script` lets you
declare **when** each one loads via `strategy`:

| Strategy | Loads | Use for |
|---|---|---|
| `beforeInteractive` | Before hydration, blocking | Only truly critical scripts (bot/consent, polyfills). Use sparingly. |
| `afterInteractive` (default) | After the page becomes interactive | Analytics, tag managers. |
| `lazyOnload` | During browser idle time | Chat widgets, low-priority embeds. |
| `worker` (experimental) | Off the main thread via Partytown | Heavy analytics you want fully off the main thread (needs `nextScriptWorkers`). |

The rule of thumb: default to `afterInteractive`, push non-essential things to
`lazyOnload`, and reserve `beforeInteractive` for the rare script that genuinely
must run first.

<a id="css"></a>
## CSS, Tailwind & CSS-in-JS

- **Tailwind (utility-first) is the well-trodden path.** `next build`
  automatically orders, chunks, minifies, and code-splits CSS so each route
  downloads only the styles it needs. Production works with client JS disabled;
  during `next dev`, CSS relies on JS for Fast Refresh (a dev-only detail).
- **CSS Modules and global CSS** are first-class. Import CSS Modules in any
  component; import global CSS only in the root layout.
- **CSS-in-JS** (styled-components, Emotion) is supported but needs a style
  registry to work inside Server Components without hydration mismatches, and
  runtime CSS-in-JS can't run in Server Components directly. Prefer
  Tailwind/CSS-Modules/`next/font` in App Router unless you have a strong reason;
  it sidesteps a whole class of hydration problems.

<a id="metadata"></a>
## Metadata & viewport

Define metadata as **file-convention exports**, co-located with the route so it
stays correct as routes change:
- **Static**: `export const metadata: Metadata = {...}` in a `layout`/`page`.
- **Dynamic**: `export async function generateMetadata({ params })` — fetch and
  build the title/description/OG tags from data (deduped with your page's own
  fetches via request memoization).
- **`generateViewport`** for theme color / viewport settings.

Metadata merges down the layout tree, so set app-wide defaults in the root layout
and override per route.

<a id="og"></a>
## OG images, robots, manifest, JSON-LD

These are also file conventions under `app/`:
- **`opengraph-image.tsx` / `twitter-image.tsx`** — generate social share images
  at the edge with `ImageResponse` (JSX → PNG). `generateImageMetadata` for
  multiple/variant images.
- **`robots.ts`** → `robots.txt`; **`manifest.ts`** → PWA `manifest.json`;
  **`favicon`/`icon`/`apple-icon`** for app icons.
- **JSON-LD** structured data: render a `<script type="application/ld+json">` with
  your schema object in the relevant Server Component (there's no special file;
  just inject sanitized JSON).

<a id="sitemaps"></a>
## Sitemaps at scale

`sitemap.ts` exports a function returning `MetadataRoute.Sitemap` (URLs +
`lastModified` + `changeFrequency` + `priority`). For large catalogs, **Google
caps a single sitemap at 50,000 URLs**, so shard with **`generateSitemaps`**:

```ts
// app/product/sitemap.ts
export async function generateSitemaps() {
  const count = await db.product.count()
  return Array.from({ length: Math.ceil(count / 50000) }, (_, id) => ({ id }))
}
export default async function sitemap({ id }: { id: number }) {
  const products = await db.product.page(id, 50000) // rows [id*50k, id*50k+50k)
  return products.map(p => ({ url: `https://site.com/product/${p.slug}`, lastModified: p.updatedAt }))
}
```

Next serves `/product/sitemap/0.xml`, `/product/sitemap/1.xml`, … — one shard per
`{ id }`, sidestepping the per-file limit. Reference them from a sitemap index.

<a id="official-docs"></a>
## Official docs

CSS: https://nextjs.org/docs/app/getting-started/css
Image Optimization: https://nextjs.org/docs/app/getting-started/images
Font Optimization: https://nextjs.org/docs/app/getting-started/fonts
Metadata and OG images: https://nextjs.org/docs/app/getting-started/metadata-and-og-images
CSS-in-JS: https://nextjs.org/docs/app/guides/css-in-js
JSON-LD: https://nextjs.org/docs/app/guides/json-ld
Lazy Loading: https://nextjs.org/docs/app/guides/lazy-loading
Package Bundling: https://nextjs.org/docs/app/guides/package-bundling
Preventing Flash Before Hydration: https://nextjs.org/docs/app/guides/preventing-flash-before-hydration
Sass: https://nextjs.org/docs/app/guides/sass
Scripts: https://nextjs.org/docs/app/guides/scripts
Tailwind CSS: https://nextjs.org/docs/app/guides/tailwind-v3-css
Font component: https://nextjs.org/docs/app/api-reference/components/font
Image component: https://nextjs.org/docs/app/api-reference/components/image
Script component: https://nextjs.org/docs/app/api-reference/components/script
app-icons (favicon/icon/apple-icon): https://nextjs.org/docs/app/api-reference/file-conventions/metadata/app-icons
manifest.json: https://nextjs.org/docs/app/api-reference/file-conventions/metadata/manifest
opengraph-image / twitter-image: https://nextjs.org/docs/app/api-reference/file-conventions/metadata/opengraph-image
robots.txt: https://nextjs.org/docs/app/api-reference/file-conventions/metadata/robots
sitemap.xml: https://nextjs.org/docs/app/api-reference/file-conventions/metadata/sitemap
generateImageMetadata: https://nextjs.org/docs/app/api-reference/functions/generate-image-metadata
generateMetadata: https://nextjs.org/docs/app/api-reference/functions/generate-metadata
generateSitemaps: https://nextjs.org/docs/app/api-reference/functions/generate-sitemaps
generateViewport: https://nextjs.org/docs/app/api-reference/functions/generate-viewport
ImageResponse: https://nextjs.org/docs/app/api-reference/functions/image-response
