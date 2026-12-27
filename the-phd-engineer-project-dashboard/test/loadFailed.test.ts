import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  #card1370: "Nothing in memory yet." stood on the screen when the request had only failed, and an open page did
  not read again when the connection was back. Here: what `useFetched` keeps, when it asks again, and what
  `LoadFailed` says. The hook runs in the real React, in a component that draws nothing, so no browser is needed.
  How the server is looked for is in liveUpdates.test.ts.
*/

// ── a stand-in for the page ──
class FakeSource {
  static CLOSED = 2;
  static made: FakeSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeSource.made.push(this); }
  addEventListener() {}
  close() { this.readyState = 2; }
}
// React waits on message ports in a test. Real ones would keep this file running after its last case.
class Ports { port1: { onmessage?: () => void } = {}; port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }; }
const listeners: Record<string, () => void> = {};
const nothing = { addEventListener() {}, removeEventListener() {} };
let writing = false;
// Something on the page came, went or changed: a window that closes says it in no other way.
const watching = new Set<() => void>();
class Watch { fn: () => void; constructor(fn: () => void) { this.fn = fn; } observe() { watching.add(this.fn); } disconnect() { watching.delete(this.fn); } }
const page = { ...nothing, addEventListener: (name: string, fn: () => void) => { listeners[name] = fn; }, nodeType: 9, hidden: false, activeElement: null, defaultView: null, querySelector: () => (writing ? {} : null) };
const box = { ...nothing, nodeType: 1, nodeName: "DIV", tagName: "DIV", textContent: "", ownerDocument: page };
Object.assign(globalThis, { ...nothing, addEventListener: (name: string, fn: () => void) => { listeners[name] = fn; }, document: page, location: new URL("http://localhost/"), window: globalThis, EventSource: FakeSource, MessageChannel: Ports, MutationObserver: Watch, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true });

