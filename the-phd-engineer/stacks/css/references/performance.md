# CSS — rendering performance

This page explains how containment and `content-visibility` cut rendering work, which selectors and properties are costly, and how to check whether a change helped.

> Read on 2026-12-16: MDN's pages on using CSS containment, `:has()` and `text-wrap`. The
> sections on layout thrash, animation cost and stylesheet delivery are long-standing practice
> and were not re-read on that date.

## Measure before changing anything

Most pages are not slow because of CSS. Before optimising, record the problem in the browser's
performance tools: a long "recalculate style" or "layout" block, or a slow interaction. Change
one thing and record again. A containment rule added on a hunch can break a layout and save
nothing.

## Containment

`contain` tells the browser that an element's inside is independent of the rest of the page, so
that a change inside it need not re-check the outside.

| Value | Promise made | Note |
|---|---|---|
| `layout` | Nothing inside affects layout outside. | |
| `paint` | Nothing inside is drawn outside the box. | Overflow is clipped. |
| `size` | The box's size does not depend on its children. | Needs a size from outside, or `contain-intrinsic-size`. Otherwise it collapses. |
| `style` | Counters inside do not leak out. | MDN: it "does not provide scoped styles". |
| `content` | `layout paint style` together. | MDN calls it a safe value to apply widely. |
| `strict` | `size layout paint style` together. | Riskier: always give the element a size. |

`contain: content` suits self-contained widgets: cards in a long list, a chat message, a
dashboard tile. Do not put `paint` containment on anything whose children must show outside it,
such as a menu or a tooltip positioned beyond the box.

## `content-visibility`

In the Baseline 2025 list.

```css
.article-section {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 40rem;   /* a placeholder height until it has rendered */
}
```

- `auto` applies `contain: content` and also skips rendering the element's contents while it is
  off screen. The skipped content stays in the page for find-in-page, tab order, focus and
  selection.
- `hidden` skips the contents and takes them out of find-in-page and focus. Use it for views
  that stay in the page but are not shown.
- **Always pair `auto` with `contain-intrinsic-size`** or one of its longhands, as above. A
  skipped section has no content height, so without a placeholder the page length and the
  scrollbar jump as sections come into view. The `auto` keyword in the value makes the browser
  remember the real size once it has rendered the section.
- It helps long pages with heavy, independent sections. It does nothing useful for content that
  is on screen at load.
- Animating to and from `content-visibility: hidden` needs `transition-behavior: allow-discrete`
  and `@starting-style` (see
  [`motion-view-transitions-scroll.md`](motion-view-transitions-scroll.md)).

## Costly selectors

- **`:has()` with a broad anchor.** MDN's guidance is to anchor it to a specific element, not to
  `body`, `:root` or `*`, and to use `>` or `+` inside it. A broad `:has()` makes the browser
  re-check large parts of the tree whenever something inside changes.
- Other selector patterns rarely matter at ordinary page sizes. Do not rewrite readable
  selectors for speed without a measurement that says so.

## Costly properties

- **`text-wrap: pretty`** has a performance cost, on MDN's own description, and belongs on
  longer blocks of body text, not on every element.
- **Animating layout properties.** Long-standing practice, not re-read on the check date:
  animating `width`, `height`, `top`, `left` or margins triggers layout on every frame.
  `opacity` and transforms usually do not.
- **Large blurred or filtered areas** (`backdrop-filter`, big `box-shadow` blurs, `filter`) are
  expensive to paint, more so when they animate or sit over scrolling content. Long-standing
  practice, not re-read.
- **`will-change`** asks the browser to prepare for a change. Long-standing practice, not
  re-read: add it only to an element that is about to animate and remove it afterwards. Left on
  many elements it costs memory.

## Layout thrash

Long-standing behaviour, not re-read on the check date. It is a scripting problem that shows up
as a CSS one. When script changes a style and then reads a layout value (`offsetHeight`,
`getBoundingClientRect()`), the browser must lay the page out at once to answer. Doing that in a
loop lays the page out once per turn.

- Read first, then write: collect all measurements, then apply all changes.
- Prefer CSS that needs no measurement: container queries where script watched a width, `gap`
  and Grid where script equalised heights, anchor positioning where script placed a popover,
  subject to the project's browser target.

## Delivering the stylesheet

Long-standing practice, not re-read on the check date. The framework's own build usually
decides most of this: follow it.

- A stylesheet in the document head blocks the first render until it has loaded. Keep what loads
  there small, and let the build split CSS by route where it can.
- Let the build tool minify. The tools named in [`versions.md`](versions.md) had only their
  versions read on the check date, so read a tool's own documentation before changing its
  configuration.
- Remove CSS that nothing uses, by deleting it at the source. Automated removal tools can strip
  classes that are only added by script.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Using
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/:has
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/text-wrap
- https://web.dev/baseline/2025
