# Tailwind CSS — theme variables, design tokens and dark mode

This page explains how `@theme` works, which variable name creates which utility, how to replace or extend the default theme, and how to build dark mode on top of it.

## What a theme variable is

A theme variable is a CSS custom property declared inside `@theme`. It does two jobs at once:

```css
@import "tailwindcss";

@theme {
  --color-mint-500: oklch(0.72 0.11 178);
}
```

1. It tells Tailwind to create utilities: `bg-mint-500`, `text-mint-500`, `border-mint-500`,
   `fill-mint-500` and every other colour utility now exist.
2. It becomes a normal CSS variable on `:root`, so `var(--color-mint-500)` works anywhere, in a
   stylesheet, in an inline style, or in an arbitrary value.

Two rules follow from the first job:

- **`@theme` must be at the top level** of the stylesheet. It cannot sit inside a selector or a
  media query.
- **A variable that should create no utility does not belong in `@theme`.** Put it in `:root`.

## Which name creates which utility

The part of the name before the last segment is the namespace, and the namespace decides what is
generated.

| Namespace | Creates | Example |
|---|---|---|
| `--color-*` | Every colour utility | `bg-red-500`, `text-sky-300` |
| `--font-*` | Font family utilities | `font-sans` |
| `--text-*` | Font size utilities | `text-xl` |
| `--font-weight-*` | Font weight utilities | `font-bold` |
| `--tracking-*` | Letter spacing utilities | `tracking-wide` |
| `--leading-*` | Line height utilities | `leading-tight` |
| `--breakpoint-*` | Responsive variants | `sm:*` |
| `--container-*` | Container query variants and size utilities | `@sm:*`, `max-w-md` |
| `--spacing-*` | Spacing and sizing utilities | `px-4`, `max-h-16` |
| `--radius-*` | Border radius utilities | `rounded-sm` |
| `--shadow-*` | Box shadow utilities | `shadow-md` |
| `--inset-shadow-*` | Inset box shadow utilities | `inset-shadow-xs` |
| `--drop-shadow-*` | Drop shadow filter utilities | `drop-shadow-md` |
| `--blur-*` | Blur filter utilities | `blur-md` |
| `--perspective-*` | Perspective utilities | `perspective-near` |
| `--aspect-*` | Aspect ratio utilities | `aspect-video` |
| `--ease-*` | Transition timing utilities | `ease-out` |
| `--animate-*` | Animation utilities | `animate-spin` |
| `--tab-size-*` | Tab size utilities (4.3) | `tab-4` |
| `--zoom-*` | Zoom utilities (4.3) | `zoom-*`; read the value forms in the 4.3 release post |

Spacing is one number, not a list: the default theme defines `--spacing: 0.25rem`, and `p-4`,
`mt-10` and `w-72` are all multiples of it. Change that one variable and the whole spacing scale
moves with it.

## Extend, override or replace

```css
@theme {
  /* Extend: a new name beside the defaults. */
  --color-brand: #1d4ed8;

  /* Override: the same name as a default, with a new value. */
  --breakpoint-sm: 30rem;
}
```

```css
@theme {
  /* Replace one namespace: remove every default colour, then define your own. */
  --color-*: initial;
  --color-white: #fff;
  --color-ink: #111827;
  --color-brand: #1d4ed8;
}
```

```css
@theme {
  /* Replace everything: no default utilities that depend on the theme remain. */
  --*: initial;
  --spacing: 4px;
  --font-body: Inter, sans-serif;
}
```

Replacing a namespace is how a design system keeps people on its palette: `bg-red-500` simply
stops existing, so the build cannot contain a colour the system does not define.

## Animations

Keyframes for an `--animate-*` variable go inside `@theme`, next to it:

```css
@theme {
  --animate-fade-in: fade-in 0.3s ease-out;

  @keyframes fade-in {
    from { opacity: 0; }
    to { opacity: 1; }
  }
}
```

Keyframes placed there go into the output together with the animation variable they belong to.
Define them outside `@theme` when they must be in the output whatever the theme holds.

## Variables that point at other variables: `@theme inline`

