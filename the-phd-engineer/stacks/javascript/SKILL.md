---
name: javascript
description: >-
  Covers plain JavaScript as it is written today, in the browser and in Node.js scripts with no
  framework: ES modules and import maps, async code, fetch with AbortController, streams, the
  DOM and event delegation, forms and FormData, Web Components (custom elements, shadow DOM,
  templates), storage (localStorage, IndexedDB, quotas), workers and service workers, the
  Navigation API, Temporal, using declarations and the ES2024 to ES2026 features, each with its
  Baseline date. Covers security (innerHTML and other sinks, Trusted Types, a strict CSP,
  postMessage origin checks, prototype pollution), testing with node:test, Vitest and
  Playwright, and ESLint 10 flat config. Use whenever the code is plain JS (no React, Vue,
  Angular or Svelte), a script tag, a small widget or a browser extension, or the user says
  vanilla JS. Trusted Types, the Navigation API, Temporal and using all reached every major
  browser during 2026, so a remembered answer is often a library or a workaround the platform
  no longer needs.
---

# JavaScript — plain JavaScript that uses the platform as it is today

> **Versions checked 2026-12-19.** APIs and defaults in this stack move. Before you rely on a
> version, a default or an API shape from this skill, open
> [`references/versions.md`](references/versions.md). If it is more than 45 days old,
> or the project pins another major, check the official registry and the official changelog first.
> When this skill and the live docs disagree, the live docs win, and you say so in the log.

This skill covers JavaScript written without a UI framework: the language itself, the DOM and
events, forms, async work and the network, Web Components, storage, workers and service workers,
the security decisions made in script, and how such a project is tested and linted. It does not
cover the markup a script works on (the `html` skill), styles (the `css` and `tailwindcss`
skills), the type system (the `typescript` skill), HTTP servers in Node.js (the `node-backend`
skill) or the Node.js runtime itself (the event loop in depth, streams, the permission model:
the `nodejs` skill). Code inside React, Next.js, Vue, Angular or Svelte follows that framework's
skill first; the language and security rules here still apply.
Visual design decisions: consult `ui-ux-pro-max`. The project's own design system, house components and tokens win over both.

**Read the project before you write a line.** Open `package.json` (`type`, `engines`,
`scripts`, `devDependencies`, any `browserslist`), then find how this project already selects
elements, listens for events, calls its API, stores data and tests. Follow that pattern. The
rules below fill the gaps the project left; they do not replace a convention it already has.

## The mental models that prevent the expensive bugs

1. **The page works before your script does.** A link navigates, a form posts, a `dialog`
   opens from a button, before one line of JavaScript runs. Script enhances markup that already
   works; it does not rebuild what an element already does. When the script fails to load, the
   page still does its job.
2. **One thread runs everything, and `await` is not parallel.** While a task runs, the page
   cannot answer a click or paint. `await` ends a piece of the function and lets other work in,
   so anything read before an `await` may be stale after it, and two requests may answer in
   either order.
3. **Every piece of async work has an owner who can cancel it.** A promise cannot be cancelled;
   an `AbortSignal` can. The view that started a request, a listener or a timer aborts it when
   it goes away, or the work finishes into a page that has moved on.
4. **A string that reaches a sink becomes code.** `innerHTML`, `eval`, a string timer, a
   `script` element's `src`, a `javascript:` URL: each turns text into markup or code. Data goes
   in through `textContent` and attribute setters; markup goes through a sanitiser and, where the
   browser enforces it, a Trusted Types policy.
5. **An edition is not support; Baseline is.** ES2026 lists `Error.isError`, yet MDN marked it
   limited on the check date; by MDN's banners, Temporal and `using` reached every major
   browser in December 2026 and are not in an edition yet. What the project's browsers run is
   the version that matters.
6. **Modules are the unit of code.** Each file is strict, runs once however often it is
   imported, keeps its names to itself, and is loaded by URL. A bare package name needs an
   import map or a bundler in the browser.
7. **Local data is a cache the browser may delete.** Storage is best-effort until the person
   grants persistence, Safari clears script-written data after seven days without a visit, and
   anything in `localStorage` is readable by any script on the page.

## The rules that matter most

1. **Check the Baseline status before using any feature from 2024 on.** Find it in
   [`references/versions.md`](references/versions.md) and compare it with the project's
   browser target. Without a stated target, use what is widely available and feature-check what
   is newly available or limited. A polyfill is a new dependency and the owner's decision.
2. **Write modules.** `type="module"` in the page, `"type": "module"` in `package.json`,
   `import` and `export`, `node:` prefixes for Node.js built-ins. No globals shared through
   `window`. Why: scripts sharing globals overwrite each other's names and load in an order
   nobody wrote down.
