# HTML — accessibility to WCAG 2.2 AA

This page explains what WCAG 2.2 asks of markup, what it added in 2023, how names and roles work, when ARIA is the right tool, and where WCAG 3 stands.

> Read on 2026-12-16: W3C's "What's New in WCAG 2.2", "WCAG 3 Introduction", the explanation of
> success criterion 2.5.8, the "Read Me First" page of the ARIA Authoring Practices Guide and
> the "ARIA in HTML" Recommendation (first 100,000 of 120,000 characters); MDN's "Text labels
> and names", viewport, `button` and `a` pages. The full text of WCAG 2.2 was not re-read, so
> the criteria older than 2.2 that this page mentions are stated from long-standing knowledge
> and marked where they appear.

## The target

Build to **WCAG 2.2, level AA**, unless the project names another target. WCAG 2.2 has been a
W3C Recommendation since 5 October 2023. W3C describes the criteria of 2.0 and 2.1 as
essentially the same in 2.2, with the one exception below.

WCAG 3 is not a target. On the check date W3C describes it as an incomplete draft that will
change, not expected to be finished for a few more years, and says WCAG 2 will not be
deprecated for several years after that. Its advice for preparing is to meet 2.2 now.

## What 2.2 added

| Criterion | Level | What it asks | What it means in markup |
|---|---|---|---|
| 2.4.11 Focus Not Obscured (Minimum) | AA | The focused item is at least partly visible | A sticky header, a cookie banner or a chat bubble must not cover the element that has focus. Fixed bars are the usual cause. |
| 2.4.12 Focus Not Obscured (Enhanced) | AAA | The focused item is fully visible | |
| 2.4.13 Focus Appearance | AAA | The focus indicator is large and contrasting enough | Never remove the outline without a replacement. |
| 2.5.7 Dragging Movements | AA | Every drag has a simple pointer alternative | A sortable list also has "move up" and "move down" buttons; a slider also accepts a click or a typed value. |
| 2.5.8 Target Size (Minimum) | AA | Targets are at least 24 by 24 CSS pixels, with exceptions | See below. |
| 3.2.6 Consistent Help | A | Help is in the same place on every page | Put the help link or contact details in the same landmark, in the same order, across pages. |
| 3.3.7 Redundant Entry | A | Do not ask for the same information twice in a session | Offer to reuse the shipping address; prefill what was already given. |
| 3.3.8 Accessible Authentication (Minimum) | AA | Do not make people solve, recall or transcribe something to log in | Let password managers fill the form (`autocomplete`), allow paste. |
| 3.3.9 Accessible Authentication (Enhanced) | AAA | No object or image recognition to log in | |

The "what it means in markup" column is this skill's reading of each one-line summary; apart
from 2.5.8, the explanation pages of these criteria were not read.

**4.1.1 Parsing was removed.** WCAG 2.2 calls it obsolete. Valid markup still matters for a
practical reason: a duplicate `id` or an unclosed element breaks the links (`for`,
`aria-labelledby`, `aria-describedby`) that the other criteria depend on.

### Target size

The criterion as read: the target for a pointer is at least 24 by 24 CSS pixels, except when

- **Spacing.** The target is smaller, but a circle 24 CSS pixels across, centred on it, does
  not touch another target or another small target's circle.
- **Equivalent.** Another control on the same page does the same thing and meets the size.
- **Inline.** The target is in a sentence, or its size is set by the line height of the text.
- **User agent control.** The browser sets the size and the author has not changed it.
- **Essential.** A particular presentation is essential or legally required.

24 is the floor. W3C suggests aiming at the stricter 2.5.5 (level AAA) for important controls,
which uses 44 by 44 CSS pixels, and MDN recommends 44 by 44 for buttons and links. Use 44 for
primary actions and anything on a touch screen, and never go under 24 without spacing.

## Names: every control and every image

The accessible name is what a screen reader says and what voice control listens for. In order
of preference:

1. **Visible text in the element**: a button's or link's content.
2. **A `label`** for form controls, a `legend` for a `fieldset`, a `caption` for a table, a
   `figcaption` for a figure.
3. **`alt`** for an image, an `area`, an `input type="image"`.
4. **`title`** for an `iframe` (and `embed`, `object`): MDN's rule is that every frame has one
   that describes its content.
5. **`aria-labelledby`** pointing at visible text elsewhere, for a `dialog` or a `section`.
6. **`aria-label`**, when there is no visible text at all. MDN's wording: use it "if no other
   option exists".

Also required: a `title` element on every document that describes the page's purpose, and a
`lang` on the `html` element.

When a control shows text, the name should contain that text. A button that reads "Send" but
is named "Submit form" by `aria-label` cannot be activated by a person who says "click Send".
(WCAG 2.5.3, Label in Name; long-standing, not re-read.)

## ARIA: last, and exactly