When a theme variable's value is another variable, add `inline`:

```css
@theme inline {
  --font-sans: var(--font-inter);
}
```

Why it matters: without `inline`, the utility refers to `var(--font-sans)`, and that variable is
resolved where it was *defined* (on `:root`), not where the class is used. If `--font-inter` is
set on a nested element, the utility would still get the root's value. With `inline`, the utility
uses `var(--font-inter)` directly, so it is resolved on the element that carries the class.

`@theme static` is the other option: it emits every theme variable into the output, including
those no utility uses. By default unused variables are left out.

## Sharing one theme across projects

A theme is plain CSS, so share it as a file:

```css
/* packages/brand/theme.css */
@theme {
  --*: initial;
  --spacing: 4px;
  --color-brand: #1d4ed8;
}
```

```css
/* apps/web/app.css */
@import "tailwindcss";
@import "../../packages/brand/theme.css";
```

## Using the values outside utilities

- **In your own CSS:** `color: var(--color-brand);`
- **In an arbitrary value:** `rounded-[calc(var(--radius-xl)-1px)]` for a radius that is one pixel
  smaller than its parent's.
- **In JavaScript:**
  `getComputedStyle(document.documentElement).getPropertyValue("--color-brand")`. There is no
  `resolveConfig` in version 4.
- **In a media query,** where `var()` is not allowed, use the `theme()` function with the variable
  name: `@media (width >= theme(--breakpoint-xl)) { … }`. This is the one remaining use of
  `theme()`; everywhere else it is deprecated in favour of `var()`.

Two helper functions exist for custom CSS: `--alpha(var(--color-lime-300) / 50%)` gives a colour at
an opacity (it compiles to `color-mix()`), and `--spacing(4)` gives four steps of the spacing
scale (it compiles to `calc(var(--spacing) * 4)`).

## Dark mode

**By default `dark:` follows the operating system** (`prefers-color-scheme`). Nothing to set up:

```html
<div class="bg-white text-gray-900 dark:bg-gray-900 dark:text-white">…</div>
```

**For a switch the person controls,** redefine the variant once in the entry stylesheet. Choose
the selector your app will set:

```css
/* A class on the html element … */
@custom-variant dark (&:where(.dark, .dark *));

/* … or a data attribute. */
@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));
```

**For light, dark and "follow the system",** set the class from a small script. Put it inline in
the document's `<head>`, so it runs before the first paint and the page does not flash the wrong
theme:

```js
document.documentElement.classList.toggle(
  "dark",
  localStorage.theme === "dark" ||
    (!("theme" in localStorage) && window.matchMedia("(prefers-color-scheme: dark)").matches),
);

localStorage.theme = "light";       // the person chose light
localStorage.theme = "dark";        // the person chose dark
localStorage.removeItem("theme");   // the person chose to follow the system
```

On a site with a Content Security Policy, an inline script needs a nonce or a hash.

## Role tokens: dark mode without a `dark:` on every element

Writing `bg-white dark:bg-gray-900` on every surface repeats one decision hundreds of times. The
two documented pieces above combine into a pattern that makes it once. This is a pattern built
from those pieces, not a separate Tailwind feature:

```css
:root {
  --surface: #ffffff;
  --ink: #111827;
}

.dark {
  --surface: #0b1220;
  --ink: #f3f4f6;
}

@theme inline {
  --color-surface: var(--surface);
  --color-ink: var(--ink);
}
```

Now `bg-surface text-ink` is right in both modes, and a third theme is one more block of
variables. `inline` is required here for the reason given above: the utilities must read
`--surface` on the element, where `.dark` has changed it.

Name tokens by role (`surface`, `ink`, `border`, `accent`), not by look (`light-gray`). A name that
describes a look is wrong the moment the theme changes.

## Sources

- https://tailwindcss.com/docs/theme
- https://tailwindcss.com/docs/dark-mode
- https://tailwindcss.com/docs/functions-and-directives
- https://tailwindcss.com/docs/upgrade-guide
- https://tailwindcss.com/blog/tailwindcss-v4-3
