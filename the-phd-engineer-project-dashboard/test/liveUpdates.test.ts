import { test } from "node:test";
import assert from "node:assert/strict";

/*
  Live updates are off unless the server is told otherwise (#card1355).

  >>> WHY this is tested as hard as a feature that is on: an open page that holds one request open
  keeps a Cloud Run instance billed all day, and nothing on the screen shows it. The rules here are
  the ones that keep the bill down: an open page asks for nothing, coming back asks once, and a tab
  from before the change is told to stop.
*/

process.env.PHD_DB_BACKEND = "memory";
delete process.env.PHD_LIVE_UPDATES;
process.env.K_REVISION = "test-00001-abc";

const { liveListenerCount } = await import("../src/lib/live");
const { dashboardRevision, publicRuntime } = await import("../src/lib/runtime");
const route = await import("../src/app/api/live/route");
const ask = (init?: RequestInit) => route.GET(new Request("http://localhost/api/live", init));

test("only PHD_LIVE_UPDATES=1 turns live updates on, and the browser is told", () => {
  for (const [value, on] of [[undefined, false], ["", false], ["0", false], ["false", false], ["1", true], [" 1 ", true]] as const) {
    if (value === undefined) delete process.env.PHD_LIVE_UPDATES; else process.env.PHD_LIVE_UPDATES = value;
    assert.equal(publicRuntime().live, on, `PHD_LIVE_UPDATES=${value}`);
  }
  delete process.env.PHD_LIVE_UPDATES;
});

test("off: the feed names the release, ends at once and subscribes to nothing", async () => {
  const before = liveListenerCount();
  const res = await ask();
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
  // text() only returns because the answer ends. A held stream would hang here.
  assert.equal(await res.text(), `id: off\nevent: release\ndata: ${dashboardRevision()}\n\n`);
  assert.equal(liveListenerCount(), before);
});

test("off: a browser that reconnects by itself is told to stop (204)", async () => {
  const res = await ask({ headers: { "last-event-id": "off" } });
  assert.equal(res.status, 204);
  assert.equal(res.body, null);
  // The id of an ordinary event is a tab from before the change: it still has to learn of the release.
  assert.equal((await ask({ headers: { "last-event-id": "0m1abc-1a2b3c-4d5e6f" } })).status, 200);
});

test("on: the feed stays open until the browser leaves", async () => {
  process.env.PHD_LIVE_UPDATES = "1";
  try {
    const before = liveListenerCount();
    const tab = new AbortController();
    const res = await ask({ signal: tab.signal });
    assert.equal(liveListenerCount(), before + 1);
    tab.abort();
    assert.equal(liveListenerCount(), before);
    assert.match(await res.text(), /event: release/);
  } finally { delete process.env.PHD_LIVE_UPDATES; }
});

// ── the browser's side, with a stand-in for the page ──
class FakeSource {
  static CLOSED = 2;
  static made: FakeSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  handlers = new Map<string, (e: { data: string }) => void>();
  url: string;
  constructor(url: string) { this.url = url; FakeSource.made.push(this); }
  addEventListener(name: string, fn: (e: { data: string }) => void) { this.handlers.set(name, fn); }
  close() { this.readyState = 2; }
}
const page = { hidden: false, on: new Map<string, () => void>(), addEventListener(name: string, fn: () => void) { this.on.set(name, fn); } };
const win = { on: new Map<string, () => void>(), addEventListener(name: string, fn: () => void) { this.on.set(name, fn); } };
Object.assign(globalThis, { document: page, window: win, EventSource: FakeSource });
const focus = () => win.on.get("focus")!();
const show = (hidden: boolean) => { page.hidden = hidden; page.on.get("visibilitychange")!(); };

test("off: an open page asks for nothing, and coming back asks once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { listen, liveRevision, RETURN_GAP_MS } = await import("../src/lib/liveConnection");
  const heard: string[] = [];
  const leave = listen((ev) => heard.push(ev.action), false);
  assert.equal(FakeSource.made.length, 0, "opening a page asked the feed");

  focus();
  assert.equal(FakeSource.made.length, 0, "the page was read a moment ago");
  t.mock.timers.tick(RETURN_GAP_MS);
  assert.equal(FakeSource.made.length, 0, "time alone must never ask");

  show(true);
  assert.equal(FakeSource.made.length, 0, "leaving asks nothing");
  show(false); focus();   // a browser sends both for one return
  assert.equal(FakeSource.made.length, 1);
  assert.equal(FakeSource.made[0].url, "/api/live");

  const es = FakeSource.made[0];
  es.onopen!();
  assert.deepEqual(heard, ["resync"], "the screens are told to read again, once");
  es.handlers.get("release")!({ data: "a".repeat(20) });
  assert.equal(liveRevision(), "a".repeat(20), "a new release is noticed");
  es.onerror!();   // the server hung up
  assert.equal(es.readyState, FakeSource.CLOSED, "the browser must not reconnect by itself");

  t.mock.timers.tick(RETURN_GAP_MS - 1);
  focus();
  assert.equal(FakeSource.made.length, 1);
  t.mock.timers.tick(1);
  focus();
  assert.equal(FakeSource.made.length, 2, "the next return asks again");
  leave();
  assert.equal(FakeSource.made[1].readyState, FakeSource.CLOSED);
});

test("the browser's Back puts an old page on the screen: it asks at once, however short ago the last read was", async () => {
  const { listen, readAgain } = await import("../src/lib/liveConnection");
  for (const live of [false, true]) {
    FakeSource.made.length = 0;
    const heard: string[] = [], leave = listen((ev) => heard.push(ev.action), live);
    if (live) { FakeSource.made[0].onopen!(); assert.deepEqual(heard.splice(0), ["resync"]); }
    readAgain();
    assert.equal(FakeSource.made.length, 1, live ? "the line that stands is used" : "the server is asked first: without it, Next loads the whole page and shows an error");
    if (!live) { assert.deepEqual(heard, []); FakeSource.made[0].onopen!(); FakeSource.made[0].onerror!(); }
    assert.deepEqual(heard, ["resync"], "the page is told to read again, once");
    leave();
  }
});

test("on: the page connects at once, lets go while hidden and reconnects when shown", async () => {
  const { listen } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  const first = listen(() => {}, true), second = listen(() => {}, true);
  assert.equal(FakeSource.made.length, 1, "one connection however many listen");
  FakeSource.made[0].onerror!();
  assert.notEqual(FakeSource.made[0].readyState, FakeSource.CLOSED, "the browser's own retry is left alone");
  show(true);
  assert.equal(FakeSource.made[0].readyState, FakeSource.CLOSED);
  show(false);
  assert.equal(FakeSource.made.length, 2);
  first(); second();
  assert.equal(FakeSource.made[1].readyState, FakeSource.CLOSED);
});
