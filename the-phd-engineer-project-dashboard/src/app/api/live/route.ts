import { subscribe, type LiveEvent } from "@/lib/live";
import { dashboardRevision } from "@/lib/runtime";
import { getDocStore } from "@/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** How long one connection is kept before the server ends it and the browser reconnects. */
const MAX_AGE_MS = 9 * 60_000;
const HEARTBEAT_MS = 25_000;

/**
 * The live feed as Server-Sent Events. `?project=<id>` narrows it to one project's events (plus
 * workspace-wide ones). Each message is `event: change` with a LiveEvent as JSON data.
 *
 * >>> WHY SSE and not WebSockets: the feed is one-way (server → browser) and Cloud Run streams
 * HTTP responses natively. SSE needs no upgrade, passes through every proxy, and the browser
 * reconnects by itself.
 *
 * >>> WHY the server hangs up after nine minutes: Cloud Run ends any request at its timeout
 * anyway (and an abrupt cut looks like an error). Ending it deliberately, a little early, makes the
 * reconnect clean — and re-runs authentication, so a revoked session stops receiving events.
 *
 * >>> An event carries WHAT changed, never the data. The client re-reads through the normal API,
 * so the feed cannot leak anything the reader could not have fetched.
 */
/**
 * A HEAD on the feed answers with the feed's headers and no body, and subscribes to nothing.
 *
 * >>> WHY this is written out: without it Next answers a HEAD by running GET and throwing the
 * body away. This GET's producer never waits for a reader (events and the heartbeat are pushed),
 * so each HEAD kept a stream filling memory until the nine-minute cut, and nobody had to sign in
 * to send one. That is the denial of service patched in Next.js 16.5.2 (GHSA-88fg-wmqf-r2vf); the
 * advisory's own workaround is this handler, so the route is safe on either side of the patch.
 * RULE: a Route Handler that streams from a push source exports its own HEAD
 * (test/streamingHead.test.ts holds every route to it).
 */
export function HEAD() {
  return new Response(null, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" } });
}

export async function GET(req: Request) {
  const project = new URL(req.url).searchParams.get("project");
  await getDocStore().catch(() => null);     // building the doc store is what attaches the cross-instance relay

  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try { controller.enqueue(enc.encode(chunk)); } catch { end(); }
      };
      const onEvent = (ev: LiveEvent) => {
        if (project && ev.projectId && ev.projectId !== project) return;
        send(`id: ${ev.id}\nevent: change\ndata: ${JSON.stringify(ev)}\n\n`);
      };
      const unsubscribe = subscribe(onEvent);
      const beat = setInterval(() => send(`: keep-alive\n\n`), HEARTBEAT_MS);
      const stop = setTimeout(() => end(), MAX_AGE_MS);
      function end() {
        if (closed) return;
        closed = true;
        clearInterval(beat); clearTimeout(stop); unsubscribe();
        try { controller.close(); } catch { /* already closed by the client */ }
      }
      cleanup = end;
      req.signal.addEventListener("abort", end);
      send(`retry: 3000\n: connected\n\n`);
      // >>> Only the serving revision knows which release this tab reached. Never broadcast
      // a staged candidate across instances before production traffic switches.
      const revision = dashboardRevision();
      if (revision) send(`event: release\ndata: ${revision}\n\n`);
    },
    cancel() { cleanup(); },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
