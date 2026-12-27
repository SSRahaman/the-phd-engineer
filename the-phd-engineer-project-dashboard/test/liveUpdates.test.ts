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

/* When the connection was gone (#card1370). The clock and the timers are the test's own. */
const answers = (es: FakeSource) => { es.onopen!(); es.onerror!(); };   // live updates off: the server says its release and hangs up
const silent = (es: FakeSource) => es.onerror!();
const asked = () => FakeSource.made.length;

test("the network is back: the page asks at once, however short ago it was read, and is told once", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 5_000_000 });
  const { listen } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  const heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), false);
  win.on.get("online")!();
  assert.equal(asked(), 1);
  assert.deepEqual(heard, [], "`online` says only that there is a network, not that the server can be reached");
  answers(FakeSource.made[0]);
  assert.deepEqual(heard, [true], "everything on the screen may be old");
  t.mock.timers.tick(600_000);
  assert.equal(asked(), 1, "and nothing goes on asking");
  focus();
  answers(FakeSource.made[1]);
  assert.deepEqual(heard, [true, false], "an ordinary return says nothing of a lost connection");
  leave();
});

test("the server cannot be reached: a few tries, further and further apart, and then none until the reader comes back", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000_000 });
  const { listen, WAITS_S } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  const heard: string[] = [], leave = listen((ev) => heard.push(ev.action), false);
  win.on.get("online")!();
  silent(FakeSource.made[0]);
  for (const [i, wait] of WAITS_S.entries()) {
    t.mock.timers.tick(wait * 1000 - 1);
    assert.equal(asked(), i + 1);
    t.mock.timers.tick(1);
    assert.equal(asked(), i + 2);
    silent(FakeSource.made[i + 1]);
  }
  t.mock.timers.tick(3_600_000);
  assert.equal(asked(), WAITS_S.length + 1, "never a timer that goes on");
  assert.deepEqual(heard, []);
  focus();
  assert.equal(asked(), WAITS_S.length + 2);
  silent(FakeSource.made.at(-1)!);
  focus();
  assert.equal(asked(), WAITS_S.length + 3, "a return that found nobody does not hold the next one back");
  answers(FakeSource.made.at(-1)!);
  assert.deepEqual(heard, ["resync"]);
  t.mock.timers.tick(3_600_000);
  assert.equal(asked(), WAITS_S.length + 3, "found: the tries end");
  leave();
});

test("a tab nobody looks at does not ask when the network is back. It asks when it is shown", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 20_000_000 });
  const { listen } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  const heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), false);
  show(true);
  win.on.get("online")!();
  t.mock.timers.tick(60_000);
  assert.equal(asked(), 0);
  show(false);
  assert.equal(asked(), 1);
  answers(FakeSource.made[0]);
  assert.deepEqual(heard, [true]);

  // Hidden while the server is looked for: the look ends, and begins again with the next return, however soon.
  const { noAnswer, WAITS_S } = await import("../src/lib/liveConnection");
  noAnswer();
  show(true);
  t.mock.timers.tick(WAITS_S[0] * 1000);
  assert.equal(asked(), 1);
  show(false);
  assert.equal(asked(), 2);
  leave();
});

test("an ask that hangs from the time without a network does not stand in the way", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 25_000_000 });
  const { listen } = await import("../src/lib/liveConnection");
  for (const live of [false, true]) {
    FakeSource.made.length = 0;
    const heard: string[] = [], leave = listen((ev) => heard.push(ev.action), live);
    if (!live) { t.mock.timers.tick(60_000); focus(); }
    assert.equal(asked(), 1);
    win.on.get("online")!();
    assert.equal(asked(), 2);
    assert.equal(FakeSource.made[0].readyState, FakeSource.CLOSED);
    FakeSource.made[1].onopen!();
    assert.deepEqual(heard, ["resync"]);
    win.on.get("online")!();
    assert.equal(asked(), 2, "a line that stands is left alone");
    leave();
  }
});

test("a request of the page that finds nobody has the server looked for, never without end", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 30_000_000 });
  const { listen, noAnswer, WAITS_S } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  // One list that always fails, while the server itself answers: each answer has it read again, and it fails again.
  const heard: (boolean | undefined)[] = [], leave = listen((ev) => { heard.push(ev.lost); setTimeout(noAnswer, 100); }, false);
  noAnswer(); noAnswer();
  t.mock.timers.tick(WAITS_S[0] * 1000);
  assert.equal(asked(), 1, "two lists that fail ask once");
  for (let i = 0; i < 100; i++) { const open = FakeSource.made.filter((es) => es.readyState !== FakeSource.CLOSED); for (const es of open) answers(es); t.mock.timers.tick(1000); }
  assert.equal(asked(), WAITS_S.length);
  assert.ok(heard.length === WAITS_S.length && heard.every(Boolean), "also when the first look finds the server: the list was not read");
  leave();
});

