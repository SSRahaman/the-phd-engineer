# Escape hatches: refs, Effects & performance

Most logic fits React's declarative model. When you must step outside it — touch a
DOM node, hold a value that shouldn't trigger renders, or sync with a non-React
system — use these escape hatches **sparingly and last**. Overusing Effects in
particular is the #1 source of over-complex, buggy React.

## Table of contents

- [Refs: values that don't re-render](#refs)
- [DOM refs & useImperativeHandle](#dom-refs)
- [Effects: syncing with external systems](#effects)
- [You might not need an Effect](#no-effect)
- [Separating events from Effects](#events-from-effects)
- [Removing Effect dependencies](#deps)
- [Custom hooks](#custom-hooks)
- [Performance: memo, useMemo, useCallback](#performance)
- [Official docs](#official-docs)

<a id="refs"></a>
## Refs: values that don't re-render

`useRef` holds a mutable value in `.current` that **persists across renders but
does not trigger a re-render when changed**. It's for data the UI doesn't need to
react to visually:

- timeout/interval IDs, subscription handles, the "previous value", a flag like
  `hasScrolled`.
- **You may read/write `ref.current` freely — but not during render.** Reading or
  mutating a ref while rendering breaks purity; do it in event handlers or Effects.

Contrast with state: change state → re-render with a snapshot; change a ref → no
re-render, always the latest value. If the UI must update, use state; if it's
bookkeeping, use a ref.

<a id="dom-refs"></a>
## DOM refs & useImperativeHandle

Attach a ref to a JSX element to get the underlying DOM node: `<input
ref={inputRef} />`, then `inputRef.current.focus()`. Use for imperative browser
APIs React doesn't wrap declaratively — focus, scroll (`scrollIntoView`), media
`play()`/`pause()`, measuring (`getBoundingClientRect`).

- Only reach into the DOM for things React doesn't manage. Don't manually add/remove
  nodes React owns — you'll fight the reconciler.
- In React 19, **`ref` is a regular prop** — function components can accept `ref`
  directly; `forwardRef` is no longer required (it still works, and remains in
  older codebases).
- `useImperativeHandle` lets a component expose a *custom* imperative API on its
  ref (e.g. `{ focus, scrollToTop }`) instead of the raw node — mainly for
  reusable component/library authors who want to hide internals.

<a id="effects"></a>
## Effects: syncing with external systems

`useEffect` runs code **after render is committed to the screen**, to synchronize
your component with something outside React: a server/WebSocket connection, a
non-React widget (a map, a chart lib), a browser event listener, an analytics
subscription.

Anatomy — **setup** and **cleanup**:

```jsx
useEffect(() => {
  const conn = createConnection(roomId)
  conn.connect()
  return () => conn.disconnect() // cleanup
}, [roomId]) // re-runs when roomId changes; cleanup runs before each re-run + on unmount
```

- **Always return a cleanup** for anything that connects, subscribes, or schedules.
  React runs cleanup before re-running the Effect (deps changed) and on unmount —
  this is what prevents duplicate connections, leaked listeners, and stale timers.
- The **dependency array** lists every reactive value (props, state, or values
  derived from them) the Effect reads. React re-runs the Effect when any change.
  Don't lie to satisfy the linter by omitting deps — fix the underlying design
  instead (see below).
- **StrictMode double-invokes** Effects in development (setup→cleanup→setup) to
  surface a missing/incorrect cleanup. If your Effect breaks under StrictMode, the
  cleanup is wrong — that's the point, not a nuisance. Don't disable StrictMode to
  hide it.

<a id="no-effect"></a>
## You might not need an Effect

This is the highest-leverage section. Two rules cover most misuse:

1. **You don't need an Effect to transform data for rendering.** Compute it during
   render from existing props/state. Filtering a list, computing a total, deriving
   a full name — do it inline. If it's expensive, wrap in `useMemo`. Storing
   derived data in state + syncing it with an Effect creates an extra render and a
   sync bug waiting to happen.
2. **You don't need an Effect to handle user events.** Logic that should run
   *because the user clicked/submitted* belongs in the event handler, where you
   know the exact interaction. Effects run because something *rendered*, which is
   the wrong trigger for "user did X."

Common "remove the Effect" fixes:
- **Resetting state when a prop changes** → give the component a `key` so React
  resets it, or compute the value during render.
- **Adjusting some state when a prop changes** → derive it during render, or (rare)
  set it during render guarded by a condition.
- **Chained Effects** that each setState to trigger the next → collapse into one
  event handler that does the whole sequence.
- **Fetching on interaction** → do it in the handler. (Fetching for the *page* is
  better handled by a framework/router loader or a data library like React Query,
  which handle races, caching, and cleanup for you — a raw `useEffect` fetch needs
  an ignore-flag to avoid race conditions and is easy to get wrong.)

Legitimate Effects remain: subscribing to an external store (or better,
`useSyncExternalStore`), connecting to a server, syncing a non-React widget,
setting the document title against a browser API.

<a id="events-from-effects"></a>
## Separating events from Effects

Sometimes an Effect reads a value it shouldn't *react* to. Example: a chat Effect
should reconnect when `roomId` changes but not when `theme` changes, even though it
reads `theme` to show a toast. `useEffectEvent` extracts that "non-reactive" logic:
the Effect Event always sees the latest props/state but doesn't count as a
dependency, so it doesn't re-trigger the Effect. Keep truly reactive values
(`roomId`) in the dep array; move "read latest, don't react" logic
(`theme`, callbacks) into an Effect Event.

<a id="deps"></a>
## Removing Effect dependencies

When the linter demands a dependency you don't want to react to, **don't suppress
it** — change the code so the dependency isn't needed:

- Move a function or object *used only by the Effect* **inside** the Effect (so it's
  not a dependency), or out of the component if it's constant.
- Use the **updater form** `setX(prev => …)` to avoid depending on the current
  state value.
- Extract non-reactive logic into a `useEffectEvent`.
- Reconsider whether you need the Effect at all.

An honest dependency array that re-runs too often is a design smell to fix, not a
lint rule to silence.

<a id="custom-hooks"></a>
## Custom hooks

A custom hook is a function named `useSomething` that calls other hooks, letting
you extract and reuse **stateful logic** (not state itself — each call gets its own
independent state). Extract one when the same hook choreography (a subscription, a
form field, a debounced value, an online/offline status) repeats across components.
Rules of Hooks still apply: call hooks only at the top level of components or other
hooks, never in conditions/loops. Good custom hooks are named for their purpose
(`useOnlineStatus`, `useFormField`) and hide the Effect/subscription plumbing
behind a clean return value.

<a id="performance"></a>
## Performance: memo, useMemo, useCallback

Optimize by **measurement** (React DevTools Profiler), not reflex. First fix
structure — move state down to the component that uses it, and pass expensive
subtrees as `children` so they don't re-render when a parent's state changes. Then,
for what remains:

- **`memo(Component)`** — skips re-rendering a child when its props are unchanged
  (shallow-compared). Only helps if the child is pure and its props are stable.
- **`useMemo(() => compute(a,b), [a,b])`** — caches an expensive *calculation*
  between renders; recomputes only when deps change.
- **`useCallback(fn, [deps])`** — caches a *function identity* so a memoized child
  doesn't re-render just because the parent recreated the callback. `useCallback`
  is `useMemo` for functions.

These have a real cost (memory, complexity, dependency arrays) and do nothing if
the props/deps change every render anyway — so don't wrap everything. Note: the
**React Compiler** (React 19+) can auto-memoize for you; when it's enabled, manual
`useMemo`/`useCallback` become largely unnecessary — prefer letting the compiler
handle it over hand-memoizing.

<a id="official-docs"></a>
## Official docs

Escape Hatches: https://react.dev/learn/escape-hatches
Referencing Values with Refs: https://react.dev/learn/referencing-values-with-refs
Manipulating the DOM with Refs: https://react.dev/learn/manipulating-the-dom-with-refs
Synchronizing with Effects: https://react.dev/learn/synchronizing-with-effects
You Might Not Need an Effect: https://react.dev/learn/you-might-not-need-an-effect
Lifecycle of Reactive Effects: https://react.dev/learn/lifecycle-of-reactive-effects
Separating Events from Effects: https://react.dev/learn/separating-events-from-effects
Removing Effect Dependencies: https://react.dev/learn/removing-effect-dependencies
Reusing Logic with Custom Hooks: https://react.dev/learn/reusing-logic-with-custom-hooks
useRef: https://react.dev/reference/react/useRef
useEffect: https://react.dev/reference/react/useEffect
useLayoutEffect: https://react.dev/reference/react/useLayoutEffect
useImperativeHandle: https://react.dev/reference/react/useImperativeHandle
useEffectEvent: https://react.dev/reference/react/useEffectEvent
memo: https://react.dev/reference/react/memo
useMemo: https://react.dev/reference/react/useMemo
useCallback: https://react.dev/reference/react/useCallback
