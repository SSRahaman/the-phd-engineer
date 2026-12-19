# JavaScript — browser storage, workers, navigation and the everyday platform APIs

This page says where a page should keep data and how much it can count on keeping, how to move heavy work off the main thread, how to route a single-page app with the Navigation API, and which built-in APIs replace a library.

> Read on 2026-12-19: MDN's "Storage quotas and eviction criteria", "Using IndexedDB",
> `structuredClone()` and the structured clone algorithm, the Navigation API and `NavigateEvent`,
> and web.dev's Baseline lists for 2023 to 2026. Items marked "not re-read" are long-standing
> and were not checked on that date.

## Where to keep data

| Need | Use | Why not the others |
|---|---|---|
| A few small preferences (theme, a dismissed banner) | `localStorage` | Strings only, synchronous, and limited: MDN says 5 MiB of local and 5 MiB of session storage per origin, 10 MiB at most in all |
| State for one tab's session | `sessionStorage` | Same limits; gone when the tab closes |
| Structured data, many records, queries | IndexedDB | The only store with indexes and transactions |
| Responses for offline use | The Cache API, usually from a service worker | Stores request and response pairs, not records |
| Files the page reads and writes | The origin private file system | In Baseline's 2023 list |
| Anything the server must see | A cookie set by the server | MDN advises against cookies for client-side storage: they travel with every request |

