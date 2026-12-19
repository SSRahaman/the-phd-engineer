# JavaScript — service workers, offline caching and installable web apps

This page covers how a service worker is registered, installed, activated and updated, which caching strategy fits which kind of request, and the mistakes that leave people stuck on an old or broken version of a site.

> Read on 2026-12-19: MDN's "Using Service Workers" (a copy stored on 2026-12-18), the storage
> quotas page, and web.dev's 2026 Baseline list. The update-flow and manifest details marked
> "not re-read" are long-standing and were not checked on that date.

## Decide first whether you need one

A service worker sits between every page in its scope and the network, and it outlives the page.
A bug in it can keep serving a broken site after the server is fixed. Add one when the project
needs offline use, a fast repeat load from the cache, push messages, or installability, and when
someone will own its updates. Do not add one to a project that has not asked for it.

## The rules of the place (MDN)

- **HTTPS only**, except `localhost` during development.
- **Scope is the folder of the script** by default: `/js/sw.js` controls only `/js/...`. Serve
  it from the root (`/sw.js`) to control the whole site. The `Service-Worker-Allowed` response
  header can widen or narrow the scope; the worker must be on the page's own origin.
- **No DOM and no `localStorage`** inside the worker. Use IndexedDB or the Cache API.
- **One worker serves every open page in its scope,** so global variables are shared between
  them. Keep no per-page state in globals.
- Registration also fails in private browsing or when the person blocks site data; the page
  must work without it.

```js
if ("serviceWorker" in navigator) {
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch (err) {
    console.warn("Service worker not registered", err); // the site still works without it
  }
}
```

Modules in service workers (`register(url, { type: "module" })`) are in Baseline's 2026 list,
so where older browsers matter, write the worker as a classic script (web.dev; the MDN article
does not cover module workers).

## The lifecycle

1. **`install`** fires once per new version of the script. Cache the app shell here, inside
   `event.waitUntil(...)`. MDN: if any URL in `cache.addAll()` fails, installation fails and
   the old version stays.
2. **Waiting.** A new version that installs while an old one controls open pages waits. The old
   one keeps answering requests.
3. **`activate`** fires once no page uses the old version. Delete old caches here, inside
   `event.waitUntil(...)`, so the cleanup finishes before the first `fetch` on the new worker.
4. **`self.skipWaiting()`** activates at once, and **`clients.claim()`** takes control of pages
   already open (MDN). Use both only when the new worker can serve pages that loaded the old
   assets; otherwise a page can end up with old HTML and new scripts. A safer default is to tell
   the page an update is waiting and let the person reload.

The browser checks for a new worker script on navigation and when `registration.update()` is
called. Serve `sw.js` so it is not cached for long, or updates stall (not re-read).

## Caching with one version name

```js
const VERSION = "v7";                       // one constant, used everywhere
const SHELL = ["/", "/app.css", "/app.js", "/offline.html"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))),
  );
});
```

MDN's own example writes to `"v2"` at install and `"v1"` in its fetch handler, and its cleanup
keeps only `"v2"`: the fetch handler writes into a cache that is deleted. One constant prevents it.

## A strategy per kind of request

| Request | Strategy | Why |
|---|---|---|
| Fingerprinted assets (`app.3f9c.js`) | Cache first | The name changes when the content does, so a cached copy is never stale |
| HTML pages | Network first, falling back to the cache, then an offline page | People should see the current page when online |
| API data that may be a little old | Stale while revalidate: answer from the cache, refresh it in the background | Fast, and current on the next visit |
| Anything personal, authenticated, or a `POST` | Network only; never cache | A cached private response can be shown to the next person on the device |
| Cross-origin requests | Network only unless you mean it | The `fetch` event fires for them too (MDN) |

Only the first row is MDN's example; the others are long-standing practice, not re-read.

```js
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin) return; // browser handles it
  if (event.request.mode === "navigate") {
    event.respondWith(networkFirst(event));
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(event));
  }
});

async function cacheFirst(event) {
  const cached = await caches.match(event.request);
  if (cached) return cached;
  const response = await fetch(event.request);
  if (response.ok) event.waitUntil(caches.open(VERSION).then((c) => c.put(event.request, response.clone())));
  return response;
}

async function networkFirst(event) {
  try {
    return await fetch(event.request);
  } catch {
    return (await caches.match(event.request)) ?? (await caches.match("/offline.html"))
      ?? new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}
```

What MDN's page insists on, all used above:

- **Clone before caching.** A body can be read once: return the original, cache the clone.
- **Do not make the page wait for the cache write.** Hand it to `event.waitUntil()` so the worker
  stays alive until it finishes.
- **Every path returns a `Response`.** A cache miss with no fallback gives the page nothing.
- **Navigation preload** (`self.registration.navigationPreload.enable()` in `activate`, then
  `event.preloadResponse` in the handler) starts the network request while the worker boots.

Cached data counts against the origin's quota and can be evicted like any other storage
([`browser-apis-storage-and-workers.md`](browser-apis-storage-and-workers.md)).

## Recovering from a bad worker

Keep a way out before you ship the first version (not re-read):

- A worker that throws during `install` never replaces the working one, so test installation.
- To remove a worker from everyone, deploy a new `sw.js` whose `activate` deletes every cache
  and calls `self.registration.unregister()`, and whose `fetch` handler does nothing.
- During development, the browser's application panel can bypass, update and unregister it;
  Firefox's "Forget about this site" clears the worker and its caches (MDN).

## Installable apps

Installability needs a web app manifest linked from the page (`<link rel="manifest">`) with a
name, icons and a start URL, served over HTTPS; browsers differ in what else they require and in
whether a service worker is needed (not re-read; check the browser's own documentation for the
project's targets). Push messages and notifications need the person's permission, asked for only
after an action that makes the request make sense.

## Tools

Workbox generates a service worker and its caching routes; only its version was read for this
skill (`workbox-build` 7.4.1). Use it if the project already does. For a handful of routes, the
hand-written worker above is easier to reason about than a generated one.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers
- https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
- https://web.dev/baseline/2026
