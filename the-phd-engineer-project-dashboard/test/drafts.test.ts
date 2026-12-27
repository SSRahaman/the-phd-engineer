import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/*
  Words a person typed that the server does not have yet (#card1372, lib/drafts.ts).

  Each tab of a browser is a copy of the module here. They share one stand-in for the browser's
  storage, and a write in one tab is told to the others, as a browser does it.
*/

type Module = typeof import("../src/lib/drafts");
type Listener = (e: { key?: string | null; preventDefault?: () => void }) => void;

class Tab {
  listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener) { this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(fn)); }
  removeEventListener(type: string, fn: Listener) { this.listeners.get(type)?.delete(fn); }
  fire(type: string, e: Parameters<Listener>[0]) { for (const fn of this.listeners.get(type) ?? []) fn(e); }
  /** Would the browser ask before this page goes? */
  asks() { let asked = false; this.fire("beforeunload", { preventDefault: () => { asked = true; } }); return asked; }
}

const disk = new Map<string, string>();
let room = Infinity, forbidden = false, tabs: { page: Tab; drafts: Module }[] = [], current: Tab, copies = 0;
const storage = {
  get length() { return disk.size; },
  key: (i: number) => [...disk.keys()][i] ?? null,
  getItem: (k: string) => disk.get(k) ?? null,
  setItem(k: string, v: string) {
    if (v.length > room) throw new DOMException("full", "QuotaExceededError");
    disk.set(k, v);
    for (const t of tabs) if (t.page !== current) t.page.fire("storage", { key: k });
  },
  removeItem(k: string) { if (disk.delete(k)) for (const t of tabs) if (t.page !== current) t.page.fire("storage", { key: k }); },
};
Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { if (forbidden) throw new DOMException("denied", "SecurityError"); return storage; } });

/** A tab of this browser. `as` runs what a person does in it. */
async function openTab() {
  const page = new Tab();
  const load = `../src/lib/drafts.ts?tab=${++copies}`;
  const drafts = (await import(load)) as Module;
  tabs.push({ page, drafts });
  const as = <R>(f: (d: Module) => R): R => { current = page; Object.assign(globalThis, { window: page }); return f(drafts); };
  return { page, as };
}
const DAY = 86_400_000;
/** Everything the browser holds for one thing, whoever it belongs to. */
const stored = (thing: string) => [...disk.keys()].filter((k) => k.includes(thing));
const age = (thing: string, days: number) => { for (const k of stored(thing)) disk.set(k, disk.get(k)!.replace(/"at":\d+/, `"at":${Date.now() - days * DAY}`)); };

beforeEach(() => { disk.clear(); room = Infinity; forbidden = false; tabs = []; });
afterEach(() => { tabs = []; });

test("what was typed is there after a reload, until the server has it or the person throws it away", async () => {
  const before = await openTab();
  before.as((d) => d.keepDraft("ada", "card/1/text", { value: "half a sentence", was: "old" }));
  const after = await openTab();
  assert.deepEqual(after.as((d) => d.draftOf("ada", "card/1/text")?.value), { value: "half a sentence", was: "old" });
  after.as((d) => d.keepDraft("ada", "card/1/text", null));
  assert.equal(after.as((d) => d.draftOf("ada", "card/1/text")), null);
  assert.equal((await openTab()).as((d) => d.draftOf("ada", "card/1/text")), null);
  assert.equal(disk.size, 0);
});

test("a draft belongs to one person and one thing", async () => {
  const t = await openTab();
  t.as((d) => d.keepDraft("ada", "card/1/text", "for Ada"));
  t.as((d) => {
    assert.equal(d.draftOf("ben", "card/1/text"), null, "somebody else who signs in here is not shown it");
    assert.equal(d.draftOf("ada", "card/2/text"), null);
    assert.equal(d.draftOf("", "card/1/text"), null, "nobody is signed in");
    assert.equal(d.draftOf("local", "card/1/text"), null);
  });
  assert.equal((await openTab()).as((d) => d.draftOf("ada", "card/1/text")?.value), "for Ada", "Ada finds it when she signs in again");
});

