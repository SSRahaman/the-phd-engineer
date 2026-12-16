---
name: css
description: >-
  Covers CSS as it is written today: the cascade and @layer, specificity control with :is, :where
  and :has, native nesting, @scope, custom properties and @property, Grid with subgrid, Flexbox,
  container queries and their units, logical properties, fluid type with clamp(), colour with
  oklch, color-mix and light-dark, anchor positioning, @starting-style, view transitions,
  scroll-driven animations, reduced motion, and rendering performance with content-visibility and
  contain. Use whenever writing or reviewing CSS, SCSS, CSS Modules or component styles, fixing a
  layout or specificity bug, theming, dark mode or responsive behaviour, even if the user does not
  say best practice. Much of this became usable in every major browser only between 2023 and
  2026, so a remembered answer is often a workaround the platform no longer needs, or a feature
  the project's browsers do not have yet.
---

# CSS — the platform as it stands today, with a support date beside every new feature

> **Versions checked 2026-12-16.** APIs and defaults in this stack move. Before you rely on a
> version, a default or an API shape from this skill, open
> [`references/versions.md`](references/versions.md). If it is more than 90 days old,
> or the project pins another major, check the official registry and the official changelog first.
> When this skill and the live docs disagree, the live docs win, and you say so in the log.

This skill covers CSS itself: how the cascade decides a winner, selectors, layout, colour, type,
motion and rendering cost, and how to tell whether a feature is safe for the project's browsers.
It applies the same way to a plain stylesheet, a CSS Module, a Sass file and the styles inside a
component. It does not cover Tailwind's own configuration (the `tailwindcss` skill), the markup
the styles hang on (the `html` skill), or what a good interface looks like.
Visual design decisions: consult `ui-ux-pro-max`. The project's own design system, house components and tokens win over both.

**Find out which browsers the project supports before you choose a feature.** Read the
`browserslist` entry in `package.json` or `.browserslistrc`, the build tool's CSS targets, and any
support statement in the README. CSS has no version number: every feature has its own support
date, called its Baseline status. With no stated target, use only features that are Baseline
"widely available", and say in the log that you assumed so.
[`references/baseline-and-browser-support.md`](references/baseline-and-browser-support.md) has the
statuses read on the check date.

## The mental models that prevent the expensive bugs

1. **The cascade is a fixed sort with several keys, and specificity is not the first.** When two
   declarations set the same property on the same element, the browser compares, in this order:
   origin and importance, then cascade layer, then specificity, then scoping proximity, then
   order of appearance. A later key is only consulted when every earlier key is a tie. So a rule
   in a winning layer beats any selector in a losing layer, however specific. Most "why does my
   style not apply" questions are answered by walking this list from the top, not by adding
   selectors.
2. **Unlayered styles beat layered styles, and `!important` turns the order round.** For normal
   declarations, a later layer beats an earlier one, and anything outside every layer beats all
   layers. For `!important` declarations the order is inverted: the earliest layer wins, and
   unlayered important styles lose to layered ones. So old CSS left outside layers silently
   overrides new layered CSS, and an `!important` in a reset layer cannot be overridden by a
   component.
3. **`:is()`, `:not()`, `:has()` and the nesting `&` take the weight of their most specific
   argument, whether or not that argument matches.** `#a, b { & i { ... } }` gives `& i` the
   weight of an ID selector even on an element reached through `b`. `:where()` always weighs
   nothing. Reach for `:where()` when a rule is a default that others should override easily.
4. **A component should answer to its container, the page to the viewport and the user.** A
   container query reads the nearest ancestor that declares a containment context. A media query
   reads the viewport and the user's preferences (reduced motion, colour scheme). A card that
   changes layout by viewport width breaks the first time it is placed in a sidebar.
5. **Support is a date, not a yes or no.** A feature is "newly available" on the day the last of
   the core browsers ships it, and "widely available" 30 months later. People on older devices
   keep older browsers. The same feature is a risk in one project and routine in another, so the
   decision belongs to the project's target, and it changes as months pass.
6. **Colour functions do arithmetic in a colour space you choose.** `color-mix()` mixes in Oklab
   unless told otherwise. `oklch()` lightness is perceived lightness, which `hsl()` lightness is
   not, and hue angles mean different colours in different spaces. `light-dark()` returns its
   first value unless `color-scheme` says the element may be dark.
7. **Motion is an enhancement that must be allowed to be absent.** A transition does not run on
   an element's first render unless `@starting-style` gives it a start. A scroll-driven animation
   or a view transition does nothing in a browser without it, and the page must still work. A
   person who asks for reduced motion must get it.

## The rules that matter most

1. **Declare the layer order once, on the first line of the entry stylesheet:**
   `@layer reset, base, layout, components, utilities;`. The order is fixed by the first time each
   name appears and cannot be changed afterwards, so one line at the top is the only place a
   reader can trust.
2. **Bring third-party and legacy CSS into a layer when you import it:**
   `@import "vendor.css" layer(vendor);`. Left unlayered it beats every layer you write, and the
   usual answer to that is `!important`, which makes the next override harder.
3. **Keep selectors short and of equal weight: one class, sometimes two.** No ID selectors in
   component styles, no element-qualified classes, no `!important` to win an argument. Uneven
   weights are why a later rule fails to apply, and each fix by adding weight raises the bar for
   the next one.
4. **Do not nest under a selector list that holds an ID or a heavy selector.** The nested rules
   inherit that weight on every branch. Split the list, or wrap the parent in `:where()`.
5. **Anchor `:has()` to a specific element and look only at children or the next sibling where you
   can:** `.field:has(> input:invalid)`, not `body:has(...)`. A broad anchor makes the browser
   re-check large parts of the tree on every change. Keep a `:has()` selector in its own rule,
   because a browser that cannot parse it drops the whole selector list it sits in.
6. **Use Grid for two dimensions and Flexbox for one line of items, and space children with
   `gap`.** Use `subgrid` when nested items must line up with the outer tracks. Margins on
   children to fake gaps and nested wrappers to fake alignment are the layout bugs that return
   with every content change.
7. **Make reusable components container-aware:** `container-type: inline-size` on the wrapper,
   `@container` rules on what is inside it. Keep `@media` for page-level layout and for user
   preferences.
8. **Write logical properties by default:** `margin-inline`, `padding-block`, `inset-inline-start`,
   `inline-size`, `border-start-start-radius`. They follow the writing direction, so a
   right-to-left or vertical language does not need a second stylesheet.
9. **Size text in `rem`, and make fluid sizes with `clamp()` whose limits are in `rem`.** A size in
   `px` or a size that depends only on `vw` ignores the reader's font setting or their zoom, which
   fails people who need larger text.
10. **Define colours once as custom properties named by role, and derive the rest.** Tints, hover
    states and translucent versions come from `color-mix()` or relative colour syntax. Dark mode
    comes from `color-scheme: light dark` with `light-dark()`. A second hand-written palette
    drifts from the first.
11. **Put every non-essential animation behind the reduced-motion preference, and every newer
    motion feature behind `@supports` or a no-op default.** Scaling and panning large areas can
    make people with vestibular conditions unwell, and a page that needs an animation to be usable
    is broken where the animation does not exist.
12. **Check the Baseline status of anything newer than 2023 before you use it, and write the
    project's target into its config:** `"browserslist": ["baseline widely available"]` or a
    stated year. A feature you remember as experimental may be everywhere now, and one you think
    is everywhere may be three months old.

## Workflow: changing styles in an existing project

1. **Read how the project styles things before writing any.** Find the entry stylesheet, the
   layer order if there is one, the token file, and the method in use (plain CSS, CSS Modules,
   Sass, a utility framework). Find the house component that already does what you need. A new
   pattern beside an existing one is a defect even when it is good CSS.
2. **Read the browser target** (see the bold paragraph above) and note it in the log.
3. **Reproduce the problem and name the cascade key that decides it.** For a style that does not
   apply, write down the two competing declarations and which key separates them: layer,
   specificity, proximity or order. Fix it at that key. Do not add weight to skip the question.
4. **Write the change in the right layer, at the lowest weight that works, using existing tokens.**
   A new colour or size that is not a token needs a reason, or a new token.
5. **Check it in the states that break layouts:** a narrow and a wide container, long and missing
   content, a right-to-left direction, dark colour scheme, 200% zoom, reduced motion, keyboard
   focus. Where no browser can be opened, say so in the report; a stylesheet that parses is not a
   layout that works.
6. **Run the project's own checks** (its linter, its build, its visual tests if it has them) and
   log what ran.

## Review checklist

- [ ] The browser target is known, and every feature newer than 2023 was checked against it.
- [ ] New rules sit in a named layer, or the project has no layers and the log says so.
- [ ] No new ID selector, no new `!important` used to override, no nesting under a heavy list.
- [ ] Colours, sizes and spacing come from tokens; nothing is a one-off literal without a reason.
- [ ] Sides and sizes are logical (`inline`, `block`), not `left`, `right`, `width`, by habit.
- [ ] Text sizes are in `rem`; fluid sizes use `clamp()` with `rem` limits.
- [ ] `light-dark()` is used only where `color-scheme` allows both schemes.
- [ ] Animation respects `prefers-reduced-motion`; newer motion features degrade to nothing.
- [ ] `:has()` is anchored narrowly and sits in its own rule.
- [ ] `content-visibility: auto` comes with `contain-intrinsic-size`.

## Testing

CSS has no unit test that proves a layout. What can be checked by a machine: the project's
linter (Stylelint, or the Baseline rule in the ESLint CSS plugin if the project uses it), the
build's own errors, and screenshot comparisons where the project already has them. What a person
or a browser must check is step 5 of the workflow. Report honestly which of the two happened.
When you add a fallback inside `@supports`, test the fallback too: temporarily change the
condition so that it is false, look at the result, and change it back.

## Reference files

- [`references/versions.md`](references/versions.md) — the tool versions read on the check date,
  the Baseline timeline from 2023 to 2026, and how to re-check both.
- [`references/baseline-and-browser-support.md`](references/baseline-and-browser-support.md) — what
  Baseline means, the status of each newer feature as read, the Browserslist queries, and how to
  write a fallback.
- [`references/cascade-layers-and-architecture.md`](references/cascade-layers-and-architecture.md)
  — the cascade's sort order, `@layer` in full, custom properties and `@property`, and how to
  bring old CSS under layers.
- [`references/selectors-nesting-and-scope.md`](references/selectors-nesting-and-scope.md) — how
  weight is counted, `:is()`, `:where()`, `:not()`, `:has()`, native nesting and `@scope`.
- [`references/layout-grid-flex-container-queries.md`](references/layout-grid-flex-container-queries.md)
  — Grid and subgrid, Flexbox defaults, container queries and their units, logical properties and
  anchor positioning.
- [`references/color-theming-and-tokens.md`](references/color-theming-and-tokens.md) — `oklch()`,
  `color-mix()`, relative colours, `light-dark()` and `color-scheme`, and tokens that survive a
  theme change.
- [`references/typography-and-fluid-sizing.md`](references/typography-and-fluid-sizing.md) — `rem`,
  `clamp()`, `text-wrap`, line-height units and type that scales with its container.
- [`references/motion-view-transitions-scroll.md`](references/motion-view-transitions-scroll.md) —
  `@starting-style`, reduced motion, view transitions within and across documents, and
  scroll-driven animations.
- [`references/performance.md`](references/performance.md) — containment, `content-visibility`,
  costly selectors and properties, and what was not re-read.

## Scope note

Left out on purpose: a property-by-property reference (MDN is the reference, and it is
searchable), Sass and PostCSS features beyond where they differ from native CSS, CSS-in-JS
libraries, email CSS, print stylesheets, and visual design judgement (`ui-ux-pro-max`). Features
that were not Baseline on the check date are named only so that you check them before use.
