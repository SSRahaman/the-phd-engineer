# HTML — the head, metadata, canonical URLs and script loading

This page covers what belongs in a document's `head` and in what order, what search engines and link previews read from it, how to name one canonical URL, and how each way of writing a `script` or a resource hint changes loading.

> Read on 2026-12-16: MDN's "Webpage metadata" lesson, its `viewport`, `rel` and `script`
> pages and its "HTML performance" lesson, and Google Search Central's pages on the meta tags
> Google supports (updated 2025-12-10) and on canonical URLs (updated 2026-07-10). Not read on
> that date, and marked where they appear: the full Open Graph protocol, `hreflang`, the list
> of `robots` values, the placement rule for import maps, and the Speculation Rules API.

## A head that works

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width" />
    <title>Trail running shoes — Acme Outdoor</title>
    <meta name="description"
          content="Compare 40 trail running shoes by weight, drop and grip, with sizes in stock today." />
    <link rel="canonical" href="https://www.example.com/shoes/trail-running" />

    <link rel="preconnect" href="https://images.example-cdn.com" />
    <link rel="stylesheet" href="/assets/site.css" />
    <script src="/assets/app.js" defer></script>

    <link rel="icon" href="/favicon.ico" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/site.webmanifest" />

    <meta property="og:title" content="Trail running shoes" />
    <meta property="og:description" content="Compare 40 trail running shoes by weight, drop and grip." />
    <meta property="og:image" content="https://www.example.com/og/trail-running.jpg" />
  </head>