test("with nobody signed in the words stay on the page and are not stored", async () => {
  const t = await openTab();
  t.as((d) => {
    assert.equal(d.keepDraft("", "card/1/text", "words"), false);
    assert.equal(d.draftOf("", "card/1/text")?.value, "words");
  });
  assert.equal(disk.size, 0);
});

test("words typed after Save stay when the save is answered (#card1372, 2)", async () => {
  const t = await openTab();
  t.as((d) => {
    const sent = { value: "first", was: "old" };
    d.keepDraft("ada", "card/1/text", sent);
    assert.equal(d.settleDraft("ada", "card/1/text", sent, (now) => ({ ...now, was: "first" })), true, "nothing was typed since");
    assert.equal(d.draftOf("ada", "card/1/text"), null);

    d.keepDraft("ada", "card/1/text", sent);
    d.keepDraft("ada", "card/1/text", { value: "first second", was: "old" });
    assert.equal(d.settleDraft("ada", "card/1/text", sent, (now) => ({ ...now, was: "first" })), false);
    assert.deepEqual(d.draftOf("ada", "card/1/text")?.value, { value: "first second", was: "first" }, "and they go on from what the server has now");
  });
});

test("words thrown away while a save is under way do not come back with its answer", async () => {
  const t = await openTab();
  t.as((d) => {
    d.keepDraft("ada", "card/1/text", "sent");
    d.keepDraft("ada", "card/1/text", null);
    assert.equal(d.settleDraft("ada", "card/1/text", "sent", (now) => now), true);
    assert.equal(d.draftOf("ada", "card/1/text"), null);
  });
});

test("the words of a new note go on under the note's own name once it exists", async () => {
  const t = await openTab();
  t.as((d) => {
    d.keepDraft("ada", "project/1/note/md", { title: "Plan" });
    d.keepDraft("ada", "project/1/note/md", { title: "Plan B" });
    assert.equal(d.settleDraft("ada", "project/1/note/md", { title: "Plan" }, (now) => ({ ...now, id: "n1" }), "note/n1"), false);
    assert.equal(d.draftOf("ada", "project/1/note/md"), null);
    assert.deepEqual(d.draftOf("ada", "note/n1")?.value, { title: "Plan B", id: "n1" });
  });
});

test("a full or forbidden storage does not stop the typing, and the page asks before it goes", async () => {
  for (const [name, close, open] of [
    ["full", () => { room = 20; }, () => { room = Infinity; }],
    ["forbidden", () => { forbidden = true; }, () => { forbidden = false; }],
  ] as const) {
    const t = await openTab();
    close();
    t.as((d) => {
      assert.equal(d.keepDraft("ada", "card/1/text", "a long sentence that does not fit"), false, name);
      assert.equal(d.draftOf("ada", "card/1/text")?.value, "a long sentence that does not fit", name);
      assert.equal(d.draftOf("ada", "card/1/text")?.kept, false, name);
    });
    assert.equal(t.page.asks(), true, name);
    open();
    t.as((d) => assert.equal(d.keepDraft("ada", "card/1/text", "a long sentence that does not fit!"), true, `${name}: there is room again`));
    assert.equal(t.page.asks(), false, name);
    t.as((d) => d.keepDraft("ada", "card/1/text", null));
  }
});

test("the last words that did fit are better than none after a reload", async () => {
  const t = await openTab();
  t.as((d) => d.keepDraft("ada", "card/1/text", "short"));
  room = 20;
  t.as((d) => d.keepDraft("ada", "card/1/text", "a much longer sentence"));
  assert.equal((await openTab()).as((d) => d.draftOf("ada", "card/1/text")?.value), "short");
  t.as((d) => d.keepDraft("ada", "card/1/text", null));
  assert.equal(disk.size, 0, "and they go with the rest once it is saved or thrown away");
});

