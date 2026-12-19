# JavaScript — the DOM, events and forms without a framework

This page covers how plain JavaScript reads and changes a page: building elements safely, listening with one delegated handler, cleaning listeners up, and enhancing a form that already works without script.

> Read on 2026-12-19: MDN's pages on `addEventListener` and on custom elements (for the
> script-timing note). The other DOM methods named here are long-standing and were not re-read
> on that date; they are marked where a detail matters. The markup a script works on (labels,
> buttons, `dialog`, `popover`, constraint attributes) belongs to the `html` skill: read its
> `html/references/forms-and-validation.md` and
> `html/references/native-dialog-popover-details.md`
> before writing a script that rebuilds what an element already does.

## Start from markup that works

A link that navigates, a form that posts, a `details` that opens and a `dialog` opened by a
`button` with `commandfor` all work before any script loads (see the `html` skill). Script adds
to them: it sends the form with `fetch`, validates as the person types, or keeps state across
views. When the script fails to load, the page still does its job.

Load scripts with `type="module"` (deferred by default) or `defer`. A deferred script runs after
the document is parsed, so it needs no `DOMContentLoaded` wrapper (long-standing, not re-read).

## Reading and writing the DOM

| Task | Use | Avoid |
|---|---|---|
| Find one element | `root.querySelector("[data-cart]")` | Selectors tied to styling classes that a designer may rename |
| Find many | `root.querySelectorAll(...)`, a static list | Live `getElementsBy*` collections in a loop that changes the DOM |
| Put text in | `el.textContent = value` | `innerHTML` with any value that is not a fixed string you wrote |
| Build structure | `document.createElement`, `append`, or clone a `template` element's `content` | String concatenation into `innerHTML` |
| Replace all children | `el.replaceChildren(...nodes)` | `el.innerHTML = ""` followed by appends |
| Store data on an element | `data-*` attributes read through `el.dataset` | Expando properties on DOM nodes |
| Show and hide | the `hidden` attribute, or a class the CSS owns | Inline `style` writes for state |

A `template` is the safe way to build repeated structure: the markup is fixed and written by you,
and the data goes in through `textContent` and attribute setters.

```js
const tpl = document.querySelector("#row-template");
function renderRow(item) {
  const row = tpl.content.firstElementChild.cloneNode(true);
  row.querySelector("[data-name]").textContent = item.name;
  row.querySelector("a").href = safeUrl(item.url); // scheme checked: see security-xss-csp.md
  return row;
}
list.replaceChildren(...items.map(renderRow));
```

Setting an attribute is safe for most attributes and not for every one: `href`, `src`,
`srcdoc`, `action`, `formaction` and any `on*` attribute can run or load code. Those need the
checks in [`security-xss-csp.md`](security-xss-csp.md).

### Layout: read, then write

Reading a size or position (`offsetHeight`, `getBoundingClientRect()`) after a style change
forces the browser to lay the page out at once. Alternating reads and writes in a loop does that
on every turn. Read everything first, then write everything, and put visual updates in a
`requestAnimationFrame` callback (long-standing, not re-read). The `css` skill's
`css/references/performance.md` covers the CSS side.

## Events

### One listener on the container

Put one listener on a stable ancestor and find the element that was meant with `closest`. It
handles rows added later, and there is one listener to remove instead of a hundred.

```js
list.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button || !list.contains(button)) return;
  if (button.dataset.action === "remove") removeItem(button.closest("li").dataset.id);
});
```

`event.target` is the innermost element clicked, which may be an icon inside the button; that is
why `closest` is needed (long-standing). Events that do not bubble, such as `focus` and `blur`,
have bubbling partners (`focusin`, `focusout`) for delegation (long-standing, not re-read).

### The options object

From MDN's `addEventListener` page:

- **`signal`** removes the listener when its `AbortController` aborts. One controller per
  component, aborted on teardown, removes every listener that component added. This is the
  simplest way to avoid leaks.
- **`once: true`** removes the listener after its first call.
- **`passive: true`** promises the listener will not call `preventDefault()`, so the browser can
  start scrolling at once. For `wheel`, `touchstart` and `touchmove` on `window`, `document`, the
  root element and `body`, passive is already the default; to cancel scrolling there you must
  write `passive: false`.
- **`capture: true`** runs the listener on the way down, before targets inside it.

```js
const controller = new AbortController();
const { signal } = controller;
window.addEventListener("resize", onResize, { signal, passive: true });
form.addEventListener("submit", onSubmit, { signal });
// on teardown:
controller.abort();
```

Two traps MDN names: inside an arrow-function handler `this` is not the element (use
`event.currentTarget`), and an anonymous function cannot be removed with `removeEventListener`
because each one is a new object. `signal` avoids both.

### Custom events between parts of the page

`el.dispatchEvent(new CustomEvent("cart:change", { detail: { count }, bubbles: true }))` lets a
component announce a change without knowing who listens. Put data in `detail`, prefix the name
so it cannot clash with a native event, and set `bubbles` if an ancestor should hear it
(long-standing, not re-read).

## Forms

Let the form keep working without script, then enhance its submit.

```js
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form, event.submitter); // includes the button that was pressed
  const button = event.submitter;
  button.disabled = true;
  try {
    const response = await fetch(form.action, { method: form.method, body: data });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    showSuccess();
  } catch (err) {
    showError(err);
  } finally {
    button.disabled = false;
  }
});
```

- **`FormData` reads the form as the browser would send it**, by `name`, including files. Pass
  it straight as the `body`; do not set `Content-Type` yourself, or the multipart boundary is
  lost. To send JSON instead, use `Object.fromEntries(data)` (fields with several values need
  `getAll`). (Long-standing, not re-read.)
- **Send a form from script with `form.requestSubmit()`**, which runs validation and fires
  `submit`; `form.submit()` does neither (long-standing, not re-read).
- **Constraint validation first.** The attributes in the markup (`required`, `type`, `pattern`)
  do most of the work. `field.setCustomValidity("message")` adds a rule the attributes cannot
  express, and must be reset to `""` when the value becomes valid, or the field stays invalid.
  `form.reportValidity()` shows the messages (long-standing, not re-read).
- **Disable the submit button while the request runs**, and enable it in `finally`, so a double
  click does not send twice and a failure does not leave the form stuck.
- **The server validates again.** Script validation is for the person, not for security.
- **Errors are text next to the field**, linked with `aria-describedby`, as the `html` skill
  describes. After a failed submit, move focus to the error summary or the first invalid field.

## Focus and announcements

When script changes what is on screen, it owns where focus goes. Opening a `dialog` with
`showModal()` moves focus in and returns it on close by itself. Replacing a view by hand does
not: move focus to the new view's heading (give it `tabindex="-1"`) and keep the URL in step.
Status messages that appear without a focus change go in a live region that exists before the
message is written into it (long-standing, not re-read; see the `html` skill's
`html/references/accessibility-wcag-22.md`).

## Sources

- https://developer.mozilla.org/en-US/docs/Web/API/EventTarget/addEventListener
- https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_custom_elements
