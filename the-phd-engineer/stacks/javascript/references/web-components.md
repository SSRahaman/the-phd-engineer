# JavaScript — Web Components: custom elements, shadow DOM and templates

This page says when a custom element is the right tool, how to write one whose lifecycle, attributes, events and styles behave, and which parts of the platform it can rely on today.

> Read on 2026-12-19: MDN's "Using custom elements" page (a copy stored on 2026-12-16), and
> web.dev's Baseline lists for 2023 and 2024. Shadow DOM details marked below are long-standing
> and were not re-read on that date. Declarative shadow DOM in markup is covered by the `html`
> skill (`html/references/versions.md` gives its status).

## When to write one

A custom element is a good fit for a self-contained widget that must work in any page, whatever
framework or none: a date field, a disclosure group, a copy button, an embeddable card. It is a
poor fit for application state that spans the page; that is ordinary modules and events.

Before writing one, check whether a native element already does the job: `dialog`, `popover`,
`details`, `input type="date"` and the rest (see the `html` skill). A custom element that rebuilds
a native one owes all of its keyboard and accessibility behaviour.

## The two kinds, and the one to use

- **Autonomous** elements extend `HTMLElement` and are written as `<copy-button>`.
- **Customised built-ins** extend a native element (`extends: "p"`) and are written as
  `<p is="word-count">`. MDN: "Safari does not plan to support customized built-in elements."
  Do not use them in a page that must work in Safari.

A name must start with a lowercase letter and contain a hyphen (MDN). Prefix the project's
elements (`acme-`) so they cannot clash with another library's.

## The lifecycle, from MDN

```js
class CopyButton extends HTMLElement {
  static observedAttributes = ["text"];
  #controller;

  constructor() {
    super();
    // set defaults, attach a shadow root, keep ElementInternals; do not read attributes here
  }
  connectedCallback() {
    this.#controller = new AbortController();
    this.addEventListener("click", () => this.#copy(), { signal: this.#controller.signal });
    this.#render();
  }
  disconnectedCallback() {
    this.#controller.abort(); // removes every listener added in connectedCallback
  }
  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue !== newValue) this.#render();
  }
  #copy() { /* … */ }
  #render() { /* … */ }
}
customElements.define("acme-copy-button", CopyButton);
```

- **Constructor:** set initial state, register listeners on the element itself, optionally
  create a shadow root. MDN: "you should not inspect the element's attributes or children, or
  add new attributes or children" there, because attributes are not available until the element
  is connected.
- **`connectedCallback()`** runs **each time** the element is added to a document, so it can
  run more than once. Make it safe to repeat, and undo it in `disconnectedCallback()`.
- **`connectedMoveCallback()`**, when defined, runs instead of the disconnect and connect pair
  when the element is moved with `Element.moveBefore()`, so state survives the move. A move with
  `insertBefore()` still disconnects and reconnects (MDN). Its own support status was not read.
- **`attributeChangedCallback()`** runs only for names in `static observedAttributes`, and also
  once during parsing for each observed attribute already in the markup.
- **`adoptedCallback()`** runs when the element moves to another document.
- **Children may not exist yet** when `connectedCallback` runs for an element written in the
  page's HTML: MDN's example runs the defining script with `defer` so the children are parsed
  first. A slot (below) avoids the problem, because the browser places children whenever they
  arrive.

## Attributes and properties

Attributes are strings in the markup; properties are values on the object. A well-behaved element
gives each public setting both, keeps them in step, and lets attribute changes flow through
`attributeChangedCallback` (long-standing, not re-read):

```js
get text() { return this.getAttribute("text") ?? ""; }
set text(value) { this.setAttribute("text", value); }
```

Rich data (arrays, objects) goes through a property only. A boolean attribute is true when
present, whatever its value: `hasAttribute`, `toggleAttribute`.

A property set before the element is defined lands on the plain object and hides the class's
setter later. Where markup may load before the script, read such values back in
`connectedCallback` (long-standing, not re-read).

## Shadow DOM, slots and styles

`this.attachShadow({ mode: "open" })` gives the element a private tree: page styles do not reach
in, and its styles do not leak out. Light-DOM children appear where the shadow tree places a
`<slot>`. (Long-standing, not re-read.)

- **Use `mode: "open"`.** A closed root stops nothing a determined script wants and gets in the
  way of tests and tools.
- **Style with a constructed stylesheet** shared by every instance:
  `const sheet = new CSSStyleSheet(); sheet.replaceSync(css);` then
  `shadowRoot.adoptedStyleSheets = [sheet]`. Constructed stylesheets are in Baseline's 2023
  list. MDN warns that a `<link rel="stylesheet">` inside a shadow root does not block paint,
  so the element can flash unstyled.
- **Let the page theme it** through CSS custom properties (they inherit into the shadow tree),
  `::part()` on elements given a `part` attribute, and `:host` and `::slotted()` inside.
- **Events from inside the shadow tree** are retargeted to the host. A custom event meant for
  the page needs `bubbles: true, composed: true` to cross the boundary.
- **Element ids do not cross the boundary.** A `label for` or `aria-labelledby` in the page
  cannot point into a shadow root. Keep the labelled control and its label in the same tree,
  or use `ElementInternals` (below).

## ElementInternals: states, forms and roles

Call `this.attachInternals()` in the constructor and keep the result private.

- **Custom states** (MDN): add and remove names in `internals.states` and style them with
  `:state(name)` from the page or the shadow tree. Only autonomous elements have them.
- **Form-associated custom elements** are in Baseline's 2023 list. With `static formAssociated
  = true`, the element takes part in its form: `internals.setFormValue(value)` sets what the
  form submits, and `internals.setValidity(...)` joins constraint validation (long-standing,
  not re-read; MDN's custom-elements page does not cover it).
- **Default semantics:** `internals.role` and the `aria*` properties give the host a role and
  state without sprouting attributes the page author could overwrite (long-standing, not
  re-read).

## Registering safely

- Define each element once. Guard a module that may load twice:
  `if (!customElements.get(name)) customElements.define(name, Class);`
- `await customElements.whenDefined(name)` before calling methods on an element that may not be
  upgraded yet.
- MDN mentions scoped custom element registries; they do not accept the `extends` option. Their
  support status was not read for this skill, so do not rely on them without checking.

## Testing

Test a custom element in a real browser (Vitest browser mode or Playwright, see
[`testing-and-tooling.md`](testing-and-tooling.md)): create it, append it, set attributes and
properties, dispatch events, assert on its shadow tree and the events it fires, remove it, and
check its listeners are gone.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_custom_elements
- https://web.dev/baseline/2023
- https://web.dev/baseline/2024