test("another tab's words are never thrown away by a save here", async () => {
  const [a, b] = [await openTab(), await openTab()];
  a.as((d) => d.keepDraft("ada", "card/1/text", "from A"));
  b.as((d) => d.keepDraft("ada", "card/1/text", "from B"));
  assert.equal(a.as((d) => d.draftOf("ada", "card/1/text")?.value), "from A", "words typed here stay on this page");
  a.as((d) => d.settleDraft("ada", "card/1/text", "from A", (now) => now));
  assert.equal(b.as((d) => d.draftOf("ada", "card/1/text")?.value), "from B");
  assert.equal((await openTab()).as((d) => d.draftOf("ada", "card/1/text")?.value), "from B");
});

test("words that were only found here follow the tab they are typed in", async () => {
  const [a, b] = [await openTab(), await openTab()];
  a.as((d) => d.keepDraft("ada", "card/1/text", "one"));
  assert.equal(b.as((d) => d.draftOf("ada", "card/1/text")?.value), "one");
  let told = 0;
  b.as((d) => d.watchDrafts(() => { told++; }));
  a.as((d) => d.keepDraft("ada", "card/1/text", "one two"));
  assert.equal(b.as((d) => d.draftOf("ada", "card/1/text")?.value), "one two");
  a.as((d) => d.keepDraft("ada", "card/1/text", null));
  assert.equal(b.as((d) => d.draftOf("ada", "card/1/text")), null, "saved there: no editor with old words stays open here");
  assert.equal(told, 2);
});

test("a page is told of every change, and the same words are the same object until then", async () => {
  const t = await openTab();
  let told = 0;
  const stop = t.as((d) => d.watchDrafts(() => { told++; }));
  t.as((d) => d.keepDraft("ada", "card/1/text", { value: "x" }));
  assert.equal(told, 1);
  t.as((d) => assert.equal(d.draftOf("ada", "card/1/text"), d.draftOf("ada", "card/1/text")));
  stop();
  t.as((d) => d.keepDraft("ada", "card/1/text", null));
  assert.equal(told, 1);
});

test("the field says that words are not saved once they were left alone or refused, not while they are first typed", async () => {
  const t = await openTab();
  t.as((d) => {
    const waiting = () => d.draftOf("ada", "card/1/text")?.waiting;
    d.keepDraft("ada", "card/1/text", "ha");
    assert.equal(waiting(), false, "the person is writing");
    d.waitDraft("ada", "card/1/text");
    assert.equal(waiting(), true, "the panel was closed, or the save was refused");
    d.keepDraft("ada", "card/1/text", "half");
    assert.equal(waiting(), true, "and it stays until they are saved or thrown away");
    d.keepDraft("ada", "card/1/text", null);
    d.keepDraft("ada", "card/1/text", "new words");
    assert.equal(waiting(), false);
    d.waitDraft("ada", "card/2/text");
    assert.equal(d.draftOf("ada", "card/2/text"), null, "nothing was typed there");
  });
  assert.equal((await openTab()).as((d) => d.draftOf("ada", "card/1/text")?.waiting), true, "found after a reload");
});

test("what belongs to a deleted card goes with it, and nothing else", async () => {
  const before = await openTab();
  before.as((d) => {
    for (const thing of ["card/1/text", "card/1/title", "card/12/text", "note/1"]) d.keepDraft("ada", thing, thing);
    d.keepDraft("ben", "card/1/text", "Ben's");
  });
  const t = await openTab();
  t.as((d) => d.clearDrafts("ada", "card/1"));
  t.as((d) => assert.deepEqual(["card/1/text", "card/1/title", "card/12/text", "note/1"].map((x) => d.draftOf("ada", x)?.value ?? null), [null, null, "card/12/text", "note/1"]));
  assert.equal(t.as((d) => d.draftOf("ben", "card/1/text")?.value), "Ben's");
});