3. **Put text in with `textContent`, never `innerHTML`.** Build structure from a `template` or
   `createElement`. Any HTML that came from data goes through the project's sanitiser at the
   point of insertion. Why: one `innerHTML` with a user's string is a stored XSS bug.
4. **Check URLs from data before they become an `href`, a `src` or a redirect.** Parse with
   `URL`, allow `https:` and `http:` (and `mailto:` where meant), and keep redirects on your own
   origin. Why: encoding does not make `javascript:` safe, and an unchecked `?next=` is an open
   redirect.
5. **Check `response.ok` after every `fetch`.** A 404 or 500 fulfils the promise; only a
   network failure rejects it. Give every request a signal: a timeout at least, and the owner's
   abort where the result can become unwanted. Treat an `AbortError` as expected, not as a
   failure to report.
6. **Never leave a promise unhandled.** Await it, return it, or attach `.catch`. Do not pass
   an `async` function to `forEach`. Bound how many requests run at once. Why: an unhandled
   rejection is a silent bug in the browser and a crashed process in Node.js.
7. **Delegate events, and remove listeners with a signal.** One listener on a stable container
   with `event.target.closest(...)`, and an `AbortController` per component aborted on teardown.
   Why: per-element listeners leak when rows are replaced and miss rows added later.
8. **Enhance forms instead of replacing them.** Listen for `submit`, send `new FormData(form,
   event.submitter)` without setting `Content-Type`, disable the submit button until the request
   ends, show errors as text by the field, and validate again on the server.
9. **Keep secrets and sessions out of the browser's script-readable storage and out of the
   bundle.** No tokens in `localStorage`, no API secrets in client code or inlined build
   variables. Why: any injected script reads both, and everything shipped is public.
10. **Verify the sender of every `message` event and name the target of every
    `postMessage`.** Check `event.origin` against an exact value, validate the message's shape,
    and never send to `"*"`.
11. **Never merge untrusted objects into plain objects.** Validate against a schema that rejects
    unknown keys, refuse `__proto__`, `constructor` and `prototype` as dynamic keys, and use `Map`
    for data keyed by input. Why: one polluted prototype turns every `isAdmin` check true.
12. **Keep long work off the main thread.** Split loops and yield between pieces
    (`scheduler.yield()` where supported, a zero timeout otherwise), or move the work to a
    module worker. Why: a task longer than a frame makes the page ignore input.
13. **Write code a strict CSP allows.** No inline handlers, no `javascript:` URLs, no `eval`,
    `new Function` or string timers. Why: these are what a nonce-based policy and Trusted Types
    refuse, and a project that adds a policy later should not have to rewrite its scripts.
14. **Use the platform's built-ins before a dependency.** `structuredClone`, `URL`, `Intl`,
    `crypto.randomUUID()`, the `Set` methods, iterator helpers, `Map.groupBy`,
    `Uint8Array.fromBase64`: each one replaces a library a remembered answer would reach for.

## Workflow: adding behaviour to a page

1. **Find the precedent.** Locate the closest existing script in the project and read it end to
   end: how it finds elements, listens, calls the API, handles errors and is tested.
2. **Check the markup first.** If a native element or attribute does the job (`dialog`,
   `popover`, `details`, constraint validation), use it and write no script for that part. Read
   the `html` skill for the element.
3. **Write the module.** One module per feature, exporting an `init(root)` (or a custom element)
   that takes its container, finds its parts inside it, and returns or owns an `AbortController`
   for teardown.
4. **Wire events by delegation** on the container, with `{ signal }`.
5. **Write the async path with every failure in it:** a timeout, an abort, a non-OK status, a
   malformed body, and the state the page shows for each.
6. **Check every sink.** Search the change for `innerHTML`, `insertAdjacentHTML`, `outerHTML`,
   `document.write`, `eval`, `new Function`, string timers, `setAttribute("on`, `href =` and
   `src =`, and confirm each takes only fixed strings or checked values.
7. **Write the tests** ([`references/testing-and-tooling.md`](references/testing-and-tooling.md)):
   the pure logic in `node:test` or Vitest, the DOM behaviour in a real browser where layout,
   focus or custom elements are involved.
8. **Verify.** Run the project's formatter check, linter and `npm test`. Open the page, use the
   feature with the keyboard alone, reload with the network throttled and then offline, and
   watch the console for errors and unhandled rejections. Say in the log which of these you ran,
   and say plainly if no browser was available.

## Review checklist