interface Failed { stale: boolean; status: number; busy: boolean; onRetry(): void }
interface Button { children: string; "aria-disabled"?: boolean; onClick(): void }
interface User { id: string; name: string; email: null; role: "owner" | "member" }
interface Result { data: unknown; failed: Failed | null; reload(): void }
const root = path.resolve(import.meta.dirname, "..");
const ui = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { act, createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { renderToStaticMarkup } from "react-dom/server";
        import { RuntimeProvider, useRuntime } from "@/components/RuntimeProvider";
        import { LoadFailed } from "@/components/ui/LoadFailed";
        import { PageRefresh } from "@/components/ui/PageRefresh";
        import { PartFailed } from "@/components/ui/PartFailed";
        import PageError from "@/app/error";
        import { useFetched } from "@/components/ui/useFetched";
        import { useAccessList } from "@/components/access/useAccessList";
        import { ServerAway } from "@/components/shell/ServerAway";
        import { SignedOut } from "@/components/shell/SignedOut";
        import { send } from "@/components/board/api";
        export { WAITS_S } from "@/lib/liveConnection";
        export const html = (props) => renderToStaticMarkup(createElement(LoadFailed, props));
        export const press = (props) => LoadFailed({ ...props, line: true }).props.children[1].props.onClick?.();
        export { act };
        export function show(box, onResult, read = useFetched, server = { authRequired: true, live: false, user: null }) {
          const root = createRoot(box);
          const Probe = ({ url }) => { onResult(read(url)); return null; };
          return { draw: (url) => act(async () => root.render(createElement(RuntimeProvider, { value: server }, createElement(Probe, { url })))), leave: () => act(async () => root.unmount()) };
        }
        /** One list of the Access page. */
        export const access = (box, onResult) => show(box, onResult, useAccessList);
        /** \`PartFailed\` as it stands on Home: what it gives to \`LoadFailed\`. */
        export const part = (box, onFailed) => show(box, onFailed, () => PartFailed({ what: "The sessions" }).props);
        /** The same for a page that could not be drawn at all. */
        export const whole = (box, onFailed, given) => show(box, onFailed, () => PageError(given).props.children.props);
        /** The button in a line at the top of the page, or null while there is no line. */
        const button = (Line) => (box, onButton) => show(box, onButton, () => Line()?.props.children.props.children[1].props ?? null);
        export const away = button(ServerAway), signIn = button(SignedOut);
        /** The line for a sign-in that has ended, as a person reads it, or "" while there is none. */
        export const signedOut = (box, onText, authRequired) => show(box, onText, () => { const line = SignedOut(); return line ? renderToStaticMarkup(line).replace(/<[^>]+>/g, "|") : ""; }, { authRequired, live: false, user: null });
        export { send };
        /** The frame around every page. It stays, and the pages in it come and go. */
        export function frame(box, value, onUser) {
          const root = createRoot(box);
          const Name = () => { onUser(useRuntime().user); return null; };
          const Page = ({ name, ...answer }) => createElement(PageRefresh, { key: name, ...answer });
          return { shows: (page) => act(async () => root.render(createElement(RuntimeProvider, { value }, createElement(Name), Page(page)))), leave: () => act(async () => root.unmount()) };
        }`,
      resolveDir: root, loader: "tsx", sourcefile: "load-failed.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [{ name: "next", setup(b) {
      b.onResolve({ filter: /^next\/navigation$/ }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const useRouter = () => globalThis.nextRouter; export const useSearchParams = () => '';" }));
    } }],
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-load-failed-"));
  try {
    const file = path.join(dir, "ui.cjs");
    writeFileSync(file, out.outputFiles[0].text);
    return createRequire(import.meta.url)(file) as {
      WAITS_S: number[]; act(fn: () => Promise<void> | void): Promise<void>; html(props: object): string; press(props: object): void;
      show(box: object, onResult: (r: Result) => void): { draw(url: string | null): Promise<void>; leave(): Promise<void> };
      access(box: object, onResult: (r: Result & { loaded: boolean }) => void): { draw(url: string): Promise<void>; leave(): Promise<void> };
      part(box: object, onFailed: (f: Failed) => void): { draw(url: null): Promise<void>; leave(): Promise<void> };
      whole(box: object, onFailed: (f: Failed) => void, given: { error: { digest?: string }; reset(): void }): { draw(url: null): Promise<void>; leave(): Promise<void> };
      away(box: object, onButton: (b: Button | null) => void): { draw(url: null): Promise<void>; leave(): Promise<void> };
      signIn(box: object, onButton: (b: Button | null) => void): { draw(url: null): Promise<void>; leave(): Promise<void> };
      signedOut(box: object, onText: (text: string) => void, authRequired: boolean): { draw(url: null): Promise<void>; leave(): Promise<void> };
      send(method: string, url: string, body?: unknown): Promise<{ status: number }>;
      frame(box: object, value: { user: User; live: boolean }, onUser: (user: User) => void): { shows(page: { name: string; areas: string[]; user: User }): Promise<void>; leave(): Promise<void> };
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

/** One component on the screen, and a server that answers with what `next` holds: a value, a status, or nobody. */
type Answer = { data: unknown } | { status: number } | { slow: Promise<unknown> } | "nobody" | "never";
let next: Answer = { data: [] };
const asked: { url: string; signal?: AbortSignal | null }[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  asked.push({ url, signal: init?.signal });
  if (next === "never") return new Promise(() => {});
  if (next === "nobody") throw new TypeError("Failed to fetch");
  // The answer has begun and its text takes long. Giving up ends it, as in the browser.
  if ("slow" in next) { const text = next.slow; return { ok: true, status: 200, json: () => Promise.race([text, new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new Error("aborted"))))]) }; }
  return "data" in next ? Response.json(next.data) : new Response("", { status: next.status });
}) as typeof fetch;

async function open(url: string | null, first: Answer) {
  next = first; asked.length = 0; FakeSource.made.length = 0; writing = false;
  const now: { r: Result } = { r: null! };
  const part = ui.show(box, (r) => { now.r = r; });
  await part.draw(url);
  return {
    ...part,
    get data() { return now.r.data; },
    get failed() { return now.r.failed && { stale: now.r.failed.stale, status: now.r.failed.status, busy: now.r.failed.busy }; },
    reload: (answer: Answer) => { next = answer; return ui.act(async () => now.r.reload()); },
    retry: (answer: Answer) => { next = answer; return ui.act(async () => now.r.failed!.onRetry()); },
  };
}
/** The server answers the page's question whether it is there. */
const reached = (answer: Answer) => { next = answer; return ui.act(async () => { const es = FakeSource.made.at(-1)!; es.onopen!(); es.onerror!(); }); };
const sinceThen = async (fn: () => unknown) => { const before = asked.length; await fn(); return asked.length - before; };

test("a request that failed is no empty list", async () => {
  const memory = await open("/memory", { status: 500 });
  assert.equal(memory.data, null);
  assert.deepEqual(memory.failed, { stale: false, status: 500, busy: false });
  await memory.retry({ data: [] });
  assert.deepEqual([memory.data, memory.failed], [[], null], "now it is known that there is nothing");
  assert.equal(asked.length, 2);
  assert.ok(asked.every((a) => a.signal), "a line that hangs ends too");
  await memory.leave();
});

test("what is on the screen stays when it cannot be read again", async () => {
  const memory = await open("/memory", { data: ["a fact"] });
  await memory.reload({ status: 500 });
  assert.deepEqual([memory.data, memory.failed], [["a fact"], { stale: true, status: 500, busy: false }]);
  await memory.retry("never");
  assert.deepEqual([memory.data, memory.failed], [["a fact"], { stale: true, status: 500, busy: true }], "the button says that it is being asked");
  await memory.draw("/memory?app=shop");
  assert.deepEqual([memory.data, memory.failed], [undefined, null], "another list begins anew: loading, not failed");
  await memory.leave();
});

test("nobody answered: the server is looked for, and the list is read once it is there", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const memory = await open("/memory", "nobody");
  assert.deepEqual(memory.failed, { stale: false, status: 0, busy: false });
  assert.equal(FakeSource.made.length, 0);
  await ui.act(async () => t.mock.timers.tick(ui.WAITS_S[0] * 1000));
  assert.equal(FakeSource.made.length, 1);
  writing = true;       // Memory always has a text field on it. There is no list yet that an editor could stand in.
  assert.equal(await sinceThen(() => reached({ data: ["a fact"] })), 1);
  assert.deepEqual([memory.data, memory.failed], [["a fact"], null]);
  await memory.leave();
});

test("the connection was gone: a list on the screen is read again once, and never under an open editor", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 86_400_000 });   // long after the page was read
  const notes = await open("/notes", { data: ["one"] });
  const { online, focus } = listeners;
  focus();
  assert.equal(await sinceThen(() => reached({ data: ["one", "two"] })), 0, "an ordinary return reads nothing: reads cost money");
  t.mock.timers.tick(20_000);
  online();
  assert.equal(await sinceThen(() => reached({ data: ["one", "two"] })), 1);
  assert.deepEqual(notes.data, ["one", "two"]);

  t.mock.timers.tick(20_000);
  writing = true;
  online();
  assert.equal(await sinceThen(() => reached({ data: ["three"] })), 0, "it waits");
  assert.equal(await sinceThen(() => notes.draw("/notes")), 0);
  const changes = () => ui.act(async () => { for (const fn of [...watching]) fn(); });
  assert.equal(await sinceThen(changes), 0, "still open");
  writing = false;
  assert.equal(await sinceThen(changes), 1, "the window is closed, in whichever part of the page it stood: what was held back is made");
  assert.deepEqual(notes.data, ["three"]);
  assert.equal(await sinceThen(changes), 0);

  t.mock.timers.tick(20_000);
  writing = true;
  online();
  assert.equal(await sinceThen(() => reached({ data: ["four"] })), 0);
  listeners.focusout();
  assert.equal(await sinceThen(() => ui.act(async () => t.mock.timers.tick(1))), 0, "from one field to the next");
  listeners.focusout(); listeners.focusout();
  writing = false;
  assert.equal(await sinceThen(() => ui.act(async () => t.mock.timers.tick(1))), 1, "the field is left");
  assert.equal(watching.size, 0, "nothing is watched while nothing is owed");
  await notes.leave();
});

test("a long list on a slow line arrives, and a line that says nothing is given up", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 2 * 86_400_000 });
  t.mock.method(AbortSignal, "timeout", (ms: number) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; });
  let arrive: (list: unknown) => void = () => {};
  const notes = await open("/notes", { slow: new Promise((yes) => { arrive = yes; }) });
  await ui.act(async () => t.mock.timers.tick(35_000));
  await ui.act(async () => arrive(["one"]));
  assert.deepEqual([notes.data, notes.failed], [["one"], null], "1.8 MB at 40 KB a second takes 35 seconds");
  await notes.leave();

  const memory = await open("/memory", "never");
  await ui.act(async () => t.mock.timers.tick(30_000));
  assert.equal(asked[0].signal?.aborted, true);
  await memory.leave();
});

test("the button does nothing while the list is being asked for: a second request would throw the first away", () => {
  let asks = 0;
  const failed = { what: "The memory", stale: false, status: 0, onRetry: () => { asks += 1; } };
  ui.press({ ...failed, busy: true });
  assert.equal(asks, 0);
  ui.press({ ...failed, busy: false });
  assert.equal(asks, 1);
});

test("a page of the server does not draw a read that failed as an empty list, and offers to try again", () => {
  const pages = readdirSync(path.join(root, "src/app"), { recursive: true, encoding: "utf8" }).filter((f) => /page\.tsx$/.test(f));
  assert.ok(pages.length > 10);
  const source = (f: string) => readFileSync(path.join(root, "src/app", f), "utf8");
  assert.deepEqual(pages.filter((f) => /\.catch\(\(\) => \[\]\)/.test(source(f))), [], "catch with null, and show PartFailed");
  for (const f of ["page.tsx", "connect/page.tsx"]) assert.match(source(f), /<PartFailed what="The /, f);
});

// Before the next test: that one leaves an ask that never ends, and React holds every later button busy with it.
test("Sign in again keeps the page when nobody answers (#card1582)", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 2.5 * 86_400_000 });
  let loads = 0;
  Object.assign(location, { reload: () => { loads += 1; } });
  const now: { b: Button | null } = { b: null }, line = ui.signIn(box, (b) => { now.b = b; });
  const list = await open("/notes", { status: 401 });
  await line.draw(null);
  const press = (answer: Answer) => { next = answer; return ui.act(async () => now.b!.onClick()); };
  await press({ status: 401 });
  assert.equal(loads, 1, "the server leads from this address to the sign-in and back");
  await press("nobody");
  assert.equal(loads, 1, "the browser would show its error page in place of what is on the screen");
  await ui.act(async () => t.mock.timers.tick(ui.WAITS_S[0] * 1000));
  assert.equal(FakeSource.made.length, 1, "the server is looked for instead");
  await reached({ data: [] });
  assert.equal(now.b, null, "it is back, and the person has signed in in another tab meanwhile");
  await line.leave(); await list.leave();
});

test("Try again on a part of a server page never leaves the page when nobody answers", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 3 * 86_400_000 });
  const pages: string[] = [], now: { f: Failed } = { f: null! };
  Object.assign(globalThis, { nextRouter: { replace: (href: string) => pages.push(href) } });
  const press = (answer: Answer) => { next = answer; return ui.act(async () => now.f.onRetry()); };
  const list = await open("/notes", { data: [] });       // something on the page hears of the server, on Home LiveRefresh does
  const part = ui.part(box, (f) => { now.f = f; });
  await part.draw(null);
  await press("nobody");
  assert.deepEqual(pages, [], "Next would load the whole page, and the browser shows its error page");
  await ui.act(async () => t.mock.timers.tick(ui.WAITS_S[0] * 1000));
  assert.equal(FakeSource.made.length, 1, "the server is looked for, and the page is read when it is there");
  await press({ status: 502 });
  assert.deepEqual(pages, [], "a proxy says that nobody is behind it");
  await press({ data: null });
  assert.deepEqual(pages, ["/"]);
  await press({ status: 401 });
  assert.equal(pages.length, 2, "the sign-in has ended: the page leads to it");
  await press("never");
  assert.equal(now.f.busy, true, "the press shows while the server is asked");
  await part.leave(); await list.leave();
});

test("a page that the server could not draw is asked for again, with its frame around it", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 5 * 86_400_000 });
  const asks: string[] = [], now: { f: Failed & { what: string; reason?: string } } = { f: null! };
  Object.assign(globalThis, { nextRouter: { replace: () => asks.push("page") } });
  const given = { error: { digest: "301" } as { digest?: string }, reset: () => { asks.push("reset"); } };
  FakeSource.made.length = 0;
  const whole = ui.whole(box, (f) => { now.f = f as typeof now.f; }, given);
  await whole.draw(null);
  const { onRetry, ...words } = now.f;
  assert.deepEqual(words, { what: "This page", stale: false, status: 500, reason: undefined, busy: false });
  next = { data: null };
  await ui.act(async () => onRetry());
  assert.deepEqual(asks, ["page", "reset"], "without the reset the old error stays, whatever the server answers");
  next = "nobody";
  await ui.act(async () => now.f.onRetry());
  assert.equal(asks.length, 2);
  await ui.act(async () => t.mock.timers.tick(ui.WAITS_S[0] * 1000));
  await reached({ data: null });
  assert.deepEqual(asks.slice(2), ["page", "reset"], "the server is back: once, by itself");
  t.mock.timers.tick(60_000);
  listeners.focus();
  await reached({ data: null });
  assert.equal(asks.length, 4, "a page that cannot be drawn is not asked for at every connection: with live updates on that would never end");
  given.error = {};
  await whole.draw(null);
  assert.equal(now.f.reason, "Something in it went wrong.", "an error of the page itself is not called one of the server");
  await whole.leave();
});

test("the button at the top of the page says that it is looking", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 4 * 86_400_000 });
  const now: { b: Button | null } = { b: null };
  const list = await open("/notes", "nobody"), line = ui.away(box, (b) => { now.b = b; });
  await line.draw(null);
  const fails = () => ui.act(async () => FakeSource.made.at(-1)!.onerror!());
  for (const s of ui.WAITS_S.slice(0, 2)) { await ui.act(async () => t.mock.timers.tick(s * 1000)); await fails(); }
  assert.equal(now.b?.children, "Try again");
  await ui.act(async () => now.b!.onClick());
  assert.equal(now.b?.children, "Trying again", "a server that hangs gives no answer for a long time, and the press looked lost");
  const made = FakeSource.made.length;
  await ui.act(async () => now.b!.onClick());
  assert.equal(FakeSource.made.length, made + 1, "a line that hangs does not lock the button");
  await fails();
  assert.equal(now.b?.children, "Try again");
  await line.leave(); await list.leave();
});

test("a list or a save that is refused says at the top that the sign-in has ended, with the way to it (#card1582)", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 6 * 86_400_000 });
  let text = "";
  const line = ui.signedOut(box, (now) => { text = now; }, true);
  await line.draw(null);
  assert.equal(text, "");
  const back = async () => { t.mock.timers.tick(60_000); listeners.focus(); await reached({ data: [] }); };
  const refusals: [string, () => Promise<unknown>][] = [["a list", () => open("/notes", { status: 401 })], ["a save", () => { next = { status: 401 }; return ui.send("PATCH", "/api/cards/1", {}); }]];
  const list = await open("/notes", { data: [] });
  for (const [what, ask] of refusals) {
    await ui.act(async () => { await ask(); });
    assert.match(text, /Your sign-in has ended\..*What you see here may be old\..*Sign in again/, what);
    FakeSource.made.length = 0;
    await back();
    assert.equal(text, "", `${what}: signed in again`);
  }
  next = { status: 403 };
  await ui.act(async () => { await ui.send("PATCH", "/api/cards/1", {}); });
  assert.equal(text, "", "this person is signed in and may not do this");
  await list.leave(); await line.leave();

  // Without sign-in, a page opened from another computer over http is refused too: its browser does not say where a request comes from (lib/api.ts).
  const without = ui.signedOut(box, (now) => { text = now; }, false);
  await without.draw(null);
  next = { status: 401 };
  await ui.act(async () => { await ui.send("PATCH", "/api/cards/1", {}); });
  assert.equal(text, "", "there is no sign-in here that could have ended");
  await without.leave();
});

test("abbreviations that could not be read are not kept as an empty list", () => {
  const editor = readFileSync(path.join(root, "src/components/RichEditor.tsx"), "utf8");
  assert.match(editor, /if \(!data\) return \[\];.*\n\s*return \(abbrCache = /, "one request that failed, and none worked in this tab until it was loaded again");
});

test("the sentence says what could not be loaded and why, with the button", () => {
  const failed = { stale: false, status: 0, busy: false, onRetry() {} };
  const all = ui.html({ what: "The memory", ...failed });
  assert.match(all, /class="panel".*The memory could not be loaded\..*The server could not be reached\. Check the connection\..*<button[^>]*>Try again<\/button>/);
  assert.match(ui.html({ what: "The memory", ...failed, status: 500 }), /The server answered with an error\./);
  assert.match(ui.html({ what: "The memory", ...failed, status: 403 }), />You do not have permission for this\.</);
  assert.match(ui.html({ what: "The memory", ...failed, status: 401 }), />Your sign-in has ended\. Sign in again\.</);
  assert.match(ui.html({ what: "This page", ...failed, reason: "Something in it went wrong." }), /This page could not be loaded\..*Something in it went wrong\..*<button/);

  const part = ui.html({ what: "The connected projects", line: true, ...failed });
  assert.match(part, /^<div class="notice notice-action" role="status"><p>The connected projects could not be loaded\. The server could not be reached\./);
  assert.doesNotMatch(part, /panel|empty/, "in a panel: one line, no panel in a panel");

  const old = ui.html({ what: "The memory", ...failed, stale: true });
  assert.match(old, /class="notice notice-action" role="status"><p>The memory could not be read again\. You see what was loaded before\.<\/p><button/);
  assert.match(ui.html({ what: "The memory", ...failed, stale: true, status: 401 }), /could not be read again\. Your sign-in has ended\. Sign in again\.</, "trying again does not help here");
  assert.match(ui.html({ what: "The memory", ...failed, busy: true }), /<button[^>]* aria-disabled="true"[^>]*>Trying again<\/button>/);
});

test("reading a page again also renews who is signed in, which stands in the frame around it", async () => {
  const ada: User = { id: "u1", name: "Ada", email: null, role: "member" }, lin: User = { id: "u2", name: "Lin", email: null, role: "owner" };
  const seen: User[] = [];
  const frame = ui.frame(box, { user: ada, live: false }, (user) => { seen.push(user); });
  await frame.shows({ name: "home", areas: ["projects"], user: ada });
  const renamed = { name: "home", areas: ["projects"], user: { ...ada, name: "Ada L." } };
  await frame.shows(renamed);
  assert.equal(seen.at(-1)?.name, "Ada L.", "Next reads the page again, and not the frame");
  await frame.shows({ name: "boards", areas: ["boards"], user: lin });
  assert.equal(seen.at(-1)?.name, "Lin", "somebody else signed in, in another tab");
  await frame.shows(renamed);
  assert.equal(seen.at(-1)?.name, "Lin", "Back shows the page as it was kept: it is older than what is known");
  await frame.leave();
});

test("a list of the Access page says why it could not be read, and that it is being asked again", async () => {
  next = { status: 500 }; asked.length = 0;
  let now: Result & { loaded: boolean } = null!;
  const people = ui.access(box, (r) => { now = r; });
  await people.draw("/api/access/users");
  assert.deepEqual([now.loaded, now.data, now.failed?.status, now.failed?.stale], [true, null, 500, false]);
  let answer!: (r: { users: unknown[] }) => void;
  next = { slow: new Promise((yes) => { answer = yes; }) };
  await ui.act(async () => now.failed!.onRetry());
  assert.equal(now.failed?.busy, true, "a button that says nothing is pressed again and again");
  await ui.act(async () => answer({ users: [] }));
  assert.deepEqual([now.data, now.failed], [{ users: [] }, null]);
  next = { status: 401 };
  await ui.act(async () => now.reload());
  assert.deepEqual([now.data, now.failed?.stale, now.failed?.status], [{ users: [] }, true, 401], "what was read stays, and the message says that the sign-in has ended");
  await people.leave();
});