test("the page says that the server is away: not in the first seconds, not for a sign-in that has ended, and not after it is back", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 35_000_000 });
  const { listen, watchLive, serverAway, signInEnded, noAnswer, lookAgain } = await import("../src/lib/liveConnection");
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  let head: () => Promise<Response> = () => Promise.reject(new TypeError("Failed to fetch"));
  t.mock.method(globalThis, "fetch", () => head());
  const fails = async () => { const es = FakeSource.made.at(-1)!; es.readyState = FakeSource.CLOSED; es.onerror?.(); await settle(); };
  let told = 0;
  FakeSource.made.length = 0;
  const leave = listen(() => {}, false), unwatch = watchLive(() => { told += 1; });
  noAnswer();
  t.mock.timers.tick(1000); await fails();
  assert.equal(serverAway(), false, "a laptop that wakes up has no network for a moment");
  t.mock.timers.tick(2000); told = 0; await fails();
  assert.equal(serverAway(), true);
  assert.ok(told > 0, "the line on the screen is told");
  // The person asks. While it is looked for, and after it failed again, the line stays.
  lookAgain(); assert.equal(serverAway(), true); await fails(); assert.equal(serverAway(), true);
  lookAgain(); answers(FakeSource.made.at(-1)!); assert.equal(serverAway(), false, "the server is back");

  // The feed is refused, and the server is there: that is another line.
  head = () => Promise.resolve(new Response(null, { status: 401 }));
  noAnswer();
  t.mock.timers.tick(1000); await fails();
  assert.deepEqual([serverAway(), signInEnded()], [false, true]);

  // The server is gone, and a proxy in front of it answers in its place.
  head = () => Promise.resolve(new Response(null, { status: 502 }));
  lookAgain(); await fails();
  for (const s of [1, 2]) { t.mock.timers.tick(s * 1000); await fails(); }
  assert.deepEqual([serverAway(), signInEnded()], [true, false], "one line at a time, and a server that is not there cannot sign anybody in");
  // It is back, and the sign-in has ended meanwhile.
  head = () => Promise.resolve(new Response(null, { status: 401 }));
  lookAgain(); await fails();
  assert.deepEqual([serverAway(), signInEnded()], [false, true]);
  lookAgain(); answers(FakeSource.made.at(-1)!);
  assert.equal(signInEnded(), false);
  leave(); unwatch();
});

test("coming back after the sign-in has ended: the page says so at once and does not go on asking (#card1582)", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 36_000_000 });
  const { listen, signInEnded, watchLive } = await import("../src/lib/liveConnection");
  t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response(null, { status: 401 })));
  const refuses = async () => { const es = FakeSource.made.at(-1)!; es.readyState = FakeSource.CLOSED; es.onerror?.(); for (let i = 0; i < 10; i++) await Promise.resolve(); };
  for (const live of [false, true]) {
    FakeSource.made.length = 0;
    let told = 0;
    const heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), live), unwatch = watchLive(() => { told += 1; });
    if (live) FakeSource.made[0].onopen!(); else { t.mock.timers.tick(60_000); focus(); }
    heard.length = 0; told = 0;
    await refuses();
    assert.equal(signInEnded(), true, `live ${live}`);
    assert.ok(told > 0);
    t.mock.timers.tick(120_000);
    assert.equal(asked(), 1, "looking for the server again does not sign anybody in");
    // Signed in again in another window: coming back finds it, and everything on the screen is read again.
    focus();
    assert.equal(asked(), 2);
    FakeSource.made[1].onopen!();
    assert.equal(signInEnded(), false);
    assert.deepEqual(heard, [true]);
    leave(); unwatch();
  }
});

test("a request of the page that is refused says that the sign-in has ended", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 37_000_000 });
  const { listen, refused, signInEnded } = await import("../src/lib/liveConnection");
  for (const live of [false, true]) {
    FakeSource.made.length = 0;
    const heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), live);
    if (live) FakeSource.made[0].onopen!();   // opened before the sign-in ended, and the server lets it stand
    const before = asked();
    heard.length = 0;
    refused();
    assert.equal(signInEnded(), true);
    t.mock.timers.tick(60_000);
    assert.equal(asked(), before, "nothing is asked until the person comes back");
    t.mock.timers.tick(1_000); focus();
    assert.equal(asked(), before + 1, `live ${live}: signed in again in another window, and this one was never hidden`);
    answers(FakeSource.made.at(-1)!);
    assert.deepEqual([signInEnded(), heard], [false, [true]]);
    leave();
  }
});

