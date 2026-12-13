---
name: react
description: >-
  Use this when writing, reviewing, refactoring, or debugging React code —
  components, JSX, hooks (`useState`/`useEffect`/`useMemo`/`useReducer`/
  `useContext`/`useRef`/`useTransition`/`useOptimistic`/`useActionState`…),
  state management, props, context, refs, effects, Suspense, error boundaries,
  forms, performance/re-render problems, `react-dom` client/server rendering
  (`createRoot`/`hydrateRoot`, streaming SSR, `prerender`), or React 19 features
  (Actions, `use`, document metadata, `<Activity>`, `<ViewTransition>`). Trigger
  it whenever the user mentions React, a `.jsx`/`.tsx` component, hooks, "why is
  this re-rendering", stale state, an infinite `useEffect` loop, "lift state up",
  Context vs a store, controlled vs uncontrolled inputs, or hydration
  mismatches — even if they don't say "best practices". Prefer this skill over
  improvising from memory, because React's rules (purity, immutable state
  updates, when NOT to use an Effect) are exactly where subtle, hard-to-debug
  bugs come from. For Next.js-specific App Router / Server Components / caching
  questions, use the `nextjs` skill instead (or alongside this one).
---

# React — production mental models & best practices

Use this when writing or fixing React. The library is small; the bugs come from a
handful of mental models that are easy to get subtly wrong. This skill front-loads
those models, because most "why is my component doing that?" questions trace back
to one of them: **purity**, **state as an immutable snapshot**, **immutable
updates**, **list identity (keys)**, and **when you do NOT need an Effect**.

Scope: modern React (React 19), **function components + hooks only**. Class
components and legacy lifecycle methods (`componentDidMount`, etc.) are covered
only as "here's the modern equivalent." For Next.js App Router specifics (Server
Components, `use cache`, routing, metadata), use the **`nextjs`** skill — this
skill is the framework-agnostic React core underneath it.

## The mental models that prevent the expensive bugs

**1. A component is a pure function of its props and state.** Given the same
inputs it must return the same JSX, and it must not mutate anything that existed
before it rendered (props, state, module-level variables, objects from a parent).
Rendering is for *calculating* UI, not for *doing* things. Purity is what lets
React interrupt, restart, and reuse renders (Concurrent rendering) safely — break
it and you get flicker, dropped updates, and StrictMode-only crashes. Side effects
belong in event handlers (in response to a user action) or, as a last resort,
Effects (to sync with an external system).

**2. State is an immutable snapshot, not a live variable.** Calling `setState`
does **not** change the `state` value in the currently running function — it
schedules a *new render* with a new value. Within one event handler, the state
variable is frozen. So `setCount(count + 1)` three times in a row still only adds
1, because all three read the same `count`. When the next value depends on the
previous, pass an **updater function**: `setCount(c => c + 1)`. These queue and
run in order, so three of them add 3. This one insight resolves most "my state is
one update behind" confusion.

**3. Never mutate state — replace it.** React decides whether to re-render by
comparing references with `Object.is`. `arr.push(x)` or `obj.prop = y` keeps the
same reference, so React sees "no change" and skips the render (or renders stale
data unpredictably). Always produce a **new** object/array: spread (`{...obj,
prop: y}`, `[...arr, x]`) or non-mutating methods (`map`/`filter`/`slice`,
`toSorted`). Keep state shallow so these copies stay simple — deep nesting makes
immutable updates painful and is itself a smell (see managing-state).

**4. Keys give list items a stable identity across renders.** When you render a
list, React matches old and new items by `key` to know what was added, removed, or
reordered. Use an ID that belongs to the data (a DB id/UUID). **Never use the
array index** for lists that can reorder/insert/delete (state bleeds to the wrong
row), and **never `Math.random()`** (a new key every render destroys and recreates
the whole subtree, killing state and performance).

**5. You probably don't need that Effect.** Effects are for synchronizing with
systems *outside* React — a WebSocket, a non-React widget, the document title, a
browser API. They are **not** for: transforming data for rendering (do it during
render — derive, don't store), responding to a user event (that's the event
handler's job), or updating state because other state changed (compute it, or use
`key`/updater instead). Effect chains that setState in response to setState cause
cascading re-renders and races. Every Effect that opens a connection/subscription
**must return a cleanup** that closes it — and StrictMode deliberately
mounts→unmounts→remounts in dev to make a missing cleanup obvious.

**6. State is tied to a position in the UI tree.** React preserves a component's
state as long as the same component type stays at the same position. Render a
different type there, or remove it, and its state is destroyed. You can weaponize
this: give a component a different **`key`** to force React to treat it as new and
reset its state (e.g. reset a form when the selected user changes).

## The rules that matter most

1. **Keep render pure; derive instead of storing.** No mutation or side effects
   during render. If a value is computable from props/state, compute it inline —
   don't mirror it into another state variable that can drift out of sync.
2. **Update state immutably, and use updater functions for sequential/derived
   updates.** `setX(prev => …)` whenever the next value depends on the current.
3. **Give list items stable, data-derived keys.** Not index (for dynamic lists),
   never random.
