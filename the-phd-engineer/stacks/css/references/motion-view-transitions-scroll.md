# CSS — motion: entry transitions, view transitions and scroll-driven animations

This page explains how to animate an element's first appearance with `@starting-style`, how to honour the reduced-motion preference, how view transitions work within one document and across two, and how to drive an animation from scrolling.

> Read on 2026-12-16: MDN's pages on `@starting-style`, `prefers-reduced-motion`, the View
> Transition API, `@view-transition`, `animation-timeline` and the scroll-driven animations
> guide. The section "What to animate" is long-standing practice and was not re-read on that
> date.

## Reduced motion comes first

`prefers-reduced-motion` — MDN banner: widely available since January 2020. Its values are
`no-preference` and `reduce`. MDN notes that scaling or panning large objects can be a vestibular
motion trigger.

Write motion so that the reduced case is the default, and the animation is added for people who
have not asked for less:

```css
.drawer { transition: opacity 150ms; }

@media (prefers-reduced-motion: no-preference) {
  .drawer { transition: opacity 150ms, translate 250ms; }
}
```

Or keep the animation as the base and remove it under `reduce`. Either way:

- Reduced does not mean none. A short fade or colour change is usually fine. Movement across the
  screen, zooming, parallax and anything that loops are what to remove.
- The preference applies to every technique on this page. A view transition and a scroll-driven
  animation are motion too, and each needs the same guard.

## Entry and exit transitions: `@starting-style`

MDN banner: Baseline 2024, newly available since August 2024.

A transition needs a before and an after. An element that has just been rendered, or has just
changed from `display: none`, has no before, so by default nothing animates.
`@starting-style` supplies the before.

```css
[popover] {
  opacity: 0;
  transform: scaleX(0);
  transition:
    opacity 0.3s,
    transform 0.3s,
    overlay 0.3s allow-discrete,
    display 0.3s allow-discrete;
}

[popover]:popover-open {
  opacity: 1;
  transform: scaleX(1);
}

/* must come after the rule it starts from */
@starting-style {
  [popover]:popover-open {
    opacity: 0;
    transform: scaleX(0);
  }
}
```

- It can be a standalone block holding rules, as above, or be nested inside a rule and hold
  declarations only.
- Starting styles apply when the element gets its first style update: when it is first
  rendered, or when it changes from `display: none` to a visible value.
- **Order matters.** The `@starting-style` rule has the same specificity as the rule it pairs
  with, so it must come after that rule or it is overridden.
- **Exit does not use it.** Leaving, the element transitions to its default styles: in the
  example, the plain `[popover]` rule.
- **`display` and `overlay` are discrete properties.** List them in the transition with
  `allow-discrete` (the `transition-behavior` value), so the element stays rendered, and stays in
  the top layer, until the fade has finished. Without that, an exit animation is cut off at
  once.

## What to animate

Long-standing practice, not re-read on the check date.

- Animate `opacity` and transforms (`translate`, `scale`, `rotate`, or `transform`). The browser
  can usually do these without redoing layout. Animating `width`, `height`, `top`, `left` or
  margins makes the browser lay the page out again on every frame.
- The individual transform properties (`translate`, `rotate`, `scale`) are in the Baseline 2023
  list. They animate independently, so a hover scale does not overwrite a positioning translate.
- Keep interface transitions short. Use `linear()` (Baseline 2023 list) when a spring or bounce
  curve is needed and a cubic-bezier cannot draw it.

## View transitions within one document

In the Baseline 2025 list.

The browser takes a snapshot of the old state, lets you change the DOM, takes a snapshot of the
new state, and cross-fades between them. A named element is animated on its own, from its old
position and size to its new ones.

```js
function show(next) {
  if (!document.startViewTransition) { render(next); return; }   // no support: just update
  document.startViewTransition(() => render(next));
}
```

