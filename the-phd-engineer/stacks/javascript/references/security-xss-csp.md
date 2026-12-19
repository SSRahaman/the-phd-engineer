# JavaScript — security in the browser: injection sinks, Trusted Types, CSP, messages and prototype pollution

This page covers the security decisions made in script: which DOM calls turn a string into code or markup, how Trusted Types and a strict Content Security Policy make those calls safe by construction, and the other attacks that live in client code.

> Read on 2026-12-19: MDN's pages on the Trusted Types API, Content Security Policy,
> `Window.postMessage()`, prototype pollution, `Element.setHTML()`, import maps and
> `RegExp.escape()`. The markup side (template encoding, raw-HTML switches in frameworks, the JSON
> data block, links, frames, Subresource Integrity) is in the `html` skill's
> `html/references/security-in-markup.md`; read it with this page. The response headers are sent
> by the server, which the `node-backend` skill and each framework skill cover.

## The idea

Every cross-site scripting bug is a string that reached a place where the browser treats it as
markup, code or a script URL. Those places are called **sinks**. The safe pattern is to never
hand a sink a string you did not write: put data in through `textContent`, attribute setters and
`dataset`, and let a policy check anything that must be markup.

## The sinks

MDN's Trusted Types page groups them by what each one would accept in a Trusted Types world:

| Kind | Sinks |
|---|---|
| HTML | `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `document.writeln`, `DOMParser.parseFromString`, `Range.createContextualFragment`, `iframe.srcdoc`, the `*HTMLUnsafe()` methods |
| Script | `eval`, the `Function`, `AsyncFunction` and `GeneratorFunction` constructors, a `script` element's `text`, `textContent` and `innerText`, `setAttribute` (its value), and `setTimeout` or `setInterval` given a string |
| Script URL | a `script` element's `src`, `navigator.serviceWorker.register`, `importScripts`, the `Worker` and `SharedWorker` constructors |

Two more that Trusted Types does not cover and that still run code: an `href` or `src` set to a
`javascript:` URL, and an `on*` attribute set through `setAttribute` (long-standing, not
re-read; the second is in MDN's list through `setAttribute`).

## Showing HTML you did not write

1. **Can it be text?** Then `textContent`. Most "render this comment" tasks are text.
2. **It must be markup** (rich text, rendered Markdown): sanitise it with a maintained
   sanitiser at the point of insertion. MDN's Trusted Types example uses DOMPurify
   (`dompurify` 3.5.1 on the check date; only its version was read). Use the sanitiser the
   project already has; adding one is the owner's decision.
3. **`element.setHTML()`** parses, sanitises and inserts in one call, and always removes
   `script` elements and event-handler attributes, whatever the configuration (MDN). On the check
   date it was **limited availability**: feature-detect it and keep the sanitiser path (the
   `html` skill shows the code).
4. **Never write the sanitiser yourself** with regular expressions or string replacement.

## Trusted Types: make the safe path the only path

On the check date MDN marked Trusted Types **Baseline 2026, newly available since February 2026**,
and web.dev's 2026 list includes it. With the CSP directive `require-trusted-types-for 'script'`,
the browser **throws a `TypeError`** when a plain string reaches any sink above. Code must pass a
`TrustedHTML`, `TrustedScript` or `TrustedScriptURL`, which only a named policy can make:

```js
// One module owns the policies; nothing else calls createPolicy.
export const htmlPolicy = globalThis.trustedTypes?.createPolicy("app-html", {
  createHTML: (input) => DOMPurify.sanitize(input),
}) ?? { createHTML: (input) => DOMPurify.sanitize(input) }; // older browsers: same sanitiser

element.innerHTML = htmlPolicy.createHTML(untrusted);
```

Header to pair with it (sent by the server):

```http
Content-Security-Policy: require-trusted-types-for 'script'; trusted-types app-html
```

- **`trusted-types`** lists the policy names that may be created; `createPolicy` with any other
  name throws (MDN). Keep the list short: each policy is a place to review.
- **A policy named `default`** receives every plain string that reaches a sink. MDN recommends it
  only while migrating old code; it hides where the strings come from.
- **`trusted-types-eval`** allows `eval` and its relatives only where Trusted Types are enforced
  (MDN). Better: remove the `eval`.
- **Roll it out in report-only mode first.** MDN's CSP guide: send the policy as
  `Content-Security-Policy-Report-Only`, read the reports, fix each sink, then enforce. Libraries
  that write `innerHTML` will show up in the reports too.
- Trusted Types proves a policy was called. It does not clean anything: the policy's function
  is what makes the value safe.

## A strict Content Security Policy

The server sends it; script has to be written so the policy can be strict. MDN's guide recommends
a nonce- or hash-based policy over a list of allowed hosts, which is "hard to get right":

```http
Content-Security-Policy:
  script-src 'nonce-{RANDOM}' 'strict-dynamic';
  object-src 'none';
  base-uri 'none';