4. **Reach for an Effect only to sync with an external system, and always clean
   up.** For "derived data" compute in render; for "on click" use an event
   handler. When you do use one, scope its dependency array honestly.
5. **Lift state to the lowest common ancestor; use Context to broadcast, reducers
   to consolidate complex transitions.** Don't globalize state you could keep
   local; don't prop-drill through many layers when Context fits.
6. **Reset state deliberately with `key`** rather than syncing it in an Effect.
7. **Optimize re-renders by measurement, not reflex.** `memo`, `useMemo`,
   `useCallback` fix *measured* problems (React DevTools Profiler). Sprinkled
   preemptively they add complexity and can hurt. First fix structure (move state
   down, pass JSX as `children`); memoize what's left.
8. **Choose controlled vs uncontrolled inputs on purpose,** and don't flip between
   them (a value going `undefined`→defined warns and breaks focus).
9. **Isolate failures with error boundaries and loading with `<Suspense>`** so one
   slow/broken subtree doesn't take down the page.

## Workflow: building or fixing a component

1. **Describe the UI first.** Break it into components, keep each one pure, render
   lists with stable keys, and derive everything you can from props/state. See
   [references/describing-ui.md](references/describing-ui.md).
2. **Add interactivity through state + events.** Put state at the right level,
   update it immutably with updater functions, and let re-render flow from state.
   See [references/state-and-interactivity.md](references/state-and-interactivity.md).
3. **Structure state as it grows.** Lift shared state up, normalize/flatten it,
   introduce Context or a reducer when prop-drilling or transition logic gets
   heavy, reset with `key`. See [references/managing-state.md](references/managing-state.md).
4. **Only then consider escape hatches.** Need a DOM node or a mutable value that
   doesn't re-render? `useRef`. Need to sync with an outside system? An Effect with
   cleanup — but first check whether you need one at all. See
   [references/escape-hatches-refs-and-effects.md](references/escape-hatches-refs-and-effects.md).
5. **Pick the right hook/API.** Use the index to choose deliberately and read the
   exact contract. See [references/hooks-and-apis-reference.md](references/hooks-and-apis-reference.md).
6. **Get it onto the page / server.** `createRoot` vs `hydrateRoot`, streaming SSR,
   `prerender`, forms, resource preloading, Suspense, concurrent features. See
   [references/dom-rendering-and-server.md](references/dom-rendering-and-server.md).

## Debugging heuristics (map the symptom to the model)

- **"State is one step behind."** You're reading a snapshot; use an updater
  function, or read the value you just computed rather than the state variable.
- **"UI doesn't update after I change the array/object."** You mutated it; create
  a new reference instead.
- **"Component re-mounts / loses state / inputs lose focus on every keystroke."**
  Unstable `key` (random or index), or you're declaring a component *inside*
  another component's body (define components at module scope).
- **"Infinite `useEffect` loop."** The Effect sets state that's in (or derived
  into) its own dependency array. You probably don't need the Effect — derive
  during render, or move the logic to an event handler.
- **"Runs twice in development."** StrictMode double-invoke exposing a missing
  cleanup or an impure render. Fix the cleanup/purity, don't remove StrictMode.
- **"Hydration mismatch."** Server and client rendered different markup — usually
  `Date.now()`/`Math.random()`/`localStorage`/`window` during render, or invalid
  nested HTML. Gate browser-only values behind an Effect or `useSyncExternalStore`.

## Reference files

Read the one that matches the task; don't load them all up front.

- **[references/describing-ui.md](references/describing-ui.md)** — components & JSX
  rules, component purity, conditional rendering, rendering lists & keys, UI as a
  tree, props.
- **[references/state-and-interactivity.md](references/state-and-interactivity.md)**
  — event handlers, the trigger→render→commit lifecycle, state as a snapshot,
  queueing/updater functions, immutable updates to objects and arrays.
- **[references/managing-state.md](references/managing-state.md)** — structuring
  state, lifting state up, sharing via Context, reducers, reducer + context,
  preserving & resetting state with `key`, controlled/uncontrolled.
- **[references/escape-hatches-refs-and-effects.md](references/escape-hatches-refs-and-effects.md)**
  — `useRef` & DOM refs, `useImperativeHandle`, `useEffect` lifecycle & cleanup,
  "you might not need an Effect", separating events from Effects
  (`useEffectEvent`), removing dependencies, custom hooks, and the performance
  hooks (`memo`/`useMemo`/`useCallback`).
- **[references/hooks-and-apis-reference.md](references/hooks-and-apis-reference.md)**
  — a compact index of every built-in hook and top-level API with when-to-reach-
  for-it and official URLs. Use it as a lookup.
- **[references/dom-rendering-and-server.md](references/dom-rendering-and-server.md)**
  — `react-dom/client` (`createRoot`/`hydrateRoot`), server rendering
  (`renderToPipeableStream`/`renderToReadableStream`, why not `renderToString`),
  `prerender` for SSG, resource preloading, React 19 forms
  (`useActionState`/`useFormStatus`/`useOptimistic`), Suspense, concurrent
  rendering, and `<Activity>`/`<ViewTransition>`.

Each reference ends with the exact official `react.dev` URLs for its topics, so
you can confirm current behavior against the docs rather than guessing.
