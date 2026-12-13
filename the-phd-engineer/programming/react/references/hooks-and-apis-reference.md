# Hooks & top-level API reference (index)

A compact lookup for **which** built-in hook or API to reach for, and the official
page for the exact contract. Group first by what you're trying to do; read the
linked doc before using an unfamiliar one — signatures and caveats matter.

## Table of contents

- [State & reducers](#state)
- [Context](#context)
- [Refs](#refs)
- [Effects](#effects)
- [Performance & concurrency](#perf)
- [React 19 Actions & forms](#actions)
- [Other hooks](#other)
- [Top-level APIs](#apis)
- [Components](#components)
- [Legacy (avoid in new code)](#legacy)
- [Rules of Hooks](#rules)
- [Official docs](#official-docs)

<a id="state"></a>
## State & reducers

| Hook | Reach for it when |
|---|---|
| `useState` | Local component memory — the default. |
| `useReducer` | State with complex/interrelated transitions; you want update logic as one testable pure function described by actions. |

<a id="context"></a>
## Context

| Hook / API | Reach for it when |
|---|---|
| `useContext` | Read a value broadcast by a provider without prop drilling. Re-renders the consumer when the value changes. |
| `createContext` | Create the context object; render `<Context value={…}>` (React 19) to provide. |

<a id="refs"></a>
## Refs

| Hook | Reach for it when |
|---|---|
| `useRef` | Hold a mutable value that persists but doesn't trigger re-render (DOM node, timer id, previous value). |
| `useImperativeHandle` | Expose a custom imperative API on a component's `ref` (library authors). |

<a id="effects"></a>
## Effects

| Hook | Reach for it when |
|---|---|
| `useEffect` | Synchronize with an external system after paint (connections, subscriptions, non-React widgets). Always with cleanup. First ask if you need it at all. |
| `useLayoutEffect` | Read layout/measure the DOM **before the browser paints** to avoid a visible flicker (e.g. position a tooltip). Runs synchronously — use sparingly; it can hurt performance. |
| `useInsertionEffect` | Inject styles before layout effects read them — for CSS-in-JS library authors only. |
| `useEffectEvent` | Extract non-reactive logic an Effect reads-but-shouldn't-react-to, keeping it out of the dependency array. |

<a id="perf"></a>
## Performance & concurrency

| Hook | Reach for it when |
|---|---|
| `useMemo` | Cache an expensive calculation between renders. |
| `useCallback` | Cache a function's identity so a `memo`'d child doesn't re-render. |
| `useTransition` | Mark a state update as non-urgent so React can keep the UI responsive (and interrupt it) during a heavy re-render; gives you `isPending`. |
| `useDeferredValue` | Show a stale value while a new one renders in the background — smooths typing over expensive lists/search. |
| `useSyncExternalStore` | Subscribe to an external store (non-React state) safely with concurrent rendering; the correct primitive for store libraries. |

`useTransition` vs `useDeferredValue`: use a **transition** when you control the
state update (wrap the `setState`); use a **deferred value** when you only have the
value (e.g. a prop you can't change how it's set).

<a id="actions"></a>
## React 19 Actions & forms

| Hook | Reach for it when |
|---|---|
| `useActionState` | Manage a form/Action's pending state, result, and errors from a single async action function. Replaces manual loading/error state around submissions. |
| `useFormStatus` | Read the parent `<form>`'s submission status (`pending`, `data`, `method`) from a nested component (e.g. a submit button) without prop drilling. From `react-dom`. |
| `useOptimistic` | Show an optimistic UI state immediately while an async Action is in flight, auto-reverting on completion/failure. |

These build on **Actions** — async functions passed to `<form action={…}>` or
called in a transition — which React 19 integrates with pending/error/optimistic
state. See the forms section in
[dom-rendering-and-server.md](dom-rendering-and-server.md).

<a id="other"></a>
## Other hooks

| Hook | Reach for it when |
|---|---|
| `useId` | Generate a unique, SSR-stable id for accessibility attributes (`htmlFor`/`aria-*`). Don't use it for list keys. |
| `useDebugValue` | Label a custom hook's value in React DevTools (library ergonomics). |

<a id="apis"></a>
## Top-level APIs (`react`)

| API | Use |
|---|---|
| `use(promise \| context)` | Read a promise (suspends until it resolves) or context — and unlike hooks, it **can be called conditionally / in loops**. The modern way to consume async data in a component with Suspense. |
| `lazy(load)` | Code-split a component; render it inside `<Suspense>` for its loading fallback. |
| `startTransition` | Mark updates as non-urgent outside a component (the imperative sibling of `useTransition`). |
| `createContext` | Create a context (see above). |
| `memo` | Skip re-rendering a component when props are unchanged. |
| `forwardRef` | Forward a ref to a child (legacy in React 19 — `ref` is now a normal prop; still valid). |

<a id="components"></a>
## Built-in components

| Component | Use |
|---|---|
| `<Fragment>` / `<>…</>` | Group siblings without adding a DOM node. |
| `<Suspense>` | Show a `fallback` while children (lazy components, `use(promise)`, data) load. |
| `<StrictMode>` | Dev-only extra checks: double-invokes render/Effects to surface impurity and missing cleanup. Keep it on. |
| `<Profiler>` | Measure render performance programmatically. |
| `<Activity>` | Keep a subtree mounted but hidden (`mode="hidden"`), preserving its state and DOM instead of unmounting — for tabs, off-canvas panels, background views. (Newer API; verify availability for your version.) |
| `<ViewTransition>` | Coordinate animated transitions via the browser View Transitions API (shared-element/route animations) without a third-party lib. (Newer API; verify availability.) |

<a id="legacy"></a>
## Legacy (avoid in new code)

`Component` / `PureComponent` (class components), `createElement` (JSX compiles to
this — rarely hand-written), `cloneElement`, `createRef`, `isValidElement`,
`Children`, `forwardRef` (superseded by ref-as-prop). Recognize these in old
codebases; don't reach for them when writing new components.

<a id="rules"></a>
## Rules of Hooks (non-negotiable)

- **Call hooks only at the top level** of a component or another hook — never
  inside conditions, loops, or nested functions. React identifies hooks by call
  order; conditional calls corrupt that mapping.
- **Call hooks only from React functions** (components or custom hooks), not plain
  functions.
- `use()` is the exception to the first rule — it may be called conditionally.

<a id="official-docs"></a>
## Official docs

Reference overview: https://react.dev/reference/react
Built-in Hooks: https://react.dev/reference/react/hooks
useState: https://react.dev/reference/react/useState
useReducer: https://react.dev/reference/react/useReducer
useContext: https://react.dev/reference/react/useContext
useRef: https://react.dev/reference/react/useRef
useImperativeHandle: https://react.dev/reference/react/useImperativeHandle
useEffect: https://react.dev/reference/react/useEffect
useLayoutEffect: https://react.dev/reference/react/useLayoutEffect
useInsertionEffect: https://react.dev/reference/react/useInsertionEffect
useMemo: https://react.dev/reference/react/useMemo
useCallback: https://react.dev/reference/react/useCallback
useTransition: https://react.dev/reference/react/useTransition
useDeferredValue: https://react.dev/reference/react/useDeferredValue
useSyncExternalStore: https://react.dev/reference/react/useSyncExternalStore
useActionState: https://react.dev/reference/react/useActionState
useOptimistic: https://react.dev/reference/react/useOptimistic
useFormStatus: https://react.dev/reference/react-dom/hooks/useFormStatus
useId: https://react.dev/reference/react/useId
useDebugValue: https://react.dev/reference/react/useDebugValue
use: https://react.dev/reference/react/use
lazy: https://react.dev/reference/react/lazy
startTransition: https://react.dev/reference/react/startTransition
memo: https://react.dev/reference/react/memo
forwardRef: https://react.dev/reference/react/forwardRef
createContext: https://react.dev/reference/react/createContext
Components: https://react.dev/reference/react/components
Fragment: https://react.dev/reference/react/Fragment
Suspense: https://react.dev/reference/react/Suspense
StrictMode: https://react.dev/reference/react/StrictMode
Profiler: https://react.dev/reference/react/Profiler
Activity: https://react.dev/reference/react/Activity
ViewTransition: https://react.dev/reference/react/ViewTransition
APIs: https://react.dev/reference/react/apis
Legacy APIs: https://react.dev/reference/react/legacy
