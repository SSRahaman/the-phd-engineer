# Tailwind CSS — arbitrary values, custom utilities and custom variants

This page answers what to reach for when the built-in classes are not enough, from a one-off value up to a new utility or variant of your own.

## Choose the smallest tool that fits

| The need | Use | Why this and not the next one |
|---|---|---|
| One value, used once | An arbitrary value: `top-[117px]` | No new name to learn or maintain |
| The same value a second time | A theme variable in `@theme` | The value gets one home and a real utility |
| A CSS property Tailwind has no utility for, once | An arbitrary property: `[mask-type:luminance]` | Still works with every variant |
| That property, as a reusable class | `@utility` | Registered with Tailwind, so `hover:`, `lg:` and `dark:` work on it |
| Default styles for plain elements (`h1`, `a`) | `@layer base` | Lowest layer, so any utility overrides it |
| A multi-property class for markup you do not control | `@layer components` | Above base, below utilities, so utilities still override it |
| A condition Tailwind has no variant for | `@custom-variant` | Gives you `mything:` in front of any utility |
| A repeated set of utilities on a real component | A component in your framework | The classes stay in one file; see [`component-patterns.md`](component-patterns.md) |

## Arbitrary values

```html
<div class="top-[117px] lg:top-[344px]"></div>
<div class="bg-[#bada55] text-[22px] before:content-['Festivus']"></div>
```

- **A CSS variable takes round brackets:** `fill-(--my-brand-color)`. Version 3 wrote
  `fill-[--my-brand-color]`; that form no longer means a variable.
- **Spaces become underscores:** `grid-cols-[1fr_500px_2fr]`. Tailwind turns the underscore back
  into a space. Where a real underscore is needed, escape it with a backslash
  (`before:content-['hello\_world']`); in JSX, where the backslash is itself an escape, wrap the
  string in `String.raw`.
- **Commas are no longer converted to spaces** in grid values:
  `grid-cols-[max-content_auto]`, not `grid-cols-[max-content,auto]`.
- **When a variable could be two things, say which.** `text-(--my-var)` could be a font size or a
  colour. A type hint settles it: `text-(length:--my-var)` or `text-(color:--my-var)`.

**Arbitrary properties** set any CSS property, and take variants like any class:

```html
<div class="[mask-type:luminance] hover:[mask-type:alpha]"></div>
<div class="[--scroll-offset:56px] lg:[--scroll-offset:44px]"></div>
```

**Arbitrary variants** put a selector in front of a utility:

```html
<li class="lg:[&:nth-child(-n+3)]:hover:underline">…</li>
```

## Base styles and component classes

```css
@layer base {
  h1 { font-size: var(--text-2xl); }
  a { color: var(--color-brand); }
}

@layer components {
  .card {
    background-color: var(--color-white);
    border-radius: var(--radius-lg);
    padding: --spacing(6);
    box-shadow: var(--shadow-xl);
  }
}
```

Because `components` sits below `utilities`, `<div class="card rounded-none">` gets square
corners: the utility wins. That is the reason to use the layer instead of an unlayered rule.

## Custom utilities: `@utility`

**A simple one:**

```css
@utility content-auto {
  content-visibility: auto;
}
```

`content-auto`, `hover:content-auto` and `lg:content-auto` all work now. A class written as
`@layer utilities { .content-auto { … } }` was the version 3 way; in version 4 it is only a plain
rule in a layer, and variants do not apply to it.

**With nested rules:**

```css
@utility scrollbar-hidden {
  &::-webkit-scrollbar {
    display: none;
  }
}
```

**A functional utility takes a value.** The name ends in `-*`, and `--value()` says which values
are accepted:

```css
@theme {
  --tab-size-github: 8;
}

@utility tab-* {
  tab-size: --value(--tab-size-*);
}
```

(`tab-*` is built in since 4.3. It is used here, as in the official documentation, to show the
mechanism.)

| Form inside `--value()` | Accepts | So you can write |
|---|---|---|
| `--tab-size-*` | A key from that theme namespace | `tab-github` |
| `integer` (also `number`, `ratio`, `percentage`) | A bare value of that type | `tab-4` |
| `"inherit", "initial"` | Exactly those words | `tab-inherit` |
| `[integer]` (or `[*]` for anything) | A value in square brackets | `tab-[8]` |

Several forms can be listed in one `--value()`; they are tried left to right:

```css
@utility tab-* {
  tab-size: --value(--tab-size-*, integer, [integer]);
}
```

A declaration whose `--value()` matches nothing is dropped, so one utility can hold several
declarations for different kinds of value.

**Negative values are a second utility,** registered under the name with a leading hyphen:

```css
@utility inset-* {
  inset: --spacing(--value(integer));
  inset: --value([percentage], [length]);
}

@utility -inset-* {
  inset: --spacing(--value(integer) * -1);
  inset: calc(--value([percentage], [length]) * -1);
}
```

**A modifier is the part after the slash** (`text-lg/7`), read with `--modifier()`:

```css
@utility text-* {
  font-size: --value(--text-*, [length]);
  line-height: --modifier(--leading-*, [length], [*]);
}
```

**Fractions** use the `ratio` type: with
`aspect-ratio: --value(--aspect-ratio-*, ratio, [ratio]);` the class `aspect-3/4` works, and the
slash is read as part of the value, not as a modifier.

Version 4.3 added `--default(…)`, which gives a functional utility a value when it is used with
none. Read its exact form on the custom styles page before you use it; it was not copied here.

## Custom variants: `@custom-variant`

**The short form** takes a selector, where `&` is the element that carries the class:

```css
@custom-variant theme-midnight (&:where([data-theme="midnight"] *));
```

```html
<html data-theme="midnight">
  <button class="theme-midnight:bg-black">…</button>
</html>
```

**The block form** is for anything with more than one rule. `@slot` marks where the utility's
declarations go:

```css
@custom-variant any-hover {
  @media (any-hover: hover) {
    &:hover {
      @slot;
    }
  }
}
```

**Redefining a built-in variant** uses the same directive. Two common cases:

```css
/* Dark mode from a class instead of the system setting. */
@custom-variant dark (&:where(.dark, .dark *));

/* Hover on touch devices too, as in version 3. */
@custom-variant hover (&:hover);
```

## Variants inside your own CSS: `@variant`

When you write a rule by hand and want a Tailwind variant in it, do not copy the variant's
selector. Use `@variant`:

```css
.my-element {
  background: white;

  @variant dark {
    background: black;
  }
}
```

It compiles to whatever `dark` currently means in the project, so the rule keeps working if the
dark mode selector changes. Since 4.3 variants can be stacked (`@variant hover:focus`, both must
hold) and combined (`@variant hover, focus`, either).

## `@apply`

`@apply` puts existing utilities into a hand-written rule:

```css
.select2-dropdown {
  @apply rounded-b-lg shadow-md;
}
```

Its honest use is the case in that example: styling markup you cannot put classes on, such as a
third-party widget. For your own components, put the classes on the element in the component
file. In a `<style>` block or a CSS module, `@apply` needs `@reference` first (see
[`setup-and-config-v4.md`](setup-and-config-v4.md)).

## Sources

- https://tailwindcss.com/docs/adding-custom-styles
- https://tailwindcss.com/docs/functions-and-directives
- https://tailwindcss.com/docs/upgrade-guide
- https://tailwindcss.com/docs/dark-mode
- https://tailwindcss.com/blog/tailwindcss-v4-3