**Never keep a session token or an API secret in `localStorage` or `sessionStorage`.** Any script
that runs in the page, including one injected through a single XSS bug, can read them. A session
belongs in a cookie the server sets with `HttpOnly`, `Secure` and `SameSite` (not re-read; the
server side is the `node-backend` skill's).

### How much survives

From MDN's quotas page:

- Storage is **best-effort** by default: the browser may delete it under storage pressure,
  least-recently-used origin first, and it deletes **all** of an origin's data at once.
- `await navigator.storage.persist()` asks for **persistent** storage, which only the person
  can clear. Firefox asks the person; Chromium and Safari decide from how the person uses the
  site, with no prompt. `await navigator.storage.estimate()` gives an estimate of usage and quota.
- **Safari, with tracking prevention on, deletes script-written storage** of an origin the
  person has not interacted with in the last seven days of browser use. Server-set cookies are
  exempt. So local data is a cache of the server's, never the only copy, unless the app is
  built to be offline-first and says so.
- A write past the quota fails with `QuotaExceededError`. Catch it, free space, and tell the
  person.
- Private browsing may use other quotas and usually deletes everything when the session ends.

`localStorage` calls also throw where storage is blocked (some privacy settings, some embedded
frames). Wrap them in `try`, and let the page work without them (not re-read).

## IndexedDB without surprises

The raw API is event-based and verbose; a small promise wrapper (such as `idb-keyval`, whose
version only was read: 6.3.0) is reasonable if the project already has one. The rules hold either
way. From MDN's "Using IndexedDB":

- **Schema changes happen only in `onupgradeneeded`,** which fires when `open(name, version)`
  asks for a higher integer version. Changing a store's `keyPath` means deleting and recreating
  it, which **deletes its data**: migrate the records in the same upgrade.
- **An upgrade is blocked by other open tabs.** Handle `onblocked` (tell the person to close
  other tabs) and, in every tab, `db.onversionchange = () => db.close()`, or the upgrade waits
  until those tabs close.
- **A transaction ends when control returns to the event loop with no request pending.** Do not
  `await` a `fetch` or a timer inside one: the transaction goes inactive and the next request
  fails with `TRANSACTION_INACTIVE_ERR`. Fetch first, then open the transaction and make only
  IndexedDB requests in it.
- **An error rolls back the whole transaction** unless you call `stopPropagation()` on it.
- **A transaction may never complete** if the browser shuts down. Keep each transaction
  self-consistent, and never tie one to an unload event.
- Use `readonly` unless you write, and name only the stores you need.

## Workers: heavy work off the main thread

A dedicated worker runs a script on its own thread. It has no DOM. Start it as a module, which
Baseline's 2023 list covers:

```js
const worker = new Worker(new URL("./resize.worker.js", import.meta.url), { type: "module" });
worker.postMessage({ bitmap }, [bitmap]);            // transfer, not copy
worker.addEventListener("message", (e) => show(e.data));
```

- Messages are copied with the structured clone algorithm. From MDN: functions and DOM nodes
  throw `DataCloneError`; getters, setters, property descriptors, the prototype chain and private
  fields are not copied. Send plain data and rebuild class instances on the other side.
- Large buffers can be **transferred** (the second argument, or `structuredClone`'s `transfer`
  option): MDN notes that transferring makes the original unusable, so it costs no copy.
- Shared workers, and modules in shared workers and service workers, are in Baseline's 2026
  list. Service workers have their own page: [`pwa-and-service-workers.md`](pwa-and-service-workers.md).
- Terminate a worker the page no longer needs: `worker.terminate()`.

What belongs in a worker: parsing or transforming large data, image and audio processing,
search indexes, compression. What does not: anything that needs the DOM, or work so short that
the message costs more than it saves.

## Routing a single-page app: the Navigation API

On the check date MDN marked the Navigation API Baseline 2026, newly available since January
2026, and web.dev's 2026 list includes it. It replaces the click-intercepting `history.pushState`
pattern, which misses many kinds of navigation (MDN):

```js
navigation.addEventListener("navigate", (event) => {
  if (!event.canIntercept || event.hashChange || event.downloadRequest !== null) return;
  const url = new URL(event.destination.url);
  if (!isAppRoute(url)) return;
  event.intercept({
    async handler() {
      showPlaceholder();
      render(await loadView(url.pathname, { signal: event.signal }));
    },
  });
});
```

- Check `canIntercept` first; cross-origin navigations cannot be intercepted (MDN).
- `navigation.navigate(url)` returns `{ committed, finished }` promises; `back()`, `forward()`
  and `entries()` cover the rest (MDN).
- MDN notes it does not fire `navigate` for the first page load: render the initial view
  yourself.
- From MDN's `NavigateEvent` page: `hashChange` is true for a jump within the same document,
  `downloadRequest` is the file name of a download (else `null`), `signal` aborts if the
  navigation is cancelled (pass it on to your fetches), `formData` holds a POST form's data, and
  `navigationType` is `push`, `reload`, `replace` or `traverse`.
- Where the project supports browsers older than January 2026, keep a History API fallback.
- After the new view renders, move focus to its heading and set `document.title`
  ([`dom-events-and-forms.md`](dom-events-and-forms.md)).

## Built-ins that replace a dependency

| Need | Use | Status |
|---|---|---|
| Parse and build URLs, query strings | `new URL(path, base)`, `url.searchParams`, `URL.canParse()` | `canParse` in the 2023 list |
| Match URL patterns | `URLPattern` | 2025 list |
| Deep copy | `structuredClone()` | Widely available since March 2022 |
| Format numbers, dates, lists, plurals | `Intl.NumberFormat`, `DateTimeFormat`, `ListFormat`, `PluralRules` (not re-read) | Long-standing |
| Split text into graphemes or words | `Intl.Segmenter` | 2024 list |
| Format durations | `Intl.DurationFormat` | 2025 list |
| Copy and paste | `navigator.clipboard` | 2024 list |
| Unique ids | `crypto.randomUUID()` (not re-read) | Long-standing |
| Random values for anything secret | `crypto.getRandomValues()`, never `Math.random()` (not re-read) | Long-standing |
| Compress and decompress | `CompressionStream`, `DecompressionStream` | 2023 list |

Always pass the person's locale (or none, to use theirs) to `Intl`, never a hard-coded one, and
never build a date string by joining fields (not re-read).

## Sources

- https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
- https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB
- https://developer.mozilla.org/en-US/docs/Web/API/Window/structuredClone
- https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm
- https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API
- https://developer.mozilla.org/en-US/docs/Web/API/NavigateEvent
- https://web.dev/baseline/2023
- https://web.dev/baseline/2024
- https://web.dev/baseline/2025
- https://web.dev/baseline/2026