The ARIA Authoring Practices Guide opens with "No ARIA is better than Bad ARIA", and gives two
reasons.

- **A role is a promise.** `role="button"` promises button behaviour. Unlike an HTML element,
  a role brings no keyboard handling and no styling. The author must supply both.
- **ARIA both cloaks and enhances.** Some attributes override what the element was, so a
  wrong one hides real semantics from the people who rely on them.

The "ARIA in HTML" Recommendation turns that into rules:

| Rule | Example |
|---|---|
| Do not set a role or `aria-*` value that the element already has (not recommended) | `button role="button"`, `nav role="navigation"`, `li role="listitem"` |
| Never set one that conflicts with the element (not allowed) | `button role="heading"` |
| A native state wins over its ARIA twin; do not set both | `input type="checkbox" checked aria-checked="false"` is wrong; never put `aria-checked` on a native checkbox |
| Never put `aria-hidden="true"` on `body` | |
| `main` and `details` take no other role; `dialog` takes only `alertdialog` | |
| Do not disable a link with `aria-disabled="true"`; remove the `href` | |
| `role="button"` on `summary` is unnecessary and can cause problems | |

Where ARIA is the right tool:

- **State that HTML cannot express**: `aria-expanded` on a button that shows and hides a
  region you scripted yourself, `aria-current="page"` on the current link in a `nav`,
  `aria-pressed` on a toggle button. (These three attributes are long-standing practice, not
  re-read; `popover` and `details` report their open state without them.)
- **Relationships**: `aria-describedby` for hints and errors, `aria-labelledby` for names.
- **Live updates**: `role="alert"` or `aria-live` for a message that appears without a page
  load. See [`forms-and-validation.md`](forms-and-validation.md).
- **A widget HTML does not have** (tabs, a combobox, a tree). Follow the pattern in the ARIA
  Authoring Practices Guide completely, including its keyboard model, and test it. The guide
  itself warns that its examples are not marked for mobile or touch support and that some
  ARIA features are not supported in any mobile browser.

Do not put `aria-hidden="true"` on anything that can receive focus: the element would be
focusable but silent. (Long-standing rule; it was not in the part of the Recommendation read.)

## Keyboard

Everything that works with a pointer works with the keyboard. (WCAG 2.1.1; long-standing, not
re-read.) Native elements give this for free, which is the main reason to use them.

- **Tab order follows the DOM.** Put elements in the order they should be reached, and let
  CSS place them. Do not use a positive `tabindex`. `tabindex="0"` adds an element to the
  order and `tabindex="-1"` makes it focusable from script only; both are for scripted widgets,
  not for making a `div` into a button. (Long-standing behaviour, not re-read.)
- **Focus is always visible.** If the design removes the default outline, it supplies its own
  focus style in its place (the `:focus-visible` selector; long-standing, not re-read).
- **Focus is never lost.** When content is removed (a row deleted, a scripted overlay closed),
  move focus to a sensible place, usually the control that opened it. For a popover, MDN
  states that Esc returns focus to the invoker; check what your `dialog` does on close.
- **Hidden content is really hidden.** Content that is off screen but still focusable traps a
  keyboard user in something they cannot see. Use the `hidden` attribute, `display: none`, or
  `inert` on the container. `inert` removes a subtree from focus, clicks, find-in-page and the
  accessibility tree in one attribute; see
  [`native-dialog-popover-details.md`](native-dialog-popover-details.md).

## Zoom, text and language

- **Never disable zoom.** MDN's viewport page: `user-scalable=no` "prevents people experiencing
  low vision conditions from being able to read and understand page content", WCAG requires
  at least 2x scaling, and 5x is the better practice. The recommended tag is
  `meta name="viewport" content="width=device-width"`.
- **Set `lang`** on `html`, and on any passage in another language, so a screen reader uses
  the right pronunciation.
- **Text is text.** Do not put words in images when real text can do the job.
- Text contrast and reflow at narrow widths are CSS concerns; the numbers WCAG sets for them
  were not re-read for this skill, so take them from the WCAG quick reference when you need
  them.

## Checking

An automated checker such as `axe-core` finds what can be decided from the DOM: a missing
name, an invalid role, a duplicate `id`. It cannot decide whether a name is meaningful, whether
the focus order makes sense, or whether a custom widget behaves like the role it claims. Those
need the keyboard walk and, for anything with state, a screen reader. The Authoring Practices
Guide says the same of its own examples: test each browser and assistive technology pair
before using a pattern in production.

## Sources

- https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/
- https://www.w3.org/WAI/standards-guidelines/wcag/wcag3-intro/
- https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html
- https://www.w3.org/WAI/ARIA/apg/practices/read-me-first/
- https://www.w3.org/TR/2026/REC-html-aria-20260811/
- https://developer.mozilla.org/en-US/docs/Web/Accessibility/Guides/Understanding_WCAG/Text_labels_and_names
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/a
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert
