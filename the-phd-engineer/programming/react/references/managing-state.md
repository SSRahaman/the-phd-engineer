# Managing state: structure, lifting, Context, reducers, reset

As an app grows, *where* state lives and *how it's shaped* matter more than any
single hook. Good state architecture is like a normalized database: one source of
truth, no contradictions, no redundancy.

## Table of contents

- [Structuring state well](#structuring)
- [Lifting state up](#lifting)
- [Passing data deeply with Context](#context)
- [Consolidating logic with a reducer](#reducer)
- [Reducer + Context together](#reducer-context)
- [Preserving & resetting state](#preserve-reset)
- [Controlled vs uncontrolled](#controlled)
- [Official docs](#official-docs)

<a id="structuring"></a>
## Structuring state well

Five principles from the docs, each preventing a class of sync bug:

1. **Group related state.** Values that always change together (e.g. `x`/`y`
   coordinates) belong in one object or one piece of state, so they can't fall out
   of sync. If you find yourself always calling two setters together, merge them.
2. **Avoid contradictions.** Independent booleans like `isLoading` + `isError` +
   `isSuccess` allow impossible combinations. Replace with a single **status**
   enum: `'idle' | 'loading' | 'success' | 'error'`. Illegal states become
   unrepresentable.
3. **Avoid redundant state.** If you can compute a value from props or existing
   state during render, **don't store it** — derive it. Storing `fullName`
   alongside `firstName`/`lastName` guarantees they'll drift. This is the single
   most common state mistake.
4. **Avoid duplication.** Don't keep the same object in two places (e.g. a
   `selectedItem` object *and* the same item inside an `items` array). Store an
   `selectedId` and look it up. Duplicated data desynchronizes on edit.
5. **Avoid deep nesting.** Flatten (normalize) hierarchical state — store items by
   id in a lookup map and reference ids — so immutable updates stay simple.

<a id="lifting"></a>
## Lifting state up

When two components need the same state, move it to their **closest common
ancestor** and pass it down as props (value + updater). The ancestor becomes the
single source of truth; the children become controlled by it. This is the default,
boring, correct answer to "how do these two components share data" — reach for it
before Context or any store.

<a id="context"></a>
## Passing data deeply with Context

Prop drilling — threading a prop through many intermediate components that don't
use it — is the pain Context solves. A provider broadcasts a value to everything
beneath it; any descendant reads it with `useContext`, skipping the middle layers.

```jsx
const ThemeContext = createContext('light')
// provide
<ThemeContext value={theme}>{children}</ThemeContext>  // React 19: <Context> is the provider
// consume (anywhere below)
const theme = useContext(ThemeContext)
```

Use Context for genuinely "wide" data: theme, current user, locale, or a
dependency-injected service. Cautions:
- Context is **not a state manager** — it's a transport. Pair it with `useState`/
  `useReducer` in the provider to hold the actual state.
- Every consumer **re-renders when the context value changes**. Don't pass a fresh
  object literal as the value on every render without need; memoize it, or split
  frequently-changing data into its own context, so unrelated consumers don't
  re-render.
- Don't reach for Context to avoid *all* prop passing. Passing JSX as `children`
  often removes the drilling without any context at all.

<a id="reducer"></a>
## Consolidating logic with a reducer

When a component accumulates many `setState` calls with intertwined update logic,
`useReducer` moves all the "how state changes" into one pure `reducer(state,
action)` function outside the component. Benefits: transitions are centralized,
testable in isolation, and described as **actions** ("user did X") rather than
scattered setters.

```jsx
function reducer(state, action) {
  switch (action.type) {
    case 'added': return [...state, action.item]
    case 'deleted': return state.filter(t => t.id !== action.id)
    default: throw Error('unknown action: ' + action.type)
  }
}
const [tasks, dispatch] = useReducer(reducer, initialTasks)
dispatch({ type: 'added', item })
```

The reducer must be **pure** (no side effects; return new state immutably). Prefer
it over many `useState`s when updates are complex or several values change
together; prefer plain `useState` when state is simple.

<a id="reducer-context"></a>
## Reducer + Context together

For app-wide state that many components read and update, combine them: hold the
reducer in a top provider and expose `state` and `dispatch` through Context (often
two contexts — one for state, one for dispatch, so components that only dispatch
don't re-render on state changes). This gives a lightweight "store" using only
built-in React — often enough that you don't need Redux/Zustand. Reach for an
external store when you need cross-tree subscriptions with fine-grained selectors,
middleware, or devtools beyond what this provides.

<a id="preserve-reset"></a>
## Preserving & resetting state

React keeps a component's state as long as **the same component type stays at the
same position** in the tree. Consequences to use deliberately:

- Rendering a *different component type* at a position, or removing it, destroys
  the old state. Conditionally swapping `<Login/>`/`<Signup/>` at the same slot
  resets; rendering both and hiding one preserves.
- **Reset on purpose with `key`.** Give a component a `key` tied to its identity
  (`<Profile key={userId} />`); when the key changes, React unmounts the old
  instance and mounts a fresh one with initial state. This is the idiomatic way to
  "clear the form when the selected item changes" — far better than syncing state
  in an Effect.
- Don't accidentally reset: same-position different-JSX-shape (e.g. a component
  rendered in two branches of a ternary at *different* tree positions) can drop
  state unexpectedly.

<a id="controlled"></a>
## Controlled vs uncontrolled components

- **Controlled**: the value lives in React state (`value={x} onChange={…}`). React
  is the source of truth; needed for validation, formatting, or reacting to input.
- **Uncontrolled**: the DOM holds the value; you read it via a ref or on submit
  (`defaultValue`, `<form>` data). Simpler for plain forms.
- **Don't switch between them at runtime.** A `value` that starts `undefined` and
  becomes a string flips the input from uncontrolled to controlled and React
  warns; it also disrupts the cursor. Initialize controlled values to `''` (or the
  real value), not `undefined`.

<a id="official-docs"></a>
## Official docs

Managing State: https://react.dev/learn/managing-state
Reacting to Input with State: https://react.dev/learn/reacting-to-input-with-state
Choosing the State Structure: https://react.dev/learn/choosing-the-state-structure
Sharing State Between Components: https://react.dev/learn/sharing-state-between-components
Preserving and Resetting State: https://react.dev/learn/preserving-and-resetting-state
Extracting State Logic into a Reducer: https://react.dev/learn/extracting-state-logic-into-a-reducer
Passing Data Deeply with Context: https://react.dev/learn/passing-data-deeply-with-context
Scaling Up with Reducer and Context: https://react.dev/learn/scaling-up-with-reducer-and-context
useReducer: https://react.dev/reference/react/useReducer
useContext: https://react.dev/reference/react/useContext
createContext: https://react.dev/reference/react/createContext
