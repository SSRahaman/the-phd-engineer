# Describing the UI: components, JSX, purity, lists & keys

React UIs are built from **components** — reusable functions that return JSX
(markup). The whole app is a tree of components rendering other components. Modern
React uses **function components exclusively**; the class `Component`/`PureComponent`
API with `componentDidMount`/`componentWillUnmount` lifecycles is legacy — reach
for hooks instead.

## Table of contents

- [Components & where to define them](#components)
- [JSX rules](#jsx)
- [Component purity](#purity)
- [Props](#props)
- [Conditional rendering](#conditional)
- [Rendering lists & keys](#lists)
- [UI as a tree](#tree)
- [Official docs](#official-docs)

<a id="components"></a>
## Components & where to define them

- A component is a JavaScript function whose name is **Capitalized** (React uses
  the capital letter to tell components from HTML tags) and which returns JSX.
- **Define components at the top level of a module, never nested inside another
  component's body.** A component defined inside another is a *new function on
  every render*, so React sees a different component type each time and remounts
  it — destroying its DOM and state on every keystroke. This is one of the most
  common causes of "my input keeps losing focus."
- Export one component per file as the default for page-level components; colocate
  small helpers in the same file.

<a id="jsx"></a>
## JSX rules

JSX is syntax sugar that transpiles to `React.createElement` calls, which is why
its rules are stricter than HTML:

- **Return a single root element.** Wrap siblings in a `<Fragment>` / `<>…</>` (a
  fragment adds no DOM node). Multiple top-level elements won't transpile.
- **camelCase most attributes**, because they map to DOM properties: `className`
  (not `class` — reserved word), `htmlFor` (not `for`), `tabIndex`, `onClick`,
  `strokeWidth`. `aria-*` and `data-*` stay hyphenated.
- **Close every tag**, including void elements: `<img />`, `<br />`.
- **Embed JavaScript with curly braces**: `{expression}` for text/attributes,
  `style={{color:'red'}}` (an object, hence double braces). Braces take any JS
  expression — but keep logic out of the markup where you can.

<a id="purity"></a>
## Component purity

A component must behave like a pure mathematical function: **same props + state →
same JSX, with no side effects during render.** Concretely, while rendering:

- Don't mutate variables/objects that existed before the render (props, state,
  anything from a parent or module scope). Create new values instead.
- Don't do anything observable: no network requests, no subscriptions, no writing
  to the DOM, no `Math.random()`/`Date.now()` woven into the output you commit.
  (Local mutation of a variable you created *during* this render is fine.)

Why it matters: React relies on purity to skip, restart, and reorder renders
(Concurrent rendering, `<Suspense>`, Offscreen/`<Activity>`). Impurity surfaces as
flicker, double-applied changes, or crashes that only appear under
`<StrictMode>` (which intentionally double-invokes render in dev to smoke out
impurity). Side effects go in **event handlers** (caused by an interaction) or, as
a last resort, **Effects** (to sync with an external system).

<a id="props"></a>
## Props

Props are the inputs a parent passes to a child — read-only from the child's
perspective. Patterns worth knowing:

- **Destructure with defaults**: `function Card({ title, size = 'md' })`.
- **`children`** is the JSX nested inside a component. Accepting `children` is the
  key to composition — a generic `<Panel>{content}</Panel>` shell that doesn't
  care what's inside. It's also a re-render optimization: content passed as
  `children` doesn't re-render when the shell's own state changes.
- **Don't mutate props.** If a child needs to change something, the parent owns
  that state and passes down a setter/callback (data flows down, events flow up).

<a id="conditional"></a>
## Conditional rendering

- `if`/early-`return` for whole-branch differences.
- Ternary `{cond ? <A/> : <B/>}` inline.
- `{cond && <A/>}` to render-or-nothing — but **guard against numeric `0`**:
  `{count && <Badge/>}` renders a literal `0` when `count` is 0. Use
  `{count > 0 && …}` or a ternary.
- Returning `null` renders nothing.

<a id="lists"></a>
## Rendering lists & keys

Transform data arrays into element arrays with `map()` (and `filter()` to drop
items):

```jsx
{products.map(p => <li key={p.id}>{p.name}</li>)}
```

**Keys are the critical part.** React uses `key` to match items between renders so
it knows what was inserted, removed, or reordered — and thus which DOM nodes and
component state to keep, move, or discard.

- Use a **stable id from the data** (database id, UUID). The key must be unique
  among siblings and survive re-sorting.
- **Do not use the array index as key** for any list that can reorder, insert, or
  delete. When the order changes, indices stay `0,1,2…` while the data moves, so
  React keeps the wrong state on the wrong row — the classic "I deleted row 2 but
  row 3's checkbox state stuck around" bug. (Index is acceptable only for a
  static, append-only list that never reorders.)
- **Never generate keys during render** (`key={Math.random()}`): a fresh key each
  render forces React to destroy and recreate every item, wiping state and
  tanking performance.
- Keys are a message to React, not passed to your component. If the child needs
  the id too, pass it as a separate prop.

<a id="tree"></a>
## UI as a tree

React models your app as a **render tree** (component parent/child relationships)
and depends on a component's **position** in that tree to identify it across
renders. This is why state is preserved when a component stays put and reset when
its type/position changes — and why a changed `key` forces a reset. There's also a
**module dependency tree** (imports) that bundlers use to split code. Thinking in
trees clarifies both state preservation (render tree) and bundle size (dependency
tree).

<a id="official-docs"></a>
## Official docs

Describing the UI: https://react.dev/learn/describing-the-ui
Your First Component: https://react.dev/learn/your-first-component
Importing and Exporting Components: https://react.dev/learn/importing-and-exporting-components
Writing Markup with JSX: https://react.dev/learn/writing-markup-with-jsx
JavaScript in JSX with Curly Braces: https://react.dev/learn/javascript-in-jsx-with-curly-braces
Passing Props to a Component: https://react.dev/learn/passing-props-to-a-component
Conditional Rendering: https://react.dev/learn/conditional-rendering
Rendering Lists: https://react.dev/learn/rendering-lists
Keeping Components Pure: https://react.dev/learn/keeping-components-pure
Understanding Your UI as a Tree: https://react.dev/learn/understanding-your-ui-as-a-tree
Fragment (<>…</>): https://react.dev/reference/react/Fragment
