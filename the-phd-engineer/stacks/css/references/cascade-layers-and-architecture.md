# CSS — the cascade, layers and stylesheet architecture

This page explains the order in which the cascade picks a winner, how `@layer` works in full, how custom properties and `@property` behave, and how to organise a project's styles around them.

> Read on 2026-12-16: MDN's pages on cascade layers, specificity, `@scope` and `@property`. The
> sections on custom property basics and on file organisation are long-standing behaviour and
> practice, and were not re-read on that date.

## The sort order

When several declarations set the same property on the same element, the browser sorts them by
these keys. A key matters only when all the keys above it are equal.

1. **Origin and importance.** Browser defaults, user styles, author styles, and whether the
   declaration is `!important`. Inline `style` attributes beat any normal author rule, and only
   `!important` overrides them.
2. **Cascade layer.** Described below.
3. **Specificity.** The weight of the selector. See
   [`selectors-nesting-and-scope.md`](selectors-nesting-and-scope.md).
4. **Scoping proximity.** With `@scope`, the rule whose scope root is fewer steps away wins.
5. **Order of appearance.** The later declaration wins.

Specificity is compared only among declarations from the origin and layer that already won. The
weight of a selector in a losing layer is irrelevant.

## Layers

```css
/* first line of the entry stylesheet: this fixes the order for the whole project */
@layer reset, base, layout, components, utilities;

@import "normalize.css" layer(reset);
@import "vendor/datepicker.css" layer(components.vendor);

@layer base {
  a { color: var(--link); }
}

@layer components {
  .card { padding: var(--space-4); }
}
```

What MDN states, and what follows from it:

- **Order is the order of first appearance.** Layers are created in the order their names first
  appear, and later layers beat earlier ones. There is no way to re-order layers once declared.
  So declare all of them in one statement at the top, before any other CSS.
- **Unlayered normal styles beat all layered normal styles.** Anything written outside `@layer`
  wins over everything inside, whatever the selectors say.
- **`!important` inverts the order.** Among important declarations the earliest layer wins, and
  unlayered important declarations lose to layered ones. An `!important` in `reset` cannot be
  overridden from `components`.
- **Layer precedence beats selector specificity.** A one-class rule in `utilities` beats a
  five-class rule in `components`. Specificity still decides between rules in the same layer.
- **`@import ... layer(name)`** puts a whole file in a layer. Imports must come before other
  styles in the file. The import can also carry `supports()` and media conditions. A `<link>`
  element has no equivalent, so a stylesheet loaded by `<link>` is unlayered unless its own
  content uses `@layer`.
- **Layers nest.** `@layer components { @layer vendor { } }` creates `components.vendor`, and
  `@layer components.vendor { }` adds to it from anywhere.
- **Anonymous layers** (`@layer { }` with no name) take a place in the order where they appear,
  and can never be added to or referred to again. Use one only to lock something away.
- Appending to a layer later (`@layer base { }` again) adds rules to the same layer. It does not
  move the layer.

### A layer stack that works for most applications

| Layer | Holds | Why it sits here |
|---|---|---|
| `reset` | A reset or normalise file | Lowest, so everything can override it. |
| `base` | Element defaults: `body`, headings, links, form controls | Unclassed elements get sensible styles. |
| `layout` | Page regions and grids | Above defaults, below the things placed in them. |
| `components` | Buttons, cards, dialogs. Vendor component CSS as `components.vendor` | The bulk of the code. |
| `utilities` | Single-purpose classes such as `.visually-hidden` | Highest, so a utility on an element always applies. |

This table is a recommendation, not a quotation. If the project already has a layer order, use
it and do not add a layer without saying why.

### Bringing an old codebase under layers

Because unlayered styles win, new layered CSS loses to every old rule. Adopt layers in this
order:

1. Add the `@layer` order statement at the top.
2. Move the old CSS into one layer wholesale: `@import "legacy.css" layer(legacy);`, with
   `legacy` early in the order. Nothing inside it changes, since order within a layer is
   unchanged.
3. Write new work in the later layers. It now beats the old rules without weight wars.
4. Watch for old `!important` declarations: inside an early layer they now beat important
   declarations in later layers. Search for them before step 2 and decide each one.

## `!important`

MDN calls using `!important` to override specificity a bad practice. Its replacements:

- For third-party CSS, import it into a layer and override from a later layer.
- For your own CSS, keep weights low and even, so that a slightly more specific rule or a later
  one is enough.
- Lower the weight of the rule you are fighting (wrap part of it in `:where()`) before raising
  your own.

A legitimate use remains: a declaration that must never be overridden, such as
`.visually-hidden` or a reduced-motion override. Put it in the layer where its inverted
precedence does what you mean.

## Custom properties

Long-standing behaviour, not re-read on the check date:

- A custom property (`--name: value`) inherits by default and is read with `var(--name)`.
  `var(--name, fallback)` uses the fallback when the property is not set.
- The value is substituted as written, and it is checked only where it is used. A bad value
  makes the using declaration invalid at computed-value time: the property falls back to its
  inherited or initial value, not to the previous declaration in the cascade.
- Custom properties follow the cascade like any other property, layers included.

### `@property`: a custom property with a type

Read on the check date (MDN banner: newly available since July 2024):

```css
@property --progress {
  syntax: "<percentage>";
  inherits: false;
  initial-value: 0%;
}
```

- `syntax` and `inherits` are both required. If either is missing the whole rule is ignored.
- `initial-value` is required unless the syntax is the universal `"*"`. Missing where required,
  the whole rule is ignored.
- An unknown descriptor is ignored and does not invalidate the rule.
- With several valid rules for one name, the last in stylesheet order wins. A registration made
  from JavaScript with `CSS.registerProperty()` wins over `@property`.
- A typed property can be animated, because the browser knows how to interpolate it. MDN's
  example animates a percentage used inside a `linear-gradient()`.
- A registered type also lets a container style query match equal values written differently
  (see [`layout-grid-flex-container-queries.md`](layout-grid-flex-container-queries.md)).

## Organising the files

Practice, not re-read on the check date. The project's existing structure wins over all of it.

- One entry stylesheet that states the layer order and imports the rest. A reader starts there.
- Tokens (colours, spacing, type sizes, radii) in one file as custom properties on `:root`.
  Components read tokens and do not hold literals.
- One file per component, each wrapped in the `components` layer.
- With CSS Modules or scoped component styles, class names are already local, so `@scope` and
  naming schemes add little. Layers still help: the global files and the module files need a
  known order between them.
- Sass and native CSS differ on nesting. See
  [`selectors-nesting-and-scope.md`](selectors-nesting-and-scope.md) before converting one to the
  other.

## Sources

- https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Styling_basics/Cascade_layers
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Cascade/Specificity
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@scope
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@property
