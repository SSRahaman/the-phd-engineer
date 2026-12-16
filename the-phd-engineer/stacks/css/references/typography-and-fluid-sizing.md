# CSS — typography and fluid sizing

This page explains which units to size text in, how to make a size fluid with `clamp()` without breaking zoom, how `text-wrap` improves headings and paragraphs, and how to scale type with its container.

> Read on 2026-12-16: MDN's pages on `clamp()`, `text-wrap` and container queries, and web.dev's
> Baseline lists. The sections on units, line length and font loading are long-standing practice
> and were not re-read on that date.

## Units

Long-standing practice, not re-read on the check date.

- **Font sizes in `rem`.** One `rem` is the root font size, which is the reader's browser
  setting unless the page overrides it. A size in `px` ignores that setting. Do not set a `px`
  font size on `html`: leave the root alone, or set it in `%`.
- **`em` for things that should scale with the text they sit in:** padding inside a button, the
  gap beside an icon, a heading's margin.
- **`line-height` as a bare number** (`1.5`), so that it scales with each element's own font
  size. A length is inherited as a fixed value and breaks on larger text.
- **Measure in `ch`.** `max-inline-size: 65ch` keeps lines at a readable length without a
  breakpoint.

## Fluid sizes with `clamp()`

MDN banner: widely available since July 2020.

`clamp(MIN, VAL, MAX)` resolves as `max(MIN, min(VAL, MAX))`: the preferred value, held between
two limits.

```css
h1    { font-size: clamp(1.75rem, 1.2rem + 2.2vw, 3.5rem); }
.wrap { padding-inline: clamp(1rem, 5vw, 3rem); }
.card { inline-size: clamp(16rem, 40%, 28rem); }
```

- **Limits in `rem`, not `px`.** MDN's accessibility note: when `clamp()` controls text size, the
  maximum should be a relative length, and no less than twice the minimum, so that text can
  still reach 200% when the page is zoomed (WCAG 1.4.4, Resize Text). Where the design's largest
  size is under twice its smallest, check by hand that zooming to 200% still enlarges the text.
- **Give the middle value a `rem` part.** A middle value that is only `vw` does not respond to
  zoom or to the reader's font setting while it is between the limits. `1.2rem + 2.2vw` does.
  This is long-standing practice and was not on the page read.
- One `clamp()` replaces a ladder of breakpoints for a size. It does not replace a layout
  change: use a container or media query for that.
- `min()` and `max()` cover the one-sided cases: `inline-size: min(100%, 40rem)`.

Keep fluid sizes in tokens (`--step-0`, `--step-1`), so the scale is defined once.

## `text-wrap`

MDN banner: widely available since March 2024, with a note that parts vary.

| Value | Effect | Use for |
|---|---|---|
| `wrap` | Normal wrapping. The default. | |
| `nowrap` | No wrapping. | Labels that must stay on one line. |
| `balance` | Evens out line lengths. Browsers apply it only to short blocks: MDN gives six lines or fewer in Chromium and ten or fewer in Firefox. | Headings, captions, short blurbs. |
| `pretty` | Better line breaking at the cost of speed. MDN says it has a negative effect on performance and should be used only for longer blocks of text. | Article paragraphs. Not a blanket rule on `*`. |
| `stable` | Lines before the one being edited do not re-wrap. | Editable text. |

```css
h1, h2, h3, figcaption { text-wrap: balance; }
article p { text-wrap: pretty; }
```

Both are enhancements: a browser without them wraps normally. Check `pretty` and `stable`
against the project's target, since the banner says support varies by value.

## Type that follows its container

Container query units (see
[`layout-grid-flex-container-queries.md`](layout-grid-flex-container-queries.md)) let a
component's type scale with the component, wherever it is placed:

```css
.promo { container-type: inline-size; }
.promo h2 { font-size: clamp(1.25rem, 1rem + 3cqi, 2.5rem); }
```

`cqi` is 1% of the container's inline size. With no container, it falls back to the small
viewport unit.

## Line-height units and other newer pieces

Each is in the Baseline list for the year given, as read on the check date. Only the names were
read there, not each feature's page.

- `lh` and `rlh` (2023; widely available in May 2026): one line-height of the element, or of the
  root. Useful for spacing that keeps a vertical rhythm, and for sizing an icon to a line of
  text: `block-size: 1lh`.
- `cap` (2023): the height of capital letters.
- Hyphenation properties (2023).
- `font-size-adjust` (2024): keeps apparent size steady when a fallback font is shown.
- `white-space-collapse` (2024).
- `text-decoration-skip-ink: all`, and `text-indent` with `each-line` and `hanging` (2026).

## Direction and alignment

Use `text-align: start` and `end`, not `left` and `right`, so alignment follows the writing
direction. MDN's logical properties guide lists `text-align` among the properties with
flow-relative values.

## Font loading

Not re-read on the check date, and mostly a matter for the framework's own font tooling. Two
rules hold in general: declare a fallback stack that resembles the web font, so the page does
not jump when the font arrives, and do not hide text while a font loads.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/clamp
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/text-wrap
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Container_queries
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Logical_properties_and_values
- https://web.dev/baseline/2023
- https://web.dev/baseline/2024
- https://web.dev/baseline/2026
- https://web.dev/blog/baseline-digest-may-2026
