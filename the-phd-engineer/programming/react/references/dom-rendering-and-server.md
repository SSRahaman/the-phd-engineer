# react-dom: client rendering, server rendering, forms & resources

React splits the core reconciler (`react`) from the web renderer (`react-dom`).
This file covers getting React onto the page — in the browser and on the server —
plus React 19's form and document/resource features. If you're using a framework
(Next.js, Remix/React Router), it wires most of this for you; read the `nextjs`
skill for the App Router. Reach here when you hand-roll rendering or need to
understand what the framework is doing.

## Table of contents

- [Client rendering: createRoot & hydrateRoot](#client)
- [Server rendering: streaming SSR](#ssr)
- [Static prerendering (SSG)](#prerender)
- [Suspense & concurrent rendering](#suspense)
- [React 19 forms & Actions](#forms)
- [Document metadata & resource preloading](#resources)
- [Portals & flushSync](#portals)
- [Official docs](#official-docs)

<a id="client"></a>
## Client rendering: `createRoot` & `hydrateRoot` (`react-dom/client`)

- **`createRoot(domNode).render(<App/>)`** — mount a purely client-rendered app
  into an empty DOM node. React owns and builds all the content. Use for SPAs with
  no server HTML.
- **`hydrateRoot(domNode, <App/>)`** — attach React to **server-rendered HTML that's
  already in the page**, wiring up event listeners and state without rebuilding the
  DOM. Use whenever the initial HTML came from SSR/SSG. Cheaper and flicker-free vs
  throwing the markup away.

**Hydration must match.** The tree you hydrate with has to produce the same markup
the server sent. Mismatches (from `Date.now()`, `Math.random()`, `window`/
`localStorage`, locale/timezone differences, or invalid nested HTML during render)
throw hydration errors and force a client re-render. Gate browser-only values
behind an Effect or `useSyncExternalStore`, or use `suppressHydrationWarning` for
intentionally-different content (like a timestamp).

<a id="ssr"></a>
## Server rendering: streaming SSR (`react-dom/server`)

Server rendering improves Time To First Byte and SEO by sending HTML instead of a
blank shell. **Prefer the streaming APIs; avoid `renderToString`.**

| API | Environment | Notes |
|---|---|---|
| `renderToPipeableStream` | Node.js streams | The standard for Node servers. Streams HTML, supports `<Suspense>` + selective hydration. |
| `renderToReadableStream` | Web Streams (Edge/Workers/Deno) | Same capabilities for Web-Stream runtimes. |
| `renderToString` | any (sync) | **Legacy/limited.** Blocks the event loop, and it **can't wait for Suspense** — suspended boundaries emit their fallback instead of the real content. Use only where streaming is impossible. |
| `renderToStaticMarkup` | any | HTML with no hydration data — for non-interactive output (emails). |

Why streaming wins: React sends the static **shell** immediately, keeps rendering
suspended (data-dependent) parts on the server, and streams each chunk with a tiny
inline script that slots it into place as its data resolves. The user sees content
fast; slow data doesn't block the whole page. It also enables **selective
hydration** — interactive regions hydrate as they arrive, prioritized by user
interaction.

<a id="prerender"></a>
## Static prerendering / SSG (`react-dom/static`)

`prerender` (and `prerenderToNodeStream`) render to a **finalized HTML string
after all data and Suspense boundaries resolve** — no streaming. That's exactly
what you want at build time for content pages: a complete static HTML file, no
request-time server work. Choose `prerender` for SSG (build-time), streaming SSR
for per-request dynamic pages.

<a id="suspense"></a>
## Suspense & concurrent rendering

- **`<Suspense fallback={…}>`** shows the fallback while its children are "not
  ready" — a `lazy()` component's code loading, or data read via `use(promise)` /
  a Suspense-enabled framework/library. On the server it's the streaming boundary;
  on the client it's the loading boundary. Place boundaries around independently-
  loading regions so each reveals when ready.
- **Error boundaries** (still class components, or a library like
  `react-error-boundary`) catch render/commit errors in a subtree and show a
  fallback — pair them with Suspense so a broken region degrades gracefully instead
  of blanking the app.
- **Concurrent features** (`useTransition`, `useDeferredValue`, `startTransition`)
  let React interrupt and prioritize rendering so typing/clicks stay responsive
  during heavy updates — see the hooks reference.

<a id="forms"></a>
## React 19 forms & Actions

React 19 integrates async work with forms via **Actions**:
- Pass an async function to `<form action={fn}>`; React manages the pending state,
  resets the form, and surfaces errors.
- **`useActionState(actionFn, initialState)`** returns `[state, formAction,
  isPending]` — the idiomatic way to run a submit action and render its result/error
  and pending state without hand-managing loading flags.
- **`useFormStatus()`** (from `react-dom`) lets a nested component (a submit button
  in a shared component) read the enclosing form's `pending`/`data` without props.
- **`useOptimistic(state, updateFn)`** shows an optimistic value immediately while
  the Action runs, reverting automatically if it fails.

This removes most of the manual "disable the button, show a spinner, catch the
error, reset the form" boilerplate and works with progressive enhancement.

<a id="resources"></a>
## Document metadata & resource preloading

React 19 lets you render document tags and hints **from anywhere in the tree**:
- **`<title>`, `<meta>`, `<link>`, `<style>`, `<script>`** rendered inside a
  component are automatically **hoisted into `<head>`**, deduplicated, and ordered
  by precedence. No more `react-helmet` for basic metadata — put the `<title>` in
  the component that owns the page.
- **Resource hints** (`react-dom`): `preload`/`preloadModule` (fetch a
  stylesheet/font/script early), `preinit`/`preinitModule` (fetch *and* execute),
  `preconnect` (open a connection to an origin), `prefetchDNS` (resolve DNS ahead
  of time). Call these to shave latency off resources you know you'll need — React
  emits the corresponding `<link rel="preload"/…>` tags.

<a id="portals"></a>
## Portals & flushSync

- **`createPortal(children, domNode)`** renders children into a **different DOM
  node** (e.g. `document.body`) while keeping them in the React tree for
  props/context/events — the standard tool for modals, tooltips, and dropdowns that
  must escape a parent's `overflow`/`z-index`.
- **`flushSync(fn)`** forces React to flush pending updates synchronously so the
  DOM is updated before the next line runs. An escape hatch for the rare case where
  you must read the DOM immediately after a state change (e.g. measure then scroll).
  Overuse hurts performance — reach for it only when necessary.

<a id="official-docs"></a>
## Official docs

react-dom overview: https://react.dev/reference/react-dom
Client APIs: https://react.dev/reference/react-dom/client
createRoot: https://react.dev/reference/react-dom/client/createRoot
hydrateRoot: https://react.dev/reference/react-dom/client/hydrateRoot
Server APIs: https://react.dev/reference/react-dom/server
renderToPipeableStream: https://react.dev/reference/react-dom/server/renderToPipeableStream
renderToReadableStream: https://react.dev/reference/react-dom/server/renderToReadableStream
renderToString: https://react.dev/reference/react-dom/server/renderToString
renderToStaticMarkup: https://react.dev/reference/react-dom/server/renderToStaticMarkup
prerender: https://react.dev/reference/react-dom/static/prerender
Suspense: https://react.dev/reference/react/Suspense
useActionState: https://react.dev/reference/react/useActionState
useFormStatus: https://react.dev/reference/react-dom/hooks/useFormStatus
useOptimistic: https://react.dev/reference/react/useOptimistic
form component: https://react.dev/reference/react-dom/components/form
Common (DOM) components: https://react.dev/reference/react-dom/components/common
title component: https://react.dev/reference/react-dom/components/title
meta component: https://react.dev/reference/react-dom/components/meta
link component: https://react.dev/reference/react-dom/components/link
script component: https://react.dev/reference/react-dom/components/script
style component: https://react.dev/reference/react-dom/components/style
preload: https://react.dev/reference/react-dom/preload
preinit: https://react.dev/reference/react-dom/preinit
preconnect: https://react.dev/reference/react-dom/preconnect
prefetchDNS: https://react.dev/reference/react-dom/prefetchDNS
createPortal: https://react.dev/reference/react-dom/createPortal
flushSync: https://react.dev/reference/react-dom/flushSync
