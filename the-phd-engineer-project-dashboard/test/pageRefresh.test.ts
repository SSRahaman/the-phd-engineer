import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../src/lib/ui/rules";
import { askForPage, isKept, oweRefresh, pageShown, partLeft, refreshOwed } from "../src/lib/pageRefresh";

/*
  Asking the server for the page on the screen once more (#card1434).

  >>> WHY a rule about one word: `router.refresh()` looks right and works on the address the server drew.
  On a tab, an open card or a page of documentation it leaves an empty page behind in Next's store. Seen in
  a real browser on 27 Dec 2026: after Back no tab opened until a reload, a tab pressed too early loaded the
  whole page again, and the reader was thrown to the top. No unit test can show that, so the word is held.
*/

const ROOT = join(import.meta.dirname, "..");
const CODE = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
const source = (f: string) => stripComments(readFileSync(join(ROOT, "src", f), "utf8"));

const HERE = "http://localhost/projects/P1?tab=sop&page=D1#steps-1";
const page = { waiting: false, querySelector: (sel: string) => (sel === ".page-wait" && page.waiting ? {} : null) };
const heard: string[] = [], named: unknown[][] = [], on: Record<string, (e: { state: unknown }) => void> = {};
const window = {
  dispatchEvent: (e: Event) => heard.push(e.type), addEventListener: (type: string, fn: () => void) => { on[type] = fn; },
  history: { state: null as unknown, replaceState: (...args: unknown[]) => { named.push(args); } },
};
Object.assign(globalThis, { window, document: page, location: new URL(HERE) });
const { onRouterTransitionStart } = await import("../src/instrumentation-client");

test("nobody calls router.refresh(): useRefresh is the one way", () => {
  assert.ok(CODE.length > 200);
  const callers = CODE.filter((f) => /\brouter\s*\.\s*refresh\b|\brefresh\b[^=;]*=\s*useRouter\(\)/.test(source(f)));
  assert.deepEqual(callers, [], "use useRefresh() from src/lib/useRefresh.ts. lib/pageRefresh.ts says why");
});

test("the page is asked for at the address in the window, and the reader's place stays", () => {
  const asked: unknown[] = [];
  askForPage({ replace: (href, options) => { asked.push([href, options]); } });
  assert.deepEqual(asked, [["/projects/P1?tab=sop&page=D1#steps-1", { scroll: false }]]);
});

test("a page that is on its way is not called back", () => {
  const asked: string[] = [];
  page.waiting = true;
  askForPage({ replace: (href) => { asked.push(href); } });
  page.waiting = false;
  assert.deepEqual(asked, [], "the click on the link would be lost");
  assert.equal(refreshOwed(), true);
});

test("a page that asks for itself shows no line, every other start of a page does", () => {
  const starts = (url: string, type: string) => { heard.length = 0; onRouterTransitionStart(url, type); return heard.length === 1; };
  assert.equal(starts("/projects/P1?tab=sop&page=D1#steps-1", "replace"), false);
  assert.equal(starts(HERE, "replace"), false);
  assert.equal(starts("/projects/P1?tab=sop", "replace"), true);
  assert.equal(starts("/projects/P1?tab=sop&page=D1#steps-1", "push"), true, "a link to this very page");
  assert.equal(starts(HERE, "traverse"), true, "Back");
});

test("a link to a heading is followed by the browser alone, and Next is told of the new address", () => {
  on.popstate({ state: null });
  assert.deepEqual(named, [[null, "", HERE]], "or the page is not read again, and Back to it opens no tab");
  on.popstate({ state: { __NA: true } });
  assert.equal(named.length, 1, "Back and Forward are Next's own");
});

test("a heading link while another page is on its way: that page still comes, and Back finds this one", () => {
  const here = window.history.state = { __NA: true, tree: "the project" };
  onRouterTransitionStart("/boards", "push");
  window.history.state = null;
  named.length = 0; page.waiting = true;
  on.popstate({ state: null });
  page.waiting = false;
  assert.deepEqual(named, [[here, "", HERE]], "Next would write down the boards under the address of the project");
});

test("a page the browser had kept is known by what the server gave it", () => {
  const first = ["projects"], second = ["projects"];
  assert.equal(isKept(first), false, "drawn just now");
  partLeft(first);
  assert.equal(isKept(second), false, "a new answer is never a kept page, however equal it is");
  assert.equal(isKept(first), true, "the same answer once more: Back or Forward");
});

test("every page that copies the server's answer into its own state reads again when it was kept", () => {
  for (const f of ["components/BinView.tsx", "components/sessions/SessionView.tsx"]) assert.match(source(f), /usePageShown\(initial\w*, \(kept\) => \{ if \(kept\)/, f);
  assert.match(source("components/ui/PageRefresh.tsx"), /usePageShown\(areas, useCallback\(\(kept\) => \{ pageShown\(kept\);/);
});

test("what was asked for is owed until a new answer is on the screen", () => {
  const NEW = false, KEPT = true;
  pageShown(NEW);
  assert.equal(refreshOwed(), false);
  askForPage({ replace: () => {} });
  assert.equal(refreshOwed(), true, "a press on a tab overtakes the answer, and the next tab has to ask again");
  pageShown(NEW);
  assert.equal(refreshOwed(), false);
  oweRefresh();
  assert.equal(refreshOwed(), true, "held back while somebody may be writing");
  pageShown(NEW);
  pageShown(KEPT);
  assert.equal(refreshOwed(), true, "Back shows the page from before the answer");
});

test("what LiveRefresh owes is made on the next tab or once the window is closed, never over words that are not saved", () => {
  const live = source("components/ui/PageRefresh.tsx");
  assert.match(live, /if \(mayBeWriting\(\)\) \{ oweRefresh\(\); setHeld\(\(n\) => n \+ 1\); \} else ask\(\);/, "after a new release Next loads the whole page instead");
  assert.match(live, /if \(!refreshOwed\(\)\) return;\s+let left = false;\s+const leave = onceFree\(/, "it waits until nobody may be writing");
  assert.match(live, /\}, \[areas, address, held, refresh\]\);/, "the tab and the open card are in the address, a new answer brings new areas");
});