```

The order is a working convention: character set first, then what the browser needs to lay
out and name the page, then what it must fetch, then what only other services read. Only
"`charset` first" is a firm rule (long-standing, not re-read).

In a framework, the head is written by its metadata API (for example `metadata` exports in
Next.js, or a head component). Use it, then read the rendered `head` in the browser: two
`title` elements or two canonical links from two layers of layout is a common result.

## The lines, one by one

| Line | What it does | Rule |
|---|---|---|
| `<!doctype html>` | Standards mode | First line of every document |
| `<html lang="…">` | The page's language | Screen readers use it for pronunciation. Set `lang` again on a passage in another language |
| `<meta charset="utf-8">` | Character encoding | On every page, first in the `head` |
| `<meta name="viewport" content="width=device-width">` | Lays the page out at the device's width | See below |
| `<title>` | The tab, bookmarks, search results | Unique per page, specific part first |
| `<meta name="description">` | A summary a search engine may show under the title | Written per page, in a sentence |
| `<link rel="icon">`, `rel="apple-touch-icon"` | The site's icons | |
| `<link rel="manifest">` | The web app manifest | |

**Viewport.** MDN's recommended value is `width=device-width`; it notes `initial-scale=1` is
usually unnecessary beside it. Never add `user-scalable=no`, and do not use `maximum-scale`
to limit zoom: MDN states that blocking zoom harms people with low vision, that WCAG requires
at least 2× scaling, and that 5× is best practice. `interactive-widget` (`resizes-visual` by
default, `resizes-content`, `overlays-content`) sets what an on-screen keyboard does to the
viewport. `viewport-fit` (`auto`, `contain`, `cover`) sets how the page fills a display that
is not a plain rectangle.

**Keywords.** `<meta name="keywords">` is ignored. MDN says so and Google lists it as not
used. Do not add it.

## What Google reads from the head

From Google's own list of supported tags:

| Tag | Effect |
|---|---|
| `<meta name="description" content="…">` | May be used for the snippet in results |
| `<meta name="robots" content="…">` | Instructions to all crawlers; `name="googlebot"` addresses Google only |
| `<meta name="google" content="notranslate">` | No translation offer for the page |
| `<meta name="google" content="nopagereadaloud">` | No read-aloud of the page |
| `<meta name="google-site-verification" content="…">` | Proves ownership for Search Console |
| `<meta charset>` or the `content-type` form | Character encoding |
| `<meta http-equiv="refresh">` | A redirect. Google supports it but recommends a server-side 301 instead |
| `<meta name="viewport">` | Marks the page as mobile-friendly |
| `<meta name="rating">` | Marks adult content |
| `data-nosnippet` on a `div`, `span` or `section` | Keeps that part out of the snippet |

- These tags go in the `head`, and the `head` has to be valid HTML. An element that does not
  belong there, such as a `div` or an `img`, ends the head for a parser, and tags after it may
  not be read (parser behaviour, long-standing, not re-read).
- `noindex` is the long-standing `robots` value. The full list of values is on another
  Google page that was not read: look it up before writing anything else there.
- Google states it does not rely on `lang` to work out a page's language. Set it anyway: it is
  there for people using a screen reader.

## One canonical URL per page

When the same content is reachable at several URLs (with and without a trailing slash, with
tracking parameters, under two categories), name one of them.

```html
<link rel="canonical" href="https://www.example.com/shoes/trail-running" />
```

From Google's guidance:

- **A redirect and `rel="canonical"` are strong signals; a sitemap entry is a weak one.** If
  the other URL should not exist at all, redirect it.
- **The link is only accepted in the `head`.** A canonical link in the `body` is ignored.
- **Use an absolute URL**, with scheme and host.
- **Say the same thing everywhere.** Do not name one URL in the link element and another in
  the sitemap or a header.
- **Link to the canonical URL inside the site**, so navigation agrees with the tag.
- **Do not use `robots.txt` or `noindex` to pick a canonical.** They remove pages; they do not
  merge them.
- **Do not change the canonical element with JavaScript.** Send it in the first HTML.
- For a file that has no `head`, such as a PDF, the same statement goes in an HTTP `Link`
  header, which is the back-end's job.

`rel="alternate"` names another version of the page. Its use with `hreflang` for language
versions was not read on the check date.

## Link previews

Chat and social apps build a link's preview card from Open Graph tags, written with
`property`, not `name`:

```html
<meta property="og:title" content="Trail running shoes" />
<meta property="og:description" content="Compare 40 trail running shoes by weight, drop and grip." />
<meta property="og:image" content="https://www.example.com/og/trail-running.jpg" />
```

Those three are the ones in MDN's lesson. The rest of the protocol, and each app's image
size requirements, were not read: check the target app's own documentation. Use an absolute
URL for the image (long-standing practice).

## How a script loads

| Written as | Fetch | Runs | Order |
|---|---|---|---|
| `<script src="a.js">` | Stops the parser | At once, before parsing goes on | Document order |
| `<script src="a.js" async>` | In parallel | As soon as it arrives | No guarantee |
| `<script src="a.js" defer>` | In parallel | After parsing, before `DOMContentLoaded` | Document order |
| `<script type="module" src="a.js">` | In parallel | Deferred by default; `defer` adds nothing | Document order |
| `<script>…</script>` inline | — | At once, stops the parser | Document order |

- **Default to `defer`, or to modules.** The page parses without waiting, and scripts still
  run in the order written.
- **`async` is for scripts nothing depends on**, such as analytics. Two `async` scripts can run
  in either order.
- `async` and `defer` need `src` on a classic script. On an inline classic script they do
  nothing.
- `nomodule` marks a fallback script for browsers without module support.
- `blocking="render"` on a script in the `head` holds the first paint until it has run. No
  support status was read for it; check before use.

Other `type` values:

- `type="importmap"` maps bare module names to URLs. Import maps are in web.dev's Baseline
  2023 list. It must come before the modules that rely on it (not re-read).
- `type="speculationrules"` holds rules for prefetching or prerendering likely next pages.
  MDN's `rel` page says it supersedes `rel="prerender"`. Its support was not read.
- Any other type, such as `application/json`, makes a **data block**: the browser does not run
  it, and script reads it with `textContent`. Escaping rules for it are in
  [`security-in-markup.md`](security-in-markup.md).

## Resource hints

| Hint | What the browser does | Use it for |
|---|---|---|
| `<link rel="preconnect" href="https://origin">` | Opens the connection early | An origin the page will certainly fetch from soon |
| `<link rel="dns-prefetch" href="https://origin">` | Only the DNS lookup | A cheaper fallback, or many third-party origins |
| `<link rel="preload" href="…" as="…">` | Fetches now, for this page | A resource the parser finds late: a font named in CSS, an image set from CSS |
| `<link rel="modulepreload" href="…">` | Fetches and prepares a module | Deep module dependencies. In web.dev's Baseline 2023 list |
| `<link rel="prefetch" href="…">` | Fetches at low priority for a later navigation | The likely next page's resources |

- **`preload` needs `as`** (`style`, `script`, `font`, `image`, `video`, `fetch`). Add `type`
  so a browser that cannot use the format skips it:
  `<link rel="preload" href="intro.mp4" as="video" type="video/mp4" />`.
- A font preload also needs `crossorigin`, even from your own origin (long-standing, not
  re-read).
- **Every hint costs something.** A preload competes with what the browser would have fetched
  first; a preconnect to an origin never used is a wasted connection. Add one for a measured
  problem and measure again.
- Do not preload what the parser already finds early, such as a stylesheet linked in the
  `head` or an `img` near the top with `fetchpriority="high"`.

## Review checklist

- [ ] `charset` first, one `viewport` without a zoom block, one `title`, one description.
- [ ] `lang` on `html`.
- [ ] Exactly one canonical link, absolute, in the first HTML, agreeing with redirects and the sitemap.
- [ ] Nothing in the `head` that is not head content.
- [ ] No parser-blocking script in the `head` without a stated reason.
- [ ] Each resource hint has a reason and an `as` where needed.
- [ ] The rendered `head` was read in the browser, not only the template.

## Sources

- https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Structuring_content/Webpage_metadata
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script
- https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Performance/HTML
- https://developers.google.com/search/docs/crawling-indexing/special-tags
- https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls
- https://web.dev/baseline/2023
