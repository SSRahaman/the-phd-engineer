---
checked: 2026-12-16
review-days: 90
packages:
  npm:web-features: 3.50.0
  npm:axe-core: 4.14.1
  npm:@axe-core/playwright: 4.14.1
  npm:html-validate: 11.29.0
  npm:htmlhint: 1.9.2
runtimes:
  browsers: Baseline core set - Chrome, Edge, Firefox and Safari, desktop and mobile
  wcag: WCAG 2.2, a W3C Recommendation since 5 October 2023; WCAG 3 is a draft
  aria-in-html: W3C Recommendation dated 11 August 2026
docs:
  - https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/
  - https://www.w3.org/TR/2026/REC-html-aria-20260811/
  - https://web.dev/baseline
---
# HTML — the standards in force, current tool versions, and when each newer feature arrived

This page lists the accessibility standard and tool versions read on the check date, the support status of the HTML features that arrived since 2022, and how to refresh all three.

> **Checked 2026-12-16.** HTML itself has no version number: it is a living standard, and each
> feature has its own support date. Before you rely on a status or a version below, check the
> feature's own page and the registry. Past 90 days, treat this file as a lead, not a fact.

## Standards

| Standard | Status on the check date | Where it was read |
|---|---|---|
| WCAG 2.2 | W3C Recommendation, published 5 October 2023. It added nine success criteria to 2.1 and removed 4.1.1 Parsing. | W3C, "What's New in WCAG 2.2" |
| WCAG 3 | An incomplete draft that will change. The latest drafts are from September 2026, and W3C does not expect a finished standard for a few more years. It will not replace WCAG 2 when it arrives: W3C says WCAG 2 will not be deprecated for several years after that. | W3C, "WCAG 3 Introduction", page updated 16 November 2026 |
| ARIA in HTML | W3C Recommendation dated 11 August 2026. It says which ARIA roles and attributes each HTML element may carry. | The document itself; the first 100,000 of its 120,000 characters were read |

Build to WCAG 2.2 level AA unless the project states another target. W3C's own advice for
getting ready for WCAG 3 is to meet the 2.2 criteria now.

## Tools

None of these is needed to write HTML. They are the tools that check it. Nothing was installed
for this skill: each version was read from the npm registry on the check date.

| Package | Registry | Version (checked 2026-12-16) | Notes |
|---|---|---|---|
| `web-features` | npm | 3.50.0 | The data set behind Baseline: one entry per feature with its status and dates. |
| `axe-core` | npm | 4.14.1 | An accessibility rules engine that runs against a rendered page. Only its version was read on the check date, not its documentation. |
| `@axe-core/playwright` | npm | 4.14.1 | Runs `axe-core` inside a Playwright browser test. Only its version was read. |
| `html-validate` | npm | 11.29.0 | An offline HTML validator. Only its version was read. |
| `htmlhint` | npm | 1.9.2 | An HTML linter. Only its version was read. |

## What changed recently

Each row says where the status was read. "MDN banner" is the Baseline banner at the top of the
feature's MDN page. "web.dev list" is web.dev's Baseline page for that year, read on the check
date while preparing this package's CSS skill; a feature in a year's list became available in
every major browser during that year.

| Feature | Status | Read from |
|---|---|---|
| `dialog` and `showModal()` | Widely available, in every browser since March 2022. Parts vary. | MDN banner |
| `dialog closedby` | No separate status on the page read. Check before relying on it. | MDN, `dialog` page |
| `inert` | Widely available, in every browser since April 2023 | MDN banner |
| `search` element | In the 2023 list | web.dev list; its own MDN page was not read |
| Lazy loading, import maps, `rel="modulepreload"` | In the 2023 list | web.dev list |
| `details name` (exclusive group) | In the 2024 list | web.dev list |
| `fetchpriority` | In the 2024 list | web.dev list |
| Declarative shadow DOM, scroll to text fragment | In the 2024 list | web.dev list |
| `popover` | In the 2025 list | web.dev list |
| Invoker commands (`command`, `commandfor`) | In the 2025 list | web.dev list |
| `::details-content`, `contenteditable="plaintext-only"`, `rel="dns-prefetch"` | In the 2025 list | web.dev list |
| `:open` | In the 2026 list (read from a copy stored on 2026-12-15) | web.dev list |
| `popover="hint"` and interest invokers | Not stated on the page read. `hint` falls back to `manual` where unsupported. Check before use. | MDN, "Using the Popover API" |
| `img sizes="auto"` | Not stated on the page read. Valid only with `loading="lazy"`. Check before use. | MDN, `img` page |
| `headingoffset`, `headingreset` | Named on the page, status not stated. Do not use without checking. | MDN, heading elements page |
| `Element.setHTML()` | Limited availability, not Baseline | MDN banner |
| `details`, `picture`, `inputmode` | Widely available since January 2020, March 2016 and December 2021 | MDN banners |

By the Baseline definition a feature is "widely available" 30 months after it became available
in every major browser. So everything in the 2023 list is widely available on the check date,
the 2024 list reaches that point during 2026 and 2027, and the 2025 list during 2027 and 2028.
That is arithmetic from the definition, not a banner that was read for each feature.

Two changes in the standard itself that still surprise people:

- Before May 2025 the HTML standard styled an `h1` inside `section`, `article`, `aside` or
  `nav` as a smaller heading. That default was removed, and nesting several `h1` elements in
  sectioning elements is now non-conforming. See
  [`semantics-and-landmarks.md`](semantics-and-landmarks.md).
- `rel="prerender"` is superseded by the Speculation Rules API. See
  [`head-meta-and-seo.md`](head-meta-and-seo.md).

## Refresh protocol

1. Read each version from the registry, on the day: `npm view axe-core version dist-tags --json`,
   and the same for every package in the table. This reads the registry and installs nothing.
2. Open W3C's "What's New in WCAG 2.2" and "WCAG 3 Introduction" pages. Record any new
   Recommendation and the date at the top of each page.
3. For every feature in the table above, open its MDN page and read the banner at the top.
   Record the status and the "since" date exactly as shown. Then open web.dev's Baseline page
   for the current year for anything new.
4. Update the tables, the `packages:` lines above and both dates. If a rule in `SKILL.md` leans
   on a status that changed, change the rule in the same commit. Then run `npm run check-skills`.

## Sources of truth

- https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/
- https://www.w3.org/WAI/standards-guidelines/wcag/wcag3-intro/
- https://www.w3.org/TR/2026/REC-html-aria-20260811/
- https://web.dev/baseline
- https://web.dev/baseline/2023
- https://web.dev/baseline/2024
- https://web.dev/baseline/2025
- https://web.dev/baseline/2026
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert
- https://developer.mozilla.org/en-US/docs/Web/API/Popover_API/Using
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/Heading_Elements
- https://developer.mozilla.org/en-US/docs/Web/API/Element/setHTML
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/details
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/picture
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inputmode
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel
