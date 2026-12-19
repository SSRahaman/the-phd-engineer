# JavaScript — the modern language, and which parts of it you may use today

This page says which recent language features replace older habits, which of them every major browser runs on the check date, and how to use the newest ones without breaking older browsers.

> Read on 2026-12-19: the ECMAScript 2026 standard's introduction, TC39's list of finished
> proposals, and the MDN pages for each feature named below. Support dates are in
> [`versions.md`](versions.md). Long-standing language rules that were not re-read are marked.

## Choose by Baseline, not by edition

Before you use anything from the 2024 edition on, find it in the Baseline table of
[`versions.md`](versions.md) and compare it with what the project supports:

- **The project states a browser target** (a `browserslist` entry in `package.json`, a support
  page, a Baseline year): use what that target allows.
- **It states nothing:** use what is "widely available", and treat "newly available" features as
  needing a fallback or a feature check. Say in the log which you assumed.
- **Node.js only:** the line the project runs on decides. The `engines` field in `package.json`
  is the floor.

A feature check is cheap and keeps the code honest:

```js
const sum = typeof Math.sumPrecise === "function"
  ? Math.sumPrecise(values)
  : values.reduce((a, b) => a + b, 0);
```

Adding a polyfill library is a new dependency, and so the owner's decision.

## What replaces what

Each row is a habit an older example teaches and what to write instead. Every replacement in this
table was Baseline on the check date unless the status column says otherwise.