```

What that asks of your JavaScript (MDN):

- **No inline event handlers** (`onclick="…"`) and **no `javascript:` URLs**: both are blocked.
  Attach listeners with `addEventListener`.
- **No `eval`, `new Function` or string timers:** `'unsafe-eval'` is the switch that would allow
  them, and MDN says to avoid it.
- **The nonce is new and unpredictable for every response,** and a page carrying one is sent
  with `Cache-Control: private`. `'strict-dynamic'` lets a trusted script load others without
  their own nonce, which MDN notes makes the policy less strict.
- Modules loaded through an import map can be pinned with the map's `integrity` key (MDN's
  import-map page); scripts from other origins carry `integrity` attributes (the `html` skill).

## URLs from data

Before a URL from data goes into `href`, `src`, `action`, `location` or `window.open`, parse it
and allow only the schemes you mean (long-standing, not re-read):

```js
export function safeUrl(value, base = location.href) {
  if (!URL.canParse(value, base)) return "about:blank";
  const url = new URL(value, base);
  return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : "about:blank";
}
```

A redirect target taken from the query string (`?next=/account`) must also be checked to be on
your own origin (`url.origin === location.origin`), or the page becomes an open redirect.

## Messages between windows (MDN)

- If the page does not expect messages from other sites, **add no `message` listener at all**.
- If it does, **check `event.origin`** against an exact origin (and `event.source` where it
  matters), then **validate the message's shape** as you would any untrusted input.
- When sending, **name the exact target origin**, never `"*"`: the other window may have been
  navigated somewhere else without your knowledge.

```js
window.addEventListener("message", (event) => {
  if (event.origin !== "https://widget.example.com") return;
  const msg = parseWidgetMessage(event.data); // throws on anything unexpected
  handle(msg);
});
frame.contentWindow.postMessage({ type: "init" }, "https://widget.example.com");
```

## Prototype pollution (MDN)

Code that writes `obj[key1][key2] = value` with keys from a query string, JSON or a form can
write to `Object.prototype` when a key is `__proto__` (or `constructor` then `prototype`). Every
object then appears to have that property: an `isAdmin` check passes, or a `fetch` options object
suddenly has a `method` and a `body`. Merging untrusted JSON with `Object.assign` or a `for...in`
copy triggers it; MDN notes spreading does not, because spreading does not call setters.

Defences, from MDN's page:

- **Validate input with a schema and reject unknown properties.** If keys must be dynamic, refuse
  `__proto__`, `constructor` and `prototype`.
- **Use `Map` for data keyed by input;** `map.get(k)` never reads the prototype.
- **Create lookup objects without a prototype:** `Object.create(null)` or `{ __proto__: null }`.
- **Check own properties** with `Object.hasOwn()` before trusting a flag, and give options
  objects defaults so a missing key never falls through to the prototype.
- Prefer `for...of` over `Object.keys()` to `for...in`.
- `Object.freeze(Object.prototype)` after polyfills load blocks the write; Node.js has
  `--disable-proto`. Both are extra layers, not fixes.

## Everything else that lives in client code

- **Everything shipped to the browser is public.** No API secret, private key or admin token
  belongs in client JavaScript or in a build-time variable that is inlined into it. A key the
  browser needs is one meant to be public (a publishable key) and is limited on the server.
  (Long-standing, not re-read.)
- **Never build a regular expression from input** without `RegExp.escape()` (Baseline 2025).
  Even escaped, a pattern applied to long input can be slow; cap input length.
- **`JSON.parse`** is safe to call on untrusted text; what comes out is still untrusted data.
- **Dependencies are code you run.** Keep the lockfile committed, run `npm audit` (or the
  project's equivalent), and read what a new package does before adding it. Adding one is the
  owner's decision.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/API/Trusted_Types_API
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP
- https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage
- https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution
- https://developer.mozilla.org/en-US/docs/Web/API/Element/setHTML
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RegExp/escape
- https://web.dev/baseline/2026
