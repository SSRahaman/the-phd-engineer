# CSS — colour, theming and design tokens

This page explains how to write colours in `oklch()`, derive variants with `color-mix()` and relative colour syntax, build light and dark themes with `color-scheme` and `light-dark()`, and name tokens so that a theme change touches one file.

> Read on 2026-12-16: MDN's pages on `oklch()`, `color-mix()`, using relative colours,
> `light-dark()` and `@property`. Contrast requirements, `prefers-color-scheme` and how browsers
> map colours outside the display's gamut were not read on that date.

## Tokens first

A token is a custom property that holds a design decision. Components read tokens. They do not
hold colour literals.

```css
:root {
  color-scheme: light dark;

  /* raw palette: named by what it is */
  --blue-500: oklch(0.55 0.19 258);
  --gray-50:  oklch(0.98 0.005 258);
  --gray-900: oklch(0.21 0.02 258);

  /* roles: named by what they are for. Components use only these. */
  --surface: light-dark(var(--gray-50), var(--gray-900));
  --ink:     light-dark(var(--gray-900), var(--gray-50));
  --accent:  var(--blue-500);
  --accent-hover: color-mix(in oklch, var(--accent), black 12%);
  --border:  color-mix(in oklch, var(--ink) 15%, transparent);
}

.button { background: var(--accent); color: var(--surface); }
.button:hover { background: var(--accent-hover); }
```

Name role tokens by job (`surface`, `ink`, `border`, `accent`, `danger`), not by look
(`light-gray`). A look-based name is wrong the moment the theme changes. If the project already
has tokens, use them, and do not add a parallel set.

## `oklch()`

MDN banner: widely available since May 2023, with a note that parts of the feature vary.

`oklch(L C H / A)`:

| Part | Range | Meaning |
|---|---|---|
| L | `0` to `1`, or `0%` to `100%` | Perceived lightness. 0 is black, 1 is white. |
| C | From `0`. `100%` equals `0.4`. In practice it stays under `0.5`. | Chroma: how colourful. 0 is grey. |
| H | An angle | Hue. |
| A | `0` to `1`, optional | Alpha. |

- **L is perceived lightness.** Two colours with the same L look about equally light, which is
  not true of `hsl()` lightness. That is why a palette built by stepping L holds together, and
  why changing only H keeps a colour's apparent weight.
- **Hue angles differ between colour spaces.** In `hsl()`, 0 degrees is red. In `oklch()`, red is
  near 29 degrees. Do not carry a hue number from one function to the other.
- `none` may stand in for any part. It is treated as zero in that position.
- High chroma values can describe colours that some displays cannot show. How a browser maps
  them was not read on the check date. Check strong colours on an ordinary screen.

## `color-mix()`

MDN banner: widely available since May 2023.

```css
--accent-soft:  color-mix(in oklch, var(--accent) 20%, var(--surface));
--accent-hover: color-mix(in oklch, var(--accent), black 12%);
--overlay:      color-mix(in srgb, black 60%, transparent);
```

- The form is `color-mix(in <space>, <color> <percent>?, <color> <percent>?)`. If the space is
  left out, the mix happens in Oklab.
- With no percentages the mix is 50/50. With one, the other is the remainder. If the two do not
  add up to 100%, they are scaled to. If they add up to less than 100%, the result is also made
  partly transparent by the shortfall.
- **Choose the space deliberately.** MDN's guidance: use sRGB only to match a device or software
  that mixes in sRGB, and use Oklab (or Lab) for mixes that look even. `oklch` and `lch` mix
  around the hue wheel, which keeps a mix vivid and can pass through a third hue between two
  distant colours. (That last point is long-standing behaviour of the cylindrical spaces. It was
  not in the notes taken from the page.)
- Mixing with `transparent` is the simplest way to make a translucent version of a token.

## Relative colours

In the Baseline 2024 list.

```css
--accent-lighter: oklch(from var(--accent) calc(l + 0.15) c h);
--accent-muted:   oklch(from var(--accent) l calc(c * 0.4) h);
--accent-ghost:   oklch(from var(--accent) l c h / 0.2);
--complement:     oklch(from var(--accent) l c calc(h + 180));
```

- The form is `function(from <origin> channel channel channel / alpha)`. The origin colour is
  converted to the function's space, and its parts are available by letter (`l`, `c`, `h` here).
- **The channel letters are plain numbers.** Arithmetic on them uses numbers:
  `calc(l + 0.15)` in `oklch()`, where L runs 0 to 1. MDN's own example is
  `lch(from var(--base-color) calc(l + 20) c h)`, where L runs 0 to 100, and it warns that
  `calc(l + 20%)` is an invalid colour.
- If alpha is left out, the result keeps the origin's alpha.
- The origin can be any colour: a token, `currentColor`, or another relative colour.
- **In `@supports`, test with a literal.** A custom property inside the test does not work:
  write `@supports (color: oklch(from red l c h))`.
- MDN notes that Safari from 16.4 needed an older form, with `deg` units in hue arithmetic. If
  the project's target reaches back that far, test hue arithmetic there.

Use `color-mix()` for "this colour, some way toward that one". Use relative colours for "this
colour with one part changed".

## Light and dark

`light-dark()` — MDN banner: widely available since May 2024.

```css
:root { color-scheme: light dark; }             /* follow the person's setting */
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"]  { color-scheme: dark; }

.panel { background: light-dark(white, oklch(0.24 0.02 258)); }
```

- **`light-dark(a, b)` returns `a` unless the element's `color-scheme` allows dark and dark is in
  effect.** Without `color-scheme: light dark`, usually on `:root`, it always returns the first
  value. This is the commonest reason dark mode "does not work".
- `color-scheme` also switches the browser's own pieces, such as form controls and scrollbars.
  (Long-standing behaviour. The `color-scheme` page was not read on the check date.)
- It accepts two colours, or two images.
- `color-scheme` can be set on any subtree, which is how a toggle or an always-dark section
  works: set it on the element, and every `light-dark()` inside follows. MDN's advice is not to
  override the person's choice without a reason. A visible toggle is a reason.
- `light-dark()` only covers values that have two versions. For a larger change (a different
  shadow system, an image swap in older browsers), a `prefers-color-scheme` media query still
  works. That query was not re-read on the check date.

Keep every theme decision in the token file. A component that calls `light-dark()` itself has
made a private theme decision that the next theme will miss.

## Typed tokens with `@property`

MDN banner: newly available since July 2024.

```css
@property --accent {
  syntax: "<color>";
  inherits: true;
  initial-value: oklch(0.55 0.19 258);
}
```

A registered colour token has a guaranteed starting value, can be transitioned or animated, and
compares by value in a container style query. The rule's requirements are in
[`cascade-layers-and-architecture.md`](cascade-layers-and-architecture.md).

## Contrast

No contrast guidance was read on the check date, so this page gives no ratio. The rule that
does not depend on a number: check every text and background pair, in both schemes, with a
contrast tool, and check the states people forget (disabled, placeholder, focus ring, text on
the accent colour). `contrast-color()` is in the Baseline 2026 list. Its page was not read: read
it before use.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/color_value/oklch
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/color_value/color-mix
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Colors/Using_relative_colors
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/color_value/light-dark
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@property
- https://web.dev/baseline/2024
- https://web.dev/baseline/2026