- [ ] Every feature newer than 2024 is Baseline for the project's target, or feature-checked.
- [ ] Code is in modules; no globals added to `window`; Node.js built-ins use `node:`.
- [ ] No `innerHTML` or other HTML sink takes data; any HTML from data is sanitised there.
- [ ] URLs from data are parsed and their scheme allowed; redirects stay on the origin.
- [ ] Every `fetch` checks `response.ok`, has a timeout or a signal, and handles abort.
- [ ] No promise is left unhandled; no `async` callback inside `forEach`.
- [ ] Listeners are delegated where there are many targets and removed on teardown.
- [ ] Forms still work without script; the submit button cannot send twice.
- [ ] No tokens or secrets in `localStorage`, `sessionStorage` or the shipped bundle.
- [ ] `message` listeners check `event.origin` and the message shape; `postMessage` names an origin.
- [ ] Input-keyed data uses `Map` or null-prototype objects; untrusted objects are validated.
- [ ] No inline handlers, `javascript:` URLs, `eval`, `new Function` or string timers.
- [ ] Focus moves deliberately when a view changes; status messages reach a live region.
- [ ] Tests cover each failure path, and browser behaviour is tested in a browser.

## Security checklist

- [ ] The Trusted Types policies, if the project has them, are created in one module and their
      names listed in the CSP's `trusted-types` directive.
- [ ] A new strict CSP or Trusted Types rollout starts in report-only mode.
- [ ] A service worker caches nothing personal or authenticated, and has a way to remove itself.
- [ ] Third-party scripts and import-mapped modules carry `integrity`.
- [ ] Regular expressions built from input use `RegExp.escape()` and bounded input.
- [ ] The lockfile is committed and the project's audit command is clean or each finding explained.

## Testing

Use the runner the project has. For new tests: `node:test` for logic and Node.js scripts (built
in, stable); Vitest where the project uses it, with `jsdom` or `happy-dom` for light DOM work;
Vitest browser mode or Playwright for anything that needs layout, focus, custom elements,
storage or workers; Playwright for whole journeys across Chromium, Firefox and WebKit. A
simulated DOM has no layout, so never trust it for sizes, scrolling or visibility. The commands,
the ESLint 10 flat config and what to test first are in
[`references/testing-and-tooling.md`](references/testing-and-tooling.md).

## Reference files

- [`references/versions.md`](references/versions.md) — the ECMAScript edition, the Baseline date of each recent language and Web API feature (MDN and web.dev, with their disagreements), the Node.js lines, tool versions, and how to check again.
- [`references/language-modern-ecmascript.md`](references/language-modern-ecmascript.md) — which features replace which old habits, Temporal, `using`, feature checks, and the rules that have not changed.
- [`references/dom-events-and-forms.md`](references/dom-events-and-forms.md) — building elements safely, layout reads and writes, event delegation and listener options, custom events, enhancing forms, focus.
- [`references/async-fetch-and-streams.md`](references/async-fetch-and-streams.md) — the event loop, promise rules, what `fetch` treats as failure, cancellation and timeouts, streaming a response, retries.
- [`references/web-components.md`](references/web-components.md) — when to write a custom element, its lifecycle, attributes and properties, shadow DOM and styles, ElementInternals, registration.
- [`references/browser-apis-storage-and-workers.md`](references/browser-apis-storage-and-workers.md) — choosing storage, quotas and eviction, IndexedDB, workers, the Navigation API, built-ins that replace a dependency.
- [`references/pwa-and-service-workers.md`](references/pwa-and-service-workers.md) — registration and scope, the lifecycle, versioned caches, a strategy per request, recovering from a bad worker, installability.
- [`references/security-xss-csp.md`](references/security-xss-csp.md) — the injection sinks, sanitising, Trusted Types, a strict CSP, URL checks, `postMessage`, prototype pollution, secrets.
- [`references/testing-and-tooling.md`](references/testing-and-tooling.md) — module setup in Node.js and the browser, `node:test`, Vitest and browser mode, ESLint 10, formatting, verifying a change.

## Scope note

This skill was written from the ECMAScript 2026 standard, TC39's list of finished proposals,
MDN and web.dev's Baseline pages, the Node.js documentation and project files on GitHub, and the
Vitest and ESLint documentation, all read on the check date; several MDN and web.dev pages were
served from copies stored a few days earlier, and `references/versions.md` gives those dates.
Nothing was installed or run: the code follows the shapes those pages show and was not executed
for this skill. Rules that are long-standing and were not re-read are marked in each reference.
Browser extensions get the language, DOM and security rules here; their manifest, permissions
and messaging APIs were not researched. Canvas, WebGL, WebGPU, WebRTC, media capture and
WebAssembly are not covered.
