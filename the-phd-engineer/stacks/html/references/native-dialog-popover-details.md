# HTML — native dialog, popover, details and inert

This page explains the four built-in ways to show, hide and block content, which one fits which job, and what each gives you without script.

> Read on 2026-12-16: MDN's pages on the `dialog`, `details` and `button` elements, "Using the
> Popover API" and the `inert` attribute. Support statuses are in
> [`versions.md`](versions.md). The pages for `closedby`, interest invokers and the `command`
> event were found but not read.

## Which one

| The thing is | Use | Why |
|---|---|---|
| A window that must be answered before anything else (confirm, a form, a sign-in) | `dialog` + `showModal()` | Blocks the page, traps interaction, closes on Esc |
| A panel beside the content that does not block it (a chat, a find bar) | `dialog` + `show()` | Dialog semantics without blocking |
| A menu, a picker, a "more actions" list, a tooltip-like panel | `popover` | Top layer, closes on an outside click, no blocking |
| A section the reader opens and closes in place (FAQ, advanced options) | `details` + `summary` | A disclosure with state, no script at all |
| A part of the page that must not react for now (behind a custom overlay, a step not yet reached) | `inert` | One attribute removes focus, clicks and announcements |

A scripted `div` overlay has to rebuild focus movement, Esc handling, outside-click handling,
stacking above everything else and the announcement of its role. Each of the four above does
its share of that in the browser.

## `dialog`

`dialog` is widely available: in every browser since March 2022, per its MDN banner.

```html
<button type="button" id="open-delete">Delete project</button>

<dialog id="delete-dialog" aria-labelledby="delete-title">
  <h2 id="delete-title">Delete this project?</h2>
  <p>This removes the project and its 14 files. It cannot be undone.</p>
  <form method="dialog">
    <button value="cancel" autofocus>Cancel</button>
    <button value="delete">Delete</button>
  </form>
</dialog>
```

```js
const dialog = document.querySelector("#delete-dialog");
document.querySelector("#open-delete").addEventListener("click", () => dialog.showModal());
dialog.addEventListener("close", () => {
  if (dialog.returnValue === "delete") deleteProject();
});
```

What the browser does, as MDN describes it:

- **`showModal()` makes it modal.** Everything outside the dialog becomes inert, the dialog
  is exposed with `aria-modal="true"`, and `::backdrop` styles the layer behind it.
- **Focus moves in.** It goes to the first focusable element unless one carries `autofocus`.
  MDN recommends putting `autofocus` on the element the person is expected to use first, for
  example the close or cancel button. For a destructive question, that is the safe choice.
- **Esc closes a modal dialog.** A `cancel` event fires first.
- **A `form method="dialog"` closes it.** The form's fields are not submitted anywhere, and
  the dialog's `returnValue` becomes the `value` of the button that was pressed.
- `close()` closes it from script; `requestClose()` asks to close and fires `cancel` first.

Rules:

- **Open it with `showModal()` or `show()`, never by adding the `open` attribute.** A dialog
  opened through the attribute is non-modal, and MDN advises against toggling `open`.
- **Always include a visible close button.** MDN calls it the most robust way to make sure
  everyone can close the dialog. Esc and the backdrop are extras.
- **Give it a name** with `aria-labelledby` pointing at its heading.
- **No `tabindex` on the `dialog`.** MDN: it must not be used there; the dialog is not
  interactive and does not receive focus.
- **Do not build a second focus trap.** `showModal()` already keeps interaction inside.

`closedby` sets what may close a dialog: `any` (a click or tap outside it, the platform's
close action such as Esc, or your own button or script), `closerequest` (the last two) or
`none` (your own button or script only). A dialog opened with `showModal()`
behaves as `closerequest` by default, and others as `none`. The page read gave no separate
support status for this attribute, so check it before relying on `closedby="any"` for
"click outside to close".

### Opening without script: invoker commands

A `button` can open and close a dialog declaratively. `commandfor` holds the `id` of the
target and `command` says what to do. Invoker commands are in web.dev's Baseline 2025 list.

```html
<button type="button" commandfor="help-dialog" command="show-modal">Help</button>

<dialog id="help-dialog" aria-labelledby="help-title">
  <h2 id="help-title">Keyboard shortcuts</h2>
  …
  <button type="button" commandfor="help-dialog" command="close">Close</button>
</dialog>
```

| `command` | Effect |
|---|---|
| `show-modal` | Opens a `dialog` as a modal |
| `close` | Closes a `dialog` |
| `request-close` | Asks a `dialog` to close (fires `cancel` first) |
| `show-popover`, `hide-popover`, `toggle-popover` | The same for a popover |
| A name starting with two hyphens | A custom command; the target receives a `CommandEvent` |

In a browser without invoker commands the button does nothing, so for a target that predates
2025 keep the small script, or add it as the fallback.

## `popover`

Popover is in web.dev's Baseline 2025 list. Any element becomes a popover with the `popover`
attribute and an `id`. It is hidden until shown, and when shown it sits in the top layer,
above all other content, with no `z-index` to manage.