test("a thing whose name only begins the same keeps its words", async () => {
  const t = await openTab();
  // A product that was added by hand can be named like this, and an app of a bench is part of the name.
  const others = ["resource/gcp:my_tool_2", "project/1/prompt/before?shop", "project/1/prompt/before?stock_two"];
  t.as((d) => {
    for (const thing of ["resource/gcp:my_tool", "project/1/prompt/before", "project/1/prompt/before?stock", ...others]) d.keepDraft("ada", thing, thing);
    for (const thing of ["resource/gcp:my_tool", "project/1/prompt/before", "project/1/prompt/before?stock"]) {
      d.clearDrafts("ada", thing);
      assert.equal(d.draftOf("ada", thing), null, thing);
    }
    for (const thing of others) assert.equal(d.draftOf("ada", thing)?.value, thing);
  });
  assert.equal(disk.size, others.length);
});

test("a draft older than 30 days is not shown and is cleared away, whoever it belongs to", async () => {
  const before = await openTab();
  before.as((d) => {
    d.keepDraft("ada", "card/old/text", "old"); d.keepDraft("ben", "card/older/text", "older"); d.keepDraft("ada", "card/young/text", "young");
    assert.equal(d.DRAFT_DAYS, 30);
  });
  age("card/old/", 31); age("card/older/", 400); age("card/young/", 29);
  disk.set("phd:draft:ada:card/broken/text", "{not json"); disk.set("another-app", "stays");
  const t = await openTab();
  assert.equal(t.as((d) => d.draftOf("ada", "card/old/text")), null);
  t.as((d) => d.watchDrafts(() => {}));
  assert.deepEqual([...disk.keys()].sort(), ["another-app", "phd:draft:ada:card/young/text"]);
  assert.equal(t.as((d) => d.draftOf("ada", "card/young/text")?.value), "young");
});

test("a request kept by the release before is found under its new name", async () => {
  const url = "/api/projects/p1/template/draft?app=shop";
  disk.set(`phd:request:ada:${url}`, JSON.stringify({ text: "Please update the guide", revision: null }));
  disk.set(`phd:request:local:${url}`, JSON.stringify({ text: "typed as nobody", revision: null }));
  const t = await openTab();
  t.as((d) => {
    d.watchDrafts(() => {});
    assert.deepEqual(d.draftOf("ada", url)?.value, { text: "Please update the guide", revision: null });
    assert.deepEqual(d.draftOf("local", url)?.value, { text: "typed as nobody", revision: null });
  });
  assert.equal([...disk.keys()].some((k) => k.startsWith("phd:request:")), false);
});

/*
  The hooks (components/useDraft.ts). React is a stand-in here that draws one component when the test says so. So a test
  chooses what is drawn between a save's answer and the one who waited for it, which a browser does by luck.
*/
const REACT = `
  let cells = [], at = 0, after = [];
  const cell = (first) => { const i = at++; return (cells[i] ??= first()); };
  export const useRef = (current) => cell(() => ({ current }));
  export const useSyncExternalStore = (watch, read) => read();
  export const useEffect = (run, deps) => { const c = cell(() => ({})); if (!deps || !c.deps || deps.some((d, i) => d !== c.deps[i])) after.push(() => { c.undo?.(); c.undo = run(); c.deps = deps; }); };
  export const draw = (component) => { at = 0; const shown = component(); for (const run of after.splice(0)) run(); return shown; };
  export const mount = () => { cells = []; };`;