test("a button on a page about access notices that the sign-in has ended, and a wrong password is not that (#card1655)", async (t) => {
  const { listen, lookAgain, signInEnded } = await import("../src/lib/liveConnection");
  const { request } = await import("../src/components/auth/api");
  let code = "";
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "No.", code }, { status: 401 }));
  const leave = listen(() => {}, false), seen: Record<string, boolean> = {};
  for (code of ["wrong_password", "unauthorized"]) { await request("POST", "/api/x"); seen[code] = signInEnded(); }
  assert.deepEqual(seen, { wrong_password: false, unauthorized: true });
  lookAgain();
  answers(FakeSource.made.at(-1)!);
  assert.equal(signInEnded(), false);
  leave();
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

test("a laptop that wakes up comes back and finds a network at once: one read, not two", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 35_000_000 });
  const { listen } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  const heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), false);
  for (const n of [1, 2]) { t.mock.timers.tick(60_000); focus(); answers(FakeSource.made[n - 1]); }
  t.mock.timers.tick(2_000);
  win.on.get("online")!();
  assert.equal(asked(), 2, "the server answered two seconds ago");
  t.mock.timers.tick(20_000);
  win.on.get("online")!();
  answers(FakeSource.made[2]);
  assert.deepEqual(heard.slice(1), [false, true]);
  leave();
});

test("on: the server hangs up now and then, and that is no lost connection. Two errors in a row are one", async () => {
  const { listen } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  const heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), true), [es] = FakeSource.made;
  es.onopen!();
  es.onerror!(); es.onopen!();
  assert.deepEqual(heard, [false, false], "all lists on the screen would be read again every ten minutes");
  es.onerror!(); es.onerror!(); es.onopen!();
  assert.deepEqual(heard, [false, false, true]);
  leave();
});

test("a request that finds nobody while the server is being looked for is read again when it is found", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 50_000_000 });
  const { listen, noAnswer, WAITS_S } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  let heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), false);
  focus(); noAnswer(); answers(FakeSource.made[0]);
  assert.deepEqual(heard, [true], "off");
  leave();

  heard = []; leave = listen((ev) => heard.push(ev.lost), true);
  const [, es] = FakeSource.made;
  es.onopen!();
  es.onerror!(); noAnswer(); es.onopen!();
  assert.deepEqual(heard, [false, true], "on: the browser opened the line again within seconds, and a list had failed in between");
  noAnswer();
  t.mock.timers.tick(WAITS_S[0] * 1000);
  assert.equal(asked(), 3, "on: the line seems to stand, and the request says otherwise");
  assert.equal(es.readyState, FakeSource.CLOSED);
  FakeSource.made[2].onopen!();
  assert.deepEqual(heard, [false, true, true]);
  leave();
});

test("on: the page says that the server is away, and the button looks at once", async (t) => {
  const { listen, lookAgain, serverAway } = await import("../src/lib/liveConnection");
  t.mock.method(globalThis, "fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  const fails = async () => { FakeSource.made.at(-1)!.onerror!(); for (let i = 0; i < 10; i++) await Promise.resolve(); };
  FakeSource.made.length = 0;
  const heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), true);
  FakeSource.made[0].onopen!();
  await fails(); await fails();
  assert.equal(serverAway(), false, "not in the first seconds");
  await fails();
  assert.equal(serverAway(), true);
  lookAgain();
  assert.equal(asked(), 2, "the browser would wait for its next try");
  FakeSource.made[1].onopen!();
  assert.equal(serverAway(), false);
  assert.deepEqual(heard, [false, true]);
  leave();
});

test("on: a line the browser has given up is opened again", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 40_000_000 });
  const { listen, WAITS_S } = await import("../src/lib/liveConnection");
  FakeSource.made.length = 0;
  const heard: (boolean | undefined)[] = [], leave = listen((ev) => heard.push(ev.lost), true);
  FakeSource.made[0].onopen!();
  FakeSource.made[0].readyState = FakeSource.CLOSED;   // a proxy answered 502 while the server started again
  FakeSource.made[0].onerror!();
  t.mock.timers.tick(WAITS_S[0] * 1000);
  assert.equal(asked(), 2);
  FakeSource.made[1].onopen!();
  assert.deepEqual(heard, [false, true]);
  leave();
});
