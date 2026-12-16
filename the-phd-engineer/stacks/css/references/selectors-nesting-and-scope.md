# CSS — selectors, specificity, nesting and `@scope`

This page explains how selector weight is counted, how `:is()`, `:where()`, `:not()` and `:has()` behave, how native nesting works and where it differs from Sass, and what `@scope` adds.

> Read on 2026-12-16: MDN's pages on specificity, `:has()`, nesting and specificity, and
> `@scope`. The comparison with Sass is long-standing behaviour and was not re-read on that date.

## Counting weight

Specificity is three numbers, compared left to right: **ID - CLASS - TYPE**.

| Column | What adds one |
|---|---|
| ID | Each ID selector (`#main`). |
| CLASS | Each class (`.card`), attribute selector (`[type="radio"]`) and pseudo-class (`:hover`, `:nth-of-type(3n)`). |
| TYPE | Each type selector (`p`, `h1`) and pseudo-element (`::before`, `::placeholder`). |

- The universal selector `*` and `:where()` add nothing: 0-0-0.
- Combinators (space, `>`, `+`, `~`) add nothing.
- `:is()`, `:not()` and `:has()` add nothing themselves. Each takes the weight of the most
  specific selector in its argument list: `:is(p, #x)` weighs 1-0-0 everywhere, and
  `p:not(#x)` weighs 1-0-1.
- An inline `style` attribute beats any normal author selector. Think of it as 1-0-0-0.

Two tools for adjusting weight on purpose:

- **Lower it with `:where()`.** `:where(#theme) a` weighs 0-0-1, so `footer a` overrides it.
  Library and default styles should be written this way.
- **Match an ID without ID weight:** `[id="content"] h1` weighs 0-1-1, against 1-0-1 for
  `#content h1`.

Repeating a selector (`.btn.btn`) raises weight too. MDN's advice is to use that sparingly, if at
all, and to comment it.

## `:has()`

MDN banner: widely available, in all core browsers since December 2023.

```css
.field:has(> input:user-invalid) { border-color: var(--danger); }
h2:has(+ p.lead) { margin-block-end: 0; }
.card:has(img) { grid-template-rows: auto 1fr; }
```

- It selects the element before the parentheses when the relative selector inside matches
  something. `h1:has(+ p)` is an `h1` directly followed by a `p`.
- Its weight is that of its most specific argument.
- `:has()` cannot be nested inside another `:has()`.
- Pseudo-elements are not valid inside it, and it cannot be attached to a pseudo-element.
- **Cost.** MDN's guidance: anchor it to a specific element, not to `body`, `:root` or `*`, and
  prefer `>` or `+` inside it so the browser looks at children or the next sibling and not at a
  whole subtree.
- **Unsupported `:has()` drops its whole selector list**, unless the list is inside a forgiving
  `:is()` or `:where()`. Keep it in a rule of its own.

## Native nesting

In the Baseline 2023 list.

```css
.card {
  padding: var(--space-4);

  & .title { font-weight: 600; }
  &:hover { box-shadow: var(--shadow-2); }
  .theme-dark & { border-color: var(--border-strong); }

  @media (width >= 40rem) {
    padding: var(--space-6);
  }
}
```

**The `&` behaves like `:is()` around the parent selector.** It takes the largest weight in the
parent's list, on every branch:

```css
#sidebar, .panel {
  & a { color: blue; }      /* weighs 1-0-1, even for links inside .panel */
}
.panel a { color: red; }    /* 0-1-1: loses inside .panel */
```

This is the commonest surprise when moving from a preprocessor. The fix is to split the list, or
write the parent as `:where(#sidebar, .panel)`.

**Differences from Sass** (long-standing behaviour, not re-read on the check date):

- Native nesting does not join strings. `&__title` does not produce `.card__title`. Sass does
  this at build time; in a native stylesheet it is not a class selector. Projects that rely on
  it must keep compiling those files with Sass.
- Sass flattens nested selectors by repeating the parent, so each branch of a list gets its own
  weight. Native nesting gives every branch the heaviest weight, as above.
- When a Sass file is compiled, the browser sees flat CSS and none of this applies. It applies
  to plain `.css` files and to tools that pass nesting through untouched.

Keep nesting to two levels. Deeper nesting produces long selectors, which are heavier and tie
the styles to the markup's shape.

## `@scope`

MDN banner: newly available since March 2026. Check the project's target before using it.

```css
@scope (.card) to (.card-content) {
  img { border-radius: var(--radius-2); }   /* images in the card, not in its content slot */
  :scope { display: grid; }                 /* the .card itself */
}
```

- `@scope (root) to (limit)` matches elements inside the root and outside the limit: a "donut".
  The root is included by default and the limit is excluded.
- **Selectors inside add no weight for the scope.** A bare selector or `&` behaves as if
  `:where(:scope)` came before it. Writing `:scope` explicitly adds 0-1-0, like any pseudo-class.
  MDN warns that the handling of `&` inside `@scope` has varied between browser versions, so
  prefer `:scope` or a bare selector.
- **Scoping proximity is a new cascade key**, after specificity and before order. When two
  scoped rules of equal weight match, the one whose root is fewer steps up the tree wins. This is
  what makes nested themes work whichever way round the rules are written:

```css
@scope (.light) { a { color: darkblue; } }
@scope (.dark)  { a { color: lightblue; } }
/* a link inside .light inside .dark is dark blue: .light is its nearer root */
```

- A `<style>` element holding `@scope { ... }` with no root scopes to its own parent element.
- `@scope` limits which elements selectors match. It does not stop inheritance: an inherited
  property set on the root still flows through the limit.

Where the project already scopes styles with CSS Modules or a framework's scoped styles, `@scope`
is rarely needed. Its main uses are the donut and proximity.

## Other selectors worth knowing

Each was in the Baseline list for the year given, as read on the check date.

- `:nth-child(2 of .item)` — counts only the elements matching the selector (2023).
- `:user-valid` and `:user-invalid` — like `:valid` and `:invalid`, and only after the person has
  interacted with the field (2023; `:user-invalid` became widely available in May 2026).
- `:state()` for custom elements (2024). `:open` for elements that have an open state, such as
  `details` and `dialog` (newly available in May 2026).
- Media query range syntax, `@media (width >= 40rem)` and `(30rem <= width <= 60rem)` (2023).

## Sources

- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Cascade/Specificity
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/:has
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Nesting/Nesting_and_specificity
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@scope
- https://web.dev/baseline/2023
- https://web.dev/baseline/2024
- https://web.dev/blog/baseline-digest-may-2026