```html
<button type="button" popovertarget="row-menu">Actions</button>

<div id="row-menu" popover role="group" aria-label="Row actions">
  <button type="button">Rename</button>
  <button type="button">Duplicate</button>
  <button type="button">Delete</button>
</div>
```

`popovertarget` on a `button` (or an `input type="button"`) names the popover.
`popovertargetaction` is `toggle` (the default), `show` or `hide`.

| `popover` value | Closes on outside click and Esc | Others stay open |
|---|---|---|
| `auto` (the default; bare `popover`) | Yes | No: opening one closes other `auto` popovers, except its own ancestors |
| `manual` | No; only its buttons or script close it | Yes |
| `hint` | Yes | Does not close `auto` popovers; closes other hints |

`hint` is meant for tooltip-like panels shown on hover or focus. MDN's page gave no support
status for it and notes it falls back to `manual` where unsupported; the related "interest
invokers" feature, which opens popovers on hover and focus without script, was not read. Check
both before use.

What the browser does for accessibility, per MDN:

- The invoking button reports an expanded or collapsed state, as `aria-expanded` would. You do
  not need to add `aria-expanded` or `aria-controls` yourself.
- The popover becomes the next stop in the focus order after its button, wherever it is in the
  DOM. Esc closes it and returns focus to the button.
- **The popover gets no widget role.** `popover` on a `div` is exposed as a group. Give it the
  element or role that says what it is. The example above is a named group of ordinary
  buttons, reached with Tab, which needs no script. A `dialog` element can carry `popover`
  too. `role="menu"` is the fuller pattern, but that role promises arrow-key navigation,
  which you then have to script and test.

Rules:

- **Place the popover right after its button in the DOM.** MDN recommends it so that reading
  order matches focus order.
- **Position it with CSS.** A popover opened by its button is anchored to that button for
  anchor positioning; this package's `css` skill covers the properties and their fallbacks.
- **From script, check before you call.** `showPopover()` on a popover that is already open
  throws. Test `el.matches(":popover-open")` first, or use `togglePopover()`.
- `beforetoggle` fires before a change and can cancel it; `toggle` fires after. Both carry
  `oldState` and `newState`.
- **A popover is not a modal.** The page behind stays usable. If the person must answer
  before continuing, that is a `dialog` with `showModal()`.

## `details` and `summary`

Widely available since January 2020, per the MDN banner; newer parts vary.

```html
<details>
  <summary>Shipping to other countries</summary>
  <p>We ship to 40 countries. Delivery takes 5 to 12 working days.</p>
</details>
```

- The `summary` is the visible, focusable control. A click or the space bar toggles it. No
  script, no ARIA: the element reports its own state.
- `open` is a boolean attribute. `open="false"` still opens it; remove the attribute to close.
- A `toggle` event fires after the state changes.
- **`name` makes an exclusive group** (web.dev's Baseline 2024 list). `details` elements with
  the same `name` allow one open at a time. They need not be next to each other. If several
  have `open` in the markup, only the first in source order opens.

```html
<details name="faq" open>
  <summary>How do I reset my password?</summary>
  …
</details>
<details name="faq">
  <summary>How do I change my email?</summary>
  …
</details>
```

  Use an exclusive group only when closing the others helps. A reader comparing two answers
  cannot keep both open. That caution is this skill's, not from the page read.
- Style the open state with `details[open]` (or `:open`, which is in web.dev's Baseline 2026
  list), the content box with `::details-content`, and the triangle through `summary`'s
  `::marker` or `list-style`.
- Put a heading inside the `summary` only if the page's outline needs it; keep the summary
  text short, because it is the control's name.

Do not use `details` for a menu or a dialog. It is a disclosure: content that opens in place
and stays in the reading order.

## `inert`

Widely available: in every browser since April 2023, per the MDN banner.

`inert` on an element switches off the element and everything inside it. As MDN lists it: no
click events, no focus, not found by find-in-page, no text selection, no editing, and removed
from the accessibility tree.

```html
<main id="app" inert>…</main>
<div class="onboarding-overlay">…</div>
```

- **Use it for what a custom overlay covers**, for the steps of a wizard that are not yet
  available, and for content sliding off screen during a transition.
- **A modal `dialog` does not need it.** `showModal()` makes the rest of the page inert by
  itself. A modal dialog also escapes inertness inherited from an ancestor; no other element
  can.
- **Inert content looks unchanged by default.** MDN makes it the author's responsibility to
  show which parts are inactive. Dim it or cover it, and remember that a person zoomed in may
  see only the inert part.
- Prefer `inert` to scattering `tabindex="-1"` and `aria-hidden="true"` over a subtree. It
  does both jobs and cannot leave a focusable element hidden from a screen reader.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog
- https://developer.mozilla.org/en-US/docs/Web/API/Popover_API/Using
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/details
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert
- https://web.dev/baseline/2024
- https://web.dev/baseline/2025
- https://web.dev/baseline/2026