```css
.hero-image { view-transition-name: hero; }

::view-transition-old(hero),
::view-transition-new(hero) { animation-duration: 300ms; }

@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*),
  ::view-transition-old(*),
  ::view-transition-new(*) { animation: none !important; }
}
```

- `view-transition-name` marks an element to be animated separately. `view-transition-class`
  lets several named elements share one set of animation rules.
- The pseudo-elements `::view-transition-group()`, `::view-transition-old()` and
  `::view-transition-new()` are where the animation is customised. `:active-view-transition`
  matches the root while a transition runs.
- Give each name to one rendered element at a time. Two elements with the same name at the same
  moment make the transition fail. (Long-standing behaviour of the API. It was not in the notes
  taken from the page.)
- Frameworks often wrap this call. Use the framework's own mechanism where it has one.

## View transitions across documents

MDN's banner on `@view-transition`: Baseline 2026, newly available since December 2026, which is
the month of the check. Treat it as the newest feature in this skill. It is safe as an
enhancement, because a browser without it simply navigates.

```css
@view-transition {
  navigation: auto;
}
```

- **Both pages must opt in.** The rule has to be in the CSS of the page being left and of the
  page being entered. Put it in the shared stylesheet.
- With `navigation: auto`, a transition runs when the navigation is same-origin, has no
  cross-origin redirect, and is a `traverse`, `push` or `replace` navigation. For `push` and
  `replace` it must come from the person acting on the page content, not from the browser's own
  interface.
- `navigation: none` turns it off for a document.
- `types: slide;` names transition types, which styles can then target to vary the animation.
- Element names work as within one document: give the matching element on both pages the same
  `view-transition-name`.
- Guard it for reduced motion by placing the rule inside
  `@media (prefers-reduced-motion: no-preference)`.

## Scroll-driven animations

MDN's banner on `animation-timeline`: Baseline 2026, newly available since October 2026. Check
the project's target, and make sure the page is complete without the animation.

An ordinary keyframe animation, with its progress tied to scrolling instead of to a clock.

```css
@keyframes grow { from { scale: 0 1; } to { scale: 1 1; } }

.reading-progress { display: none; }           /* without support: no bar at all */

@supports (animation-timeline: scroll()) {
  .reading-progress {
    display: block;
    transform-origin: 0 50%;
    animation: grow linear both;
    animation-timeline: scroll(root block);    /* after the shorthand: see below */
  }
}

@keyframes reveal { from { opacity: 0; translate: 0 2rem; } to { opacity: 1; translate: 0 0; } }

@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: view()) {
    .card {
      animation: reveal linear both;
      animation-timeline: view();
      animation-range: entry 0% entry 100%;
    }
  }
}
```

- `animation-timeline` takes `scroll()` (progress of a scroll container), `view()` (progress of
  the element through the visible area), a named timeline, `auto` (the normal clock) or `none`.
- **Declare `animation-timeline` after the `animation` shorthand.** The shorthand resets it to
  `auto` and cannot set it. Written before the shorthand, it is silently undone.
- `animation-range` limits the part of the timeline the animation covers.
- Named timelines: `scroll-timeline` or `view-timeline` on the element that scrolls or is
  tracked. When the animated element is not inside that element, declare the name with
  `timeline-scope` on an ancestor of both.
- **Fallback.** A browser without scroll timelines ignores `animation-timeline` and is left
  with an ordinary animation. By the ordinary rules, that plays once on the clock if it has a
  duration, and jumps straight to its end state if it has none. Neither is what you meant: a
  progress bar would sit full. Guard with `@supports`, as in both examples above, so that the
  result without support is one you chose. MDN's own example uses
  `@supports not (scroll-timeline: --main-timeline)` to style the fallback.
- Never hide content that is only revealed by a scroll animation unless the guard guarantees
  the animation exists.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@starting-style
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion
- https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@view-transition
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/animation-timeline
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations
- https://web.dev/baseline/2023
- https://web.dev/baseline/2025