const hooks = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: { contents: `export * from "@/components/useDraft"; export { draw, mount } from "react";`, resolveDir: path.resolve(import.meta.dirname, ".."), loader: "ts" },
    bundle: true, write: false, format: "esm", logLevel: "silent",
    plugins: [{ name: "stubs", setup(b) {
      b.onResolve({ filter: /^react$|RuntimeProvider$/ }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /^react$/, namespace: "stub" }, () => ({ contents: REACT }));
      b.onLoad({ filter: /RuntimeProvider$/, namespace: "stub" }, () => ({ contents: `export const useRuntime = () => ({ user: { id: "ada" }, authRequired: true });` }));
    } }],
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-drafts-")), file = path.join(dir, "hooks.mjs");
  try {
    writeFileSync(file, out.outputFiles[0].text);
    return (await import(pathToFileURL(file).href)) as typeof import("../src/components/useDraft") & { draw<R>(component: () => R): R; mount(): void };
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();
/** A field for one thing. `there` is what the page says that the server has. */
function field(thing: string, there: string) {
  Object.assign(globalThis, { window: (current = new Tab()) });
  hooks.mount();
  const draw = () => hooks.draw(() => hooks.useEdit(thing, there));
  return { draw, page: (text: string) => { there = text; return draw(); } };
}

test("a letter taken away again while its save is on its way is saved in turn, once (#card1372)", () => {
  const f = field("card/1/title", "A1");
  f.draw().type("A1X");
  const first = f.draw().read()!;
  f.draw().type("A1");
  assert.equal(f.draw().now, null, "typed back is no edit");
  assert.equal(f.page("A1X").saved(first, "A1X"), false, "but the server has the letter by then");
  assert.equal(f.draw().value, "A1");
  const second = f.draw().read()!;
  assert.deepEqual([second.value, second.was], ["A1", "A1X"]);
  // The page shows the answer before the one who saved is told. Then the two texts were saved in turn, for ever.
  assert.equal(f.page("A1").saved(second, "A1"), true);
  assert.equal(f.draw().now, null);
  assert.equal(disk.size, 0);
});

test("an edit names the text it began with, and the person is asked only when somebody else has changed that", () => {
  const f = field("doc/1", "old");
  f.draw().type("old and mine");
  const sent = f.draw().read()!;
  assert.deepEqual([sent.value, sent.was], ["old and mine", "old"]);
  assert.equal(f.draw().changed, false);
  f.draw().type("old and mine, and more");
  assert.equal(f.page("old and mine").saved(sent, "old and mine"), false, "typed on while it was saved");
  assert.equal(f.draw().changed, false, "nobody else was here");
  assert.equal(f.page("by Claude").changed, true);
  assert.equal(f.draw().value, "old and mine, and more");
  f.draw().keep();
  assert.equal(f.draw().changed, false);
  const kept = f.draw().read()!;
  assert.deepEqual([kept.value, kept.was], ["old and mine, and more", "by Claude"]);
  f.page("old and mine, and more");
  assert.equal(f.draw().now, null, "the server has these words: the answer to the save was lost");
});

test("a refused entry is back in its field, in front of what was typed meanwhile", async () => {
  Object.assign(globalThis, { window: (current = new Tab()), HTMLTextAreaElement: class {} });
  hooks.mount();
  const draw = () => hooks.draw(() => hooks.useDraft<{ text: string }>("project/1/memory"));
  for (const [server, meanwhile, after] of [
    [true, "the next one", "the next one"], [true, null, null],
    [false, "the next one", "first the next one"], [false, null, "first"], [false, "first and more", "first and more"],
  ] as const) {
    draw().set({ text: "first" });
    await hooks.addWords(draw(), null, async () => { draw().set(meanwhile && { text: meanwhile }); return server; });
    assert.equal(draw().now?.text ?? null, after, `${server ? "added" : "refused"}, with ${meanwhile} typed meanwhile`);
    assert.equal(draw().waiting, !server && !!after);
    draw().set(null);
  }
});

test("words of another tab are not taken back by what was typed back here before a refusal (#card1372)", () => {
  const f = field("card/2/title", "A1");
  f.draw().type("A1X");
  f.draw().type("A1");
  f.draw().wait();                                       // the save of A1X was refused, and the letter is gone anyway
  const name = "phd:draft:ada:card/2/title";
  disk.set(name, JSON.stringify({ at: Date.now(), value: { value: "A1 of the other tab", was: "A1" } }));
  current.fire("storage", { key: name });
  const sent = f.draw().read()!;
  assert.equal(sent.value, "A1 of the other tab");
  assert.equal(f.page("A1 of the other tab").saved(sent, "A1 of the other tab"), true);
  assert.equal(f.draw().now, null, "nothing goes back to the server");
});
