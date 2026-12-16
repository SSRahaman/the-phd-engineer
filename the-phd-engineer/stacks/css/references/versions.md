---
checked: 2026-12-16
review-days: 90
packages:
  npm:web-features: 3.50.0
  npm:baseline-browser-mapping: 2.11.44
  npm:browserslist: 4.29.6
  npm:lightningcss: 1.33.0
  npm:postcss: 8.5.35
  npm:stylelint: 18.2.0
runtimes:
  browsers: Baseline core set - Chrome, Edge, Firefox and Safari, desktop and mobile
  node: only for the build and lint tools; writing CSS needs none
docs:
  - https://web.dev/baseline
  - https://web.dev/baseline/2026
  - https://web.dev/articles/use-baseline-with-browserslist
---
# CSS — current tool versions, the Baseline timeline, and how to check again

This page lists the tool versions read from the official registry on the check date, which CSS features reached every major browser in each year since 2023, and how to refresh both.

> **Checked 2026-12-16.** CSS itself has no version number: each feature has its own support
> date. Before you rely on a status or a version below, check the feature's own page and the
> registry. Past 90 days, treat this file as a lead, not a fact.

## Tools

These are the tools that tell a project which CSS it may use, and the ones that most often
process it. A project needs none of them to write CSS.

| Package | Registry | Version (checked 2026-12-16) | Notes |
|---|---|---|---|
| `web-features` | npm | 3.50.0 | The data set behind Baseline: one entry per feature with its status and dates. A dated `next` build is published too. |
| `baseline-browser-mapping` | npm | 2.11.44 | Maps Baseline statuses to browser versions. Only its version was read on the check date, not its documentation. |
| `browserslist` | npm | 4.29.6 | Reads the project's browser target. Accepts Baseline queries, described in [`baseline-and-browser-support.md`](baseline-and-browser-support.md). |
| `lightningcss` | npm | 1.33.0 | A CSS parser, transformer and minifier. Only its version was read on the check date, not its documentation. |
| `postcss` | npm | 8.5.35 | The plugin pipeline many build tools run CSS through. Only its version was read on the check date. |
| `stylelint` | npm | 18.2.0 | The CSS linter. Only its version was read on the check date. Read its migration notes before raising a project across a major. |

## What changed recently

The lists are the CSS entries on web.dev's Baseline page for each year, as read on the check
date. A feature in a year's list became "newly available" during that year. By the definition
(30 months later), everything in the 2023 list is "widely available" by the check date. That is
arithmetic from the definition, not a banner that was read for each feature.

- **Baseline 2023.** `:has()`, nesting, subgrid, container size queries, `color-mix()`, Oklab and
  OkLCh, Lab and LCH, `color()`, media query range syntax, the `lh`, `rlh` and `cap` units,
  `linear()` easing, `:user-valid` and `:user-invalid`, `contain-intrinsic-size`,
  `:nth-child()` with `of <selector>`, individual transform properties (`translate` and its
  siblings), `animation-composition`, trigonometric and exponential functions, `image-set()`,
  two-value `display`, `@counter-style`, hyphenation.
- **Baseline 2024.** `text-wrap` and `text-wrap: balance`, `@starting-style`,
  `transition-behavior`, registered custom properties (`@property`), `light-dark()`, relative
  colours, `backdrop-filter`, `scrollbar-gutter`, `scrollbar-width`, gradient interpolation,
  `round()`, `mod()` and `rem()`, `align-content` in block layout, `:state()`, `zoom`,
  `font-size-adjust`, `white-space-collapse`, `transform-box`.
- **Baseline 2025.** Same-document view transitions and `view-transition-class`,
  `content-visibility`, popover, `scrollbar-color`, `::details-content`, `abs()` and `sign()`,
  `print-color-adjust`.
- **Baseline 2026 (list read from a copy stored on 2026-12-15).** `@scope`, container style
  queries, `contrast-color()`, `field-sizing`, `shape()`, custom highlights, `:open`, the active
  view transition pseudo-class, `text-decoration-skip-ink: all`, the `rcap`, `rch`, `rex` and
  `ric` units, `baseline-shift`, `text-indent` with `each-line` and `hanging`.
- **Late 2026, from MDN's banners.** Anchor positioning (`position-anchor`: since September 2026),
  scroll-driven animations (`animation-timeline`: since October 2026) and cross-document view
  transitions (`@view-transition`: since December 2026) each carry a "Baseline 2026, newly
  available" banner on MDN. None of the three was in the web.dev 2026 list as read. Treat all
  three as weeks or months old, and check again before relying on them.
- **Shipping but not Baseline, from web.dev's November 2026 platform post.** `random()` had
  shipped in Chrome, Edge, Firefox and Safari releases, and the post did not state its Baseline
  status. `flow-start` and `flow-end` were in Chrome and Edge only.

## Refresh protocol

1. Read each version from the registry, on the day: `npm view web-features version dist-tags --json`,
   and the same for every package in the table. This reads the registry and installs nothing.
2. Open web.dev's Baseline page for the current year and the monthly platform posts since the
   last check. Add what became newly available, and move what passed 30 months.
3. For every feature in the status table of
   [`baseline-and-browser-support.md`](baseline-and-browser-support.md), open its MDN page and
   read the banner at the top. Record the status and the "since" date exactly as shown.
4. Update the table, the `packages:` lines above and both dates. If a rule in `SKILL.md` leans on
   a status that changed, change the rule in the same commit. Then run `npm run check-skills`.

## Sources of truth

- https://web.dev/baseline
- https://web.dev/baseline/2023
- https://web.dev/baseline/2024
- https://web.dev/baseline/2025
- https://web.dev/baseline/2026
- https://web.dev/blog/baseline-digest-may-2026
- https://web.dev/blog/web-platform-11-2026?hl=en
- https://web.dev/articles/use-baseline-with-browserslist
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position-anchor
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/animation-timeline
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@view-transition
