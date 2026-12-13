# Interactivity: events, the render lifecycle & state

State is how a component remembers things across renders. Getting three mechanics
right — the render lifecycle, state-as-a-snapshot, and immutable updates —
eliminates most interactivity bugs.

## Table of contents

- [Event handlers](#events)
- [Trigger → Render → Commit](#lifecycle)
- [State as a snapshot](#snapshot)
- [Queueing updates with updater functions](#queueing)
- [Updating objects in state](#objects)
- [Updating arrays in state](#arrays)
- [Official docs](#official-docs)

<a id="events"></a>
## Event handlers

Event handlers are where side effects and "things that happen because the user did
something" belong — the opposite of render, which must stay pure.

- Pass the **function**, don't call it: `onClick={handleClick}`, not
  `onClick={handleClick()}` (that calls it during render).
- To pass arguments, wrap in an arrow: `onClick={() => buy(id)}`.
- Handlers can read/update state, make requests, navigate — all fine here.
- **Event propagation:** handlers bubble up the tree. Call `e.stopPropagation()`
  to stop bubbling and `e.preventDefault()` to cancel default browser behavior
  (e.g. a form submit reloading the page). These are two different things.

<a id="lifecycle"></a>
## Trigger → Render → Commit

React updates the screen in three strict phases. Knowing them explains *when* your
code runs:

1. **Trigger** — a render is queued, either on initial mount or because a setter
   was called (from an event handler or another source). Setting state to a value
   equal to the current one may bail out without re-rendering.
2. **Render** — React calls your component function to compute the JSX, then diffs
   it against the previous tree. **This phase must be pure** — no side effects,
   because React may call it multiple times or throw the result away.
3. **Commit** — React applies the minimal set of DOM changes (only nodes that
   actually differ) and *then* runs `useLayoutEffect`, paints, and runs
   `useEffect`. Nodes that didn't change are left untouched, preserving things like
   input focus and scroll.

Takeaway: your render function might run without anything reaching the screen;
never rely on render for side effects.

<a id="snapshot"></a>
## State as a snapshot

`setState` does not mutate the current `state` variable — it **requests a new
render** with a new value. For the duration of the current render/event handler,
the state variable is a **frozen snapshot**:

```jsx
function handleClick() {
  setCount(count + 1) // count is 0 here
  setCount(count + 1) // count is STILL 0 — same snapshot
  setCount(count + 1) // STILL 0
  // Result: count becomes 1, not 3
}
```

All three reads see `count === 0` because the new value only exists in the *next*
render. Even a `setTimeout` inside the handler captures the snapshot value, not
"the latest." This is the root of nearly every "my state is one step behind"
report. The fix is updater functions.

<a id="queueing"></a>
## Queueing updates with updater functions

When the next value **depends on the previous** value, pass a function to the
setter. React queues these and applies them in order during the next render:

```jsx
setCount(c => c + 1) // c is the latest queued value
setCount(c => c + 1)
setCount(c => c + 1) // Result: +3
```

Rules of thumb:
- Use an updater `setX(prev => …)` whenever you compute from the current state
  (increments, toggles, appending to a list).
- Use a direct value `setX(next)` when you're replacing with something that doesn't
  depend on the old value.
- React **batches** all state updates within an event handler into a single
  re-render (including across multiple setters), which is why the snapshot is
  stable through the handler.

<a id="objects"></a>
## Updating objects in state

Treat objects in state as **read-only**. Don't do `obj.field = x` or mutate a
nested object — React compares references with `Object.is`, so mutating in place
keeps the same reference and React skips the render (or renders stale data).
Create a new object with spread:

```jsx
setUser({ ...user, name: 'Ada' })                       // shallow field
setUser({ ...user, address: { ...user.address, city } }) // nested field
```

For deeply nested updates the spread chains get ugly — that's a signal to
**flatten the state** (see managing-state) or use an immutable-update helper like
Immer (`useImmer`), which lets you write mutation-style code that produces a new
immutable object under the hood.

<a id="arrays"></a>
## Updating arrays in state

Same rule: never mutate the array in state. Use the **non-mutating** operations,
not the mutating ones.

| Operation | Avoid (mutates) | Use (returns new array) |
|---|---|---|
| Add | `push`, `unshift` | `[...arr, item]`, `[item, ...arr]` |
| Remove | `pop`, `splice` | `arr.filter(x => x.id !== id)` |
| Replace | `arr[i] = x` | `arr.map((x,i) => i === idx ? next : x)` |
| Insert at i | `splice` | `[...arr.slice(0,i), item, ...arr.slice(i)]` |
| Sort/reverse | `sort`, `reverse` | copy first: `[...arr].sort()` or `arr.toSorted()` |

To update an object *inside* an array, `map` to a new array and spread the one you
change: `arr.map(x => x.id === id ? { ...x, done: true } : x)`. Again, Immer is a
reasonable escape hatch when this gets verbose.

<a id="official-docs"></a>
## Official docs

Adding Interactivity: https://react.dev/learn/adding-interactivity
Responding to Events: https://react.dev/learn/responding-to-events
State: A Component's Memory: https://react.dev/learn/state-a-components-memory
Render and Commit: https://react.dev/learn/render-and-commit
State as a Snapshot: https://react.dev/learn/state-as-a-snapshot
Queueing a Series of State Updates: https://react.dev/learn/queueing-a-series-of-state-updates
Updating Objects in State: https://react.dev/learn/updating-objects-in-state
Updating Arrays in State: https://react.dev/learn/updating-arrays-in-state
useState: https://react.dev/reference/react/useState
