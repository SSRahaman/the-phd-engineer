# CSS — Baseline and browser support

This page explains what a Baseline status means, gives the status of each newer CSS feature as read on the check date, and shows how to set a project's target and write a fallback.

> Statuses below were read on 2026-12-16, each from the page named beside it. A status is a date
> that keeps moving: re-read the feature's own page before a decision rests on it.

## What the three statuses mean

Baseline is the web platform's shared answer to "can I use this yet". The definitions, from
web.dev:

- **Limited availability.** Not yet supported in all of the core browsers.
- **Newly available.** Supported by all of the core browsers, so it works in the latest version
  of each. People who have not updated do not have it.
- **Widely available.** 30 months have passed since the feature became newly available. Most
  sites can use it without a fallback.

The core browsers are Chrome (desktop and Android), Edge, Firefox (desktop and Android) and
Safari (macOS and iOS).

## Where to read a status

- **The feature's MDN page.** A banner at the top says "Widely available", "Newly available" with
  the month it started, or "Limited availability". Some banners add that parts of the feature
  vary: then read the compatibility table for the value you need.
- **web.dev's Baseline pages**, one per year, list what became newly available in that year.
- **The `web-features` package** carries the same data for tools.
- web.dev also names a Web Platform Dashboard and a Baseline rule for ESLint's CSS support.
  Neither was read on the check date.

## Status of the newer features

| Feature | Status as read | Read from |
|---|---|---|
| `:has()` | Widely available. In all core browsers since December 2023. | MDN banner |
| Nesting | In the Baseline 2023 list. | web.dev |
| Subgrid | Widely available. Since September 2023. | MDN banner |
| Container size queries | In the Baseline 2023 list. | web.dev |
| Container style queries | Newly available, May 2026. Custom properties only, on the MDN guide as read. | web.dev digest, MDN guide |
| `color-mix()` | Widely available. Since May 2023. | MDN banner |
| `oklch()` | Widely available. Since May 2023. The banner adds that parts vary. | MDN banner |
| Relative colours | In the Baseline 2024 list. | web.dev |
| `light-dark()` | Widely available. Since May 2024. | MDN banner |
| `@property` | Newly available. Since July 2024. | MDN banner |
| `@starting-style` | Newly available. Since August 2024. | MDN banner |
| `transition-behavior` | In the Baseline 2024 list. | web.dev |
| `text-wrap` | Widely available since March 2024. The banner adds that parts vary: check `pretty` and `stable` separately. | MDN banner |
| `clamp()` | Widely available. Since July 2020. | MDN banner |
| `prefers-reduced-motion` | Widely available. Since January 2020. | MDN banner |
| `content-visibility` | In the Baseline 2025 list. | web.dev |
| Same-document view transitions | In the Baseline 2025 list. | web.dev |
| `@scope` | Newly available. Since March 2026. | MDN banner |
| Anchor positioning (`position-anchor`) | Newly available. Since September 2026. | MDN banner |
| Scroll-driven animations (`animation-timeline`) | Newly available. Since October 2026. | MDN banner |
| Cross-document view transitions (`@view-transition`) | Newly available. Since December 2026. | MDN banner |

Three things to know when reading this table:

- A feature that became newly available in July or August 2024 passes 30 months in early 2027.
  `@property` and `@starting-style` are close to "widely available" on the check date, and not
  there yet.
- The last three rows are from MDN's banners only. web.dev's Baseline 2026 list, read from a copy
  stored a day earlier, did not name any of them. The two sources update at different times.
  Treat those three as the newest and least certain entries.
- Cascade layers, Grid, Flexbox, custom properties, logical properties and media queries are
  older than everything here. Their banners were not read on the check date.

**Status not read on the check date, so check before use:** `interpolate-size`, `calc-size()`,
`sibling-index()`, `if()`, `@function`, masonry layout, `text-box`, `position-try-fallbacks` and
the rest of anchor positioning's fallback machinery, `random()`.

## Setting the project's target

Browserslist accepts Baseline queries, as described on web.dev:

```json
{
  "browserslist": ["baseline widely available"]
}
```

- `baseline widely available` — browsers that support everything widely available today.
- `baseline newly available` — the latest versions only. Too narrow for most public sites.
- `baseline 2024` — the browsers that match Baseline as it stood in that year. Years run from
  2015 to the current one. A fixed year does not move, so the target stays put until someone
  changes it on purpose.
- Add `with downstream` to any of them (`baseline 2024 with downstream`) to include browsers
  built on Chromium beyond the core set.

The article does not say which Browserslist version first accepts these queries. Check that the
project's version does: `npx browserslist "baseline widely available"` prints a browser list or
an error. That command runs a package the project already has. Do not add one for it without
asking.

A target in `browserslist` is read by the build tools that transform CSS. It does not stop
anyone from writing a newer feature: a linter or a reviewer does that.

## Writing a fallback

**Decide first whether one is needed.** If the feature only adds polish (a view transition, a
scroll-driven fade, balanced headings), the fallback is nothing: browsers without it show the
plain page. If the layout or the content depends on it, write the plain version first and add the
feature on top.

**`@supports` tests a declaration or a selector:**

```css
.gallery { overflow-x: auto; }

@supports (animation-timeline: scroll()) {
  .progress { animation: grow linear both; animation-timeline: scroll(); }
}

@supports not (scroll-timeline: --main-timeline) {
  .progress { display: none; }
}
```

- A custom property inside the test does not work: `@supports (color: oklch(from var(--c) l c h))`
  is not a reliable test. Use a literal: `@supports (color: oklch(from red l c h))`.
- **An unknown selector invalidates the whole selector list it is in.** `.a, .b:has(img) { }` is
  dropped entirely by a browser without `:has()`, including the `.a` part. Give such a selector
  its own rule. `:is()` and `:where()` are forgiving: an unknown selector inside them is ignored
  and the rest still matches.
- **An unknown property or value is skipped, and the earlier declaration stands.** This is how
  CSS has always handled errors (it was not re-read on the check date). So the oldest fallback
  still works, with no `@supports`:

```css
.title {
  color: #1a1a2e;                    /* every browser */
  color: oklch(0.25 0.05 280);       /* browsers that know oklch() replace it */
}
```

## Sources

- https://web.dev/baseline
- https://web.dev/baseline/2023
- https://web.dev/baseline/2024
- https://web.dev/baseline/2025
- https://web.dev/baseline/2026
- https://web.dev/blog/baseline-digest-may-2026
- https://web.dev/articles/use-baseline-with-browserslist
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/:has
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Grid_layout/Subgrid
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@property
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@starting-style
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@scope
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@view-transition
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position-anchor
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/animation-timeline
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Colors/Using_relative_colors
