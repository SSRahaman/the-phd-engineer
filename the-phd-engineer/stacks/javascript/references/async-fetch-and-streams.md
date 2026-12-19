# JavaScript — async code, fetch, cancellation and streams

This page covers how asynchronous work runs on one thread, how to make a request that handles every failure, how to cancel work nobody needs any more, and how to read a response as it arrives.

> Read on 2026-12-19: MDN's "Using the Fetch API", `AbortSignal.timeout()`,
> `scheduler.yield()`, `Array.fromAsync()` and `Promise.try()` pages. Event-loop ordering and
> the promise rules marked below are long-standing and were not re-read on that date.

## One thread, and what "async" means on it

All of a page's script runs on one main thread, one task at a time. While a task runs, the page
cannot respond to a click, a key or a scroll. `await` does not make work run in parallel: it
ends the current piece of the function and lets other work run until the awaited promise
settles. Promise callbacks (microtasks) all run before the browser gets to paint or handle the
next input (long-standing, not re-read).

So three kinds of bug come from forgetting there is one thread:

- **A long loop freezes the page.** Split it and yield between pieces (below), or move it to a
  worker ([`browser-apis-storage-and-workers.md`](browser-apis-storage-and-workers.md)).
- **State changes between two awaits.** Anything read before an `await` may be stale after it.
  Re-read, or check that the request is still the current one.
- **Order is not guaranteed across requests.** Two searches sent in order can answer out of
  order. Cancel the older one, or ignore any answer that is not for the latest request.

### Yielding during long work

`scheduler.yield()` returns control to the browser and resumes the task with priority. On the
check date MDN marked it **limited availability**, so feature-check it and fall back to a
zero-delay timeout, which yields but without the priority:

```js
const yieldToMain = () =>
  globalThis.scheduler?.yield
    ? scheduler.yield()
    : new Promise((resolve) => setTimeout(resolve, 0));

for (const [i, item] of items.entries()) {
  process(item);
  if (i % 50 === 0) await yieldToMain();
}
```

## Promises: the rules that prevent lost errors

These are long-standing and were not re-read on the check date, except where a page is named.

1. **Every promise is awaited, returned, or given a `.catch`.** A rejection nobody handles is
   reported as an `unhandledrejection` event in the browser and, by default, ends a Node.js
   process.
2. **`async` functions in `forEach` are not awaited.** Use `for...of` with `await` for one at a
   time, or `Promise.all(items.map(fn))` for all at once.
3. **Pick the combinator for the failure you want.** `Promise.all` rejects on the first failure
   and leaves the others running; `Promise.allSettled` waits for every result; `Promise.any`
   wants one success; `Promise.race` wants the first to settle.
4. **Bound the concurrency.** `Promise.all` over a thousand URLs opens a thousand requests. Run
   them in batches or through a small pool.
5. **`Array.fromAsync()` is sequential.** MDN shows it collecting five 100 ms promises in about
   500 ms where `Promise.all` takes about 100 ms. Use it to drain an async iterable, not to run
   work in parallel.
6. **`Promise.try(fn)`** turns a function that may throw synchronously or return a promise into
   one promise, and calls `fn` at once (MDN).

## fetch: what counts as failure

From MDN's "Using the Fetch API":

- `fetch()` **rejects only on a network error** (and a few others, such as a bad scheme). A 404
  or a 500 **fulfils** with a `Response`. Check `response.ok` (status 200 to 299) every time.
- The promise fulfils when the status and headers arrive, possibly before the body. Reading the
  body is a second step that can fail on its own.
- A body can be read **once**. Call `response.clone()` before the first read if two readers need
  it.
- Credentials (cookies) are sent for **same-origin requests only** by default. `credentials:
  "include"` sends them cross-origin, and the server must then answer with
  `Access-Control-Allow-Credentials` and an explicit origin, never `*`.

A helper that handles each failure once:

```js
export async function getJson(url, { signal, ...init } = {}) {
  const response = await fetch(url, {
    ...init,
    signal: signal ?? AbortSignal.timeout(10_000),
    headers: { Accept: "application/json", ...init.headers },
  });
  if (!response.ok) {
    throw new Error(`GET ${url} failed: ${response.status}`, { cause: response });
  }
  return response.json(); // can still reject on a malformed body
}
```

Sending JSON: `method: "POST"`, `headers: { "Content-Type": "application/json" }` and `body:
JSON.stringify(value)` (MDN). Sending a form: pass a `FormData` as the body and set no
`Content-Type` (see [`dom-events-and-forms.md`](dom-events-and-forms.md)).

Treat a parsed body as untrusted data even from your own API: check its shape before use, and
never write a field into the page as HTML ([`security-xss-csp.md`](security-xss-csp.md)).

## Cancellation: every request has an owner

A promise cannot be cancelled. An `AbortSignal` can be handed to whatever does the work, and
the owner aborts it when the result is no longer wanted: the person typed again, closed the
view, or left the page.

```js
let current;
input.addEventListener("input", async () => {
  current?.abort();
  current = new AbortController();
  try {
    const results = await getJson(`/search?q=${encodeURIComponent(input.value)}`, {
      signal: AbortSignal.any([current.signal, AbortSignal.timeout(8_000)]),
    });
    render(results);
  } catch (err) {
    if (err.name === "AbortError") return;          // replaced by a newer search
    if (err.name === "TimeoutError") return showSlow();
    showError(err);
  }
});
```

What MDN's `AbortSignal.timeout()` page says:

- A timeout aborts with a `TimeoutError`; an abort by the controller or the person gives an
  `AbortError`. Check `err.name` to tell them apart, and do not report an abort as a failure.
- `AbortSignal.any([...])` combines signals: whichever fires first aborts the request.
- The timeout counts active time: it is effectively paused while a worker is suspended or the
  page is in the back-forward cache.
- An abort after the response arrived makes the body read reject with `AbortError`.

Pass the same signal to everything a piece of work starts: `fetch`, event listeners (`{ signal
}`), and your own functions, which check `signal.throwIfAborted()` between steps.

## Streams: reading a response as it arrives

A response body is a `ReadableStream`. MDN's example decodes it to text and reads it with
`for await`:

```js
const response = await fetch(url, { signal });
if (!response.ok) throw new Error(`HTTP ${response.status}`);
const stream = response.body.pipeThrough(new TextDecoderStream());
for await (const chunk of stream) {
  appendText(chunk); // chunks do not align with lines or JSON objects
}
```

- Chunks are cut wherever the network cut them. To read lines, or newline-delimited JSON, keep
  the unfinished end of each chunk and join it to the next (long-standing, not re-read).
- `CompressionStream` and `DecompressionStream` are in Baseline's 2023 list; readable byte
  streams arrived in the 2026 list (web.dev).
- Sending a stream as a request **body** was not covered on the MDN page read for this skill.
  Check support and the `duplex` option before relying on it.

## Retrying

Retry only what is safe to repeat (a `GET`, or a request the server makes idempotent with a
key), only on errors that can pass (a network failure, 408, 429, 502, 503, 504), a few times,
with a growing, randomised delay, and honour a `Retry-After` header. Never retry a 4xx that
means the request itself is wrong (long-standing, not re-read).

## Sources

- https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch
- https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static
- https://developer.mozilla.org/en-US/docs/Web/API/Scheduler/yield
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/fromAsync
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/try
- https://web.dev/baseline/2023
- https://web.dev/baseline/2026