| Old habit | Write instead | Status |
|---|---|---|
| `JSON.parse(JSON.stringify(x))` to copy | `structuredClone(x)`. It keeps `Date`, `Map`, `Set`, typed arrays and cycles. It throws on functions and DOM nodes, and drops getters, setters, the prototype and private fields (MDN). | Widely available |
| `arr.slice().sort()` | `arr.toSorted()`, also `toReversed()`, `toSpliced()`, `with(i, v)`: copies, not mutations | 2023 list |
| A `reduce` that builds groups | `Object.groupBy(items, fn)` or `Map.groupBy(items, fn)` | 2024 list (`Map.groupBy`) |
| `new Promise((res, rej) => { outerRes = res })` | `const { promise, resolve, reject } = Promise.withResolvers()` | 2024 list |
| Hand-written union and intersection of sets | `a.union(b)`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf` | Baseline 2024 |
| `Promise.resolve().then(fn)` to make a sync throw a rejection | `Promise.try(fn)`. MDN: it calls `fn` at once, where `.then` always defers it. | Baseline 2025 |
| `[...iterator].map(f).filter(g)` | `iterator.map(f).filter(g).toArray()`. Helpers are lazy, so they work on endless sequences and stop early with `take`. | Baseline 2025 |
| A hand-rolled escape before `new RegExp(userText)` | `new RegExp(RegExp.escape(userText))`. MDN advises against rolling your own. | Baseline 2025 |
| `atob` and a loop to get bytes | `Uint8Array.fromBase64(text)`, `bytes.toBase64()`, `fromHex`, `toHex`. `atob` returns a string, not bytes. | Baseline 2025 |
| `fetch("./data.json").then(r => r.json())` for static data | `import data from "./data.json" with { type: "json" }` | Baseline 2025 |
| `if (!map.has(k)) map.set(k, []); map.get(k).push(v)` | `map.getOrInsert(k, []).push(v)`, or `getOrInsertComputed(k, () => [])` when the default is costly | Baseline 2026 |
| A loop that adds floats | `Math.sumPrecise(values)`. MDN: it avoids losing precision in the middle of the sum, and still cannot make `0.1 + 0.2` exact. | Baseline 2026 |
| `function* () { yield* a; yield* b; }` | `Iterator.concat(a, b)` | Baseline 2026 |
| `x instanceof Error` on a value from an iframe or a `catch` | `Error.isError(x)` works across realms | **Limited**: feature-check it |
| Zipping arrays by index | `Iterator.zip([a, b])` | **Limited**: feature-check it |

## Dates and times: Temporal

`Date` is one type doing two jobs (a timestamp and a set of calendar fields), knows only UTC and
the device's own zone, mutates in place, and parses strings inconsistently (MDN). `Temporal`
separates the jobs into immutable types:

| You have | Use |
|---|---|
| An exact moment (a log line, a deadline across zones) | `Temporal.Instant` |
| A moment that belongs to a place (a meeting in New York, across a daylight-saving change) | `Temporal.ZonedDateTime` |
| A date with no time or zone (a birthday, an all-day event) | `Temporal.PlainDate` (and `PlainMonthDay` for a yearly date) |
| A wall-clock time (an alarm at 08:00 every day) | `Temporal.PlainTime` |
| A length of time | `Temporal.Duration` |
| Now | `Temporal.Now` |

On the check date MDN marked Temporal "newly available" since December 2026, and web.dev's 2026
list did not include it; TC39 expects it in the 2027 edition. So in browser code that must work
on anything but the newest browsers, check `typeof Temporal !== "undefined"` and keep the old
path, or use the polyfill the project already has. Do not add one without asking. In Node.js,
check that the project's line has it before relying on it (not read for this skill).

Whatever the type, store and send instants as ISO 8601 strings with an offset or a `Z`, and keep
time zones as IANA names (`Europe/Paris`), never as fixed offsets (long-standing, not re-read).

## Cleanup that cannot be forgotten: `using`

```js
{
  using lock = acquireLock();   // lock[Symbol.dispose]() runs when the block ends
  await work();
} // disposed here, even if work() threw
```

What MDN's page says it guarantees:

- The value must be `null`, `undefined`, or an object with a `[Symbol.dispose]()` method;
  `await using` waits for `[Symbol.asyncDispose]()`.
- Disposers run in reverse order of declaration, all of them, like `finally`. Several errors
  are wrapped in a `SuppressedError`.
- Allowed in blocks, function bodies, module top level and `for`/`for...of` heads. Not at the
  top level of a classic script, not directly in a `switch`, and not in `for...in`.
- A value captured by a closure or exported can outlive its block and be used after disposal.
- `DisposableStack` collects several disposals by hand with the same guarantees.

The same support caution as Temporal applies: MDN says December 2026, web.dev's list did not
show it on the check date. Use it in Node.js or bundled code where the target supports it; in
browser code with a wide target, a `try`/`finally` is the portable form.

## The rules that have not changed

These are long-standing and were not re-read on the check date.

- **`const` by default, `let` when the binding changes, never `var`.** `var` is scoped to the
  function and hoisted, which is how loop closures capture the wrong value.
- **`===` and `!==` only.** `==` converts types by rules few people remember.
- **`??` for defaults, not `||`.** `count || 10` replaces a real `0`; `count ?? 10` does not.
- **`?.` reads a chain that may stop.** It is not a reason to stop validating data at the edge.
- **Modules are strict mode.** In a module, `this` at the top level is `undefined`, and
  assigning to an undeclared name throws.
- **Numbers are 64-bit floats.** Integers are exact only up to `Number.MAX_SAFE_INTEGER`. Use
  `BigInt` for larger ids, and keep money in integer minor units or a decimal library.
- **`Object.hasOwn(obj, key)`**, not `obj.hasOwnProperty(key)`, which an object can override or
  lack.
- **Private fields (`#x`) are real privacy;** an underscore is a convention.
- **Throw `Error` objects, and keep the cause:** `throw new Error("Could not save", { cause: err })`.

## Sources

- https://262.ecma-international.org/17.0/index.html
- https://github.com/tc39/proposals/blob/main/finished-proposals.md
- https://developer.mozilla.org/en-US/docs/Web/API/Window/structuredClone
- https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/try
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Iterator/map
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Iterator/concat
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Iterator/zip
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RegExp/escape
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array/fromBase64
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/import/with
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map/getOrInsert
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Math/sumPrecise
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/union
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error/isError
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Temporal
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/using
- https://web.dev/baseline/2024
- https://web.dev/baseline/2026
