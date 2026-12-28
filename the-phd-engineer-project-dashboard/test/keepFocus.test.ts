/** A button that waits for the server keeps the place of the keyboard (#card1677). A small made-up page stands in for the browser. */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CONTROL, EDGE, keepFocus, takeFocus, watchFocus } from "../src/components/ui/keepFocus";
import { useFocusBack } from "../src/components/ui/useFocusBack";

/** One element, with what `keepFocus.ts` asks of it. `kind` says whether it is a control, the heading of a list that opens, an edge or only a box. */
class El {
  parentElement: El | null = null;
  children: El[] = [];
  off = false;
  tabIndex = 0;
  name: string;
  kind: "control" | "summary" | "edge" | "box";
  constructor(name: string, kind: El["kind"] = "box", ...children: El[]) { this.name = name; this.kind = kind; this.add(...children); }
  add(...children: El[]) { for (const c of children) { c.parentElement = this; this.children.push(c); } return this; }
  get isConnected(): boolean { return this === body || !!this.parentElement?.isConnected; }
  matches(what: string): boolean { return what === ":disabled" ? this.off : what === CONTROL ? this.kind === "control" || (this.kind === "summary" && CONTROL.includes("summary")) : what === EDGE && this.kind === "edge"; }
  contains(el: El | null): boolean { return !!el && (el === this || this.children.some((c) => c.contains(el))); }
  querySelector(what: string): El | null { for (const c of this.children) { const hit = c.matches(what) ? c : c.querySelector(what); if (hit) return hit; } return null; }
  #next(step: number): El | null { return this.parentElement?.children[this.parentElement.children.indexOf(this) + step] ?? null; }
  get nextElementSibling(): El | null { return this.#next(1); }
  get previousElementSibling(): El | null { return this.#next(-1); }
  getClientRects() { return [1]; }
  focus() { if (!this.off && this.isConnected) goTo(this); }
}
const button = (name: string) => new El(name, "control"), row = (...names: string[]) => new El("row", "box", ...names.map(button));

let body = new El("body", "edge"), active: El = body, stop = () => {};
let listeners: Record<string, Set<(e: unknown) => void>> = {}, watching = new Set<Watch>();
const goTo = (el: El) => { active = el; tell("focusin", el); };
const tell = (event: string, target: unknown) => { for (const f of [...(listeners[event] ?? [])]) f({ target }); };
class Watch {
  what: { childList?: boolean; attributeFilter?: string[] } = {};
  run: () => void;
  constructor(run: () => void) { this.run = run; }
  observe(_: unknown, what: Watch["what"]) { this.what = what; watching.add(this); }
  disconnect() { watching.delete(this); }
}
Object.assign(globalThis, {
  MutationObserver: Watch,
  document: {
    get body() { return body; }, get activeElement() { return active; },
    addEventListener: (event: string, f: (e: unknown) => void) => { (listeners[event] ??= new Set()).add(f); },
    removeEventListener: (event: string, f: (e: unknown) => void) => { listeners[event]?.delete(f); },
  },
});
const seen = (which: (what: Watch["what"]) => boolean) => { for (const w of [...watching]) if (which(w.what)) w.run(); };
/** As a browser does it: the observers hear of the change first, and the focus goes when the page is drawn. */
function set(off: boolean, ...those: El[]) { for (const el of those) el.off = off; seen((w) => !!w.attributeFilter); if (active.off) active = body; }
function takeAway(el: El) { const lost = !!active && [el].some(function has(x: El): boolean { return x === active || x.children.some(has); }); el.parentElement!.children = el.parentElement!.children.filter((c) => c !== el); el.parentElement = null; if (lost) active = body; seen((w) => !!w.childList); }
const find = (name: string): El => { const hit = (function look(x: El): El | null { if (x.name === name) return x; for (const c of x.children) { const f = look(c); if (f) return f; } return null; })(body); assert.ok(hit, name); return hit; };

beforeEach(() => {
  stop();
  listeners = {}; watching = new Set();
  body = new El("body", "edge"); active = body;
  body.add(new El("panel", "edge", button("Add"), new El("list", "box", row("Open 1", "Restore 1", "Delete 1"), row("Open 2", "Restore 2", "Delete 2"), row("Open 3", "Restore 3", "Delete 3"))), new El("other panel", "edge", button("Elsewhere")));
  stop = watchFocus() as () => void;
});

test("a button that is switched on again has the focus again", () => {
  const b = find("Restore 2"); b.focus();
  set(true, b); assert.equal(active, body, "the browser takes it away meanwhile");
  set(false, b); assert.equal(active, b);
  set(true, b); set(false, b); assert.equal(active, b, "a second time");
});

test("nobody who has moved on is called back", () => {
  const b = find("Restore 2"), other = find("Open 3");
  b.focus(); set(true, b); other.focus(); set(false, b);
  assert.equal(active, other);
  b.focus(); set(true, b); tell("pointerdown", body); set(false, b);
  assert.equal(active, body, "a press of the mouse on the empty page counts too");
  b.focus(); active = body; set(true, b); set(false, b);
  assert.equal(active, body, "it did not have the focus when it was switched off");
});

test("a button that is gone hands on: to its row, then to the next row, then to the one before, never to another panel", () => {
  const goneAfter = (name: string, what: (b: El) => El) => { const b = find(name); b.focus(); set(true, b); takeAway(what(b)); return active.name; };
  assert.equal(goneAfter("Restore 1", (b) => b), "Delete 1");
  assert.equal(goneAfter("Delete 1", (b) => b), "Open 1", "nothing follows in the row");
  assert.equal(goneAfter("Restore 2", (b) => b.parentElement!), "Open 3");
  assert.equal(goneAfter("Restore 3", (b) => b.parentElement!), "Open 1", "the last row");
  assert.equal(goneAfter("Open 1", (b) => b.parentElement!), "Add", "the list is empty now");
  assert.equal(goneAfter("Add", (b) => b), "body");
});

test("a control that is off or not on the screen is passed over", () => {
  const b = find("Restore 1"); find("Delete 1").off = true; find("Open 1").tabIndex = -1; find("Open 2").getClientRects = () => [];
  b.focus(); set(true, b); takeAway(b);
  assert.equal(active.name, "Open 3");
});

test("a closed list beside it gets the focus on its heading: Chrome gives what is inside a place, and refuses it the focus", () => {
  const inside = button("Restore old"); inside.focus = () => {};
  const list = find("Open 1").parentElement!.parentElement!, b = find("Delete 1");
  list.parentElement!.add(new El("details", "box", new El("Removed (1)", "summary"), inside));
  b.focus(); set(true, b); takeAway(list);
  assert.equal(active.name, "Removed (1)");
});

test("the row may go a moment after the button was switched on again", () => {
  const b = find("Delete 2"); b.focus(); set(true, b); set(false, b); assert.equal(active, b);
  takeAway(b.parentElement!);
  assert.equal(active.name, "Open 3");
});

test("a button that is born switched off is given the focus when it is switched on (ConfirmButton)", () => {
  const b = button("Remove"); b.off = true; find("Delete 2").parentElement!.add(b);
  keepFocus(b as unknown as HTMLElement); assert.equal(active, body);
  set(false, b); assert.equal(active, b);
});

test("the question after a refused save has the focus, and what stands beside it when it goes away again (#card1721)", () => {
  const save = find("Restore 2"), field = find("Open 2"), question = new El("question", "box", button("Keep my text"));
  // The answer switches Save on. The newest text comes a moment later, puts the question on the page and switches Save off.
  save.focus(); set(true, save); set(false, save);
  save.parentElement!.add(question); save.off = true;
  takeFocus(question as unknown as HTMLElement); assert.equal(active, question);
  set(true, save); assert.equal(active, question);
  takeAway(question); assert.equal(active.name, "Delete 2");
  // Both at once: Save was never on in between, and the browser has taken the focus away by then.
  save.off = false; save.focus(); set(true, save); assert.equal(active, body);
  save.parentElement!.add(question); takeFocus(question as unknown as HTMLElement); assert.equal(active, question);
  takeAway(question); takeFocus(null);
  // A change from outside while somebody types, or who went on while the save was under way.
  field.focus(); save.parentElement!.add(question); takeFocus(question as unknown as HTMLElement); assert.equal(active, field);
  save.off = false; save.focus(); set(true, save); field.focus(); takeFocus(question as unknown as HTMLElement); assert.equal(active, field);
  tell("pointerdown", body); active = body; takeFocus(question as unknown as HTMLElement); assert.equal(active, body, "nobody pressed a button");
});

test("the question has the keyboard also when it comes as the button is switched off, and of two questions the first has it (#card1721)", () => {
  const save = find("Restore 2"), ask = (name: string) => new El(name, "box", button(`Keep ${name}`)), first = ask("first"), second = ask("second");
  // Save now in a note waits for nothing before the question is there, so the watch has not heard of the button yet.
  save.focus(); save.off = true; save.parentElement!.add(first);
  takeFocus(first as unknown as HTMLElement); assert.equal(active, first);
  set(true, save); assert.equal(active, first);
  // The form of a project asks once for each field that somebody else changed. The questions come together.
  save.parentElement!.add(second); takeFocus(second as unknown as HTMLElement); assert.equal(active, first);
  // The first one is answered: its button goes away with it, and the keyboard is on the next question.
  const keep = find("Keep first"); keepFocus(keep as unknown as HTMLElement); takeAway(first);
  assert.equal(active.name, "Keep second");
});

test("the button that opened an editor has the focus back as it comes, and later only from somebody who has not gone on (#card1721)", () => {
  let back!: ReturnType<typeof useFocusBack>;
  renderToStaticMarkup(createElement(() => { back = useFocusBack(); return null; }));
  const [part, comes, closing] = back, list = find("Open 1").parentElement!.parentElement!, search = find("Add");
  const closed = () => { const cancel = button("Cancel"); list.add(new El("editor", "box", cancel)); cancel.focus(); closing(); takeAway(cancel.parentElement!); assert.equal(active, body); };
  const comesBack = () => { const el = button("Edit"); list.add(new El("row", "box", el)); comes(el as unknown as HTMLButtonElement); return el; };
  closed(); const first = comesBack(); assert.equal(active, first);
  takeAway(first.parentElement!); assert.equal(active.name, "Open 3", "its row went a moment later");
  // A product that was just added is not in a list that is searched. It comes when the search is emptied.
  closed(); search.focus(); comesBack(); assert.equal(active, search, "somebody types there");
  comesBack(); assert.equal(active, search, "and it is not owed any more");
  closed(); assert.equal(comesBack(), active, "the list was read again, and nobody has gone on");
  // An editor in a dialog: the dialog has the focus while the save is under way, and holds the button.
  (part as { current: unknown }).current = find("list"); list.parentElement!.focus(); closing(); assert.equal(comesBack(), active);
  // Who is in another field of the same part as it closes is called back, as before.
  find("Open 2").focus(); closing(); assert.equal(comesBack(), active);
  search.focus(); closing(); comesBack(); assert.equal(active, search);
});

test("the last row takes its whole list along: what the button has named has the focus then, and nobody who has moved on (#card1795)", () => {
  const field = find("Add"), planned = () => { const part = new El("planned", "edge", new El("rows", "box", row("Status 1", "Remove 1"), row("Status 2", "Remove 2"))); find("panel").add(part); return part; };
  const removed = (name: string, orElse?: { current: HTMLElement | null }) => { const b = find(name); keepFocus(b as unknown as HTMLElement, orElse); takeAway(b.parentElement!); };
  const named = { current: field as unknown as HTMLElement };
  const part = planned();
  removed("Remove 1", named); assert.equal(active.name, "Status 2", "another row is there");
  keepFocus(find("Remove 2") as unknown as HTMLElement, named); takeAway(part); assert.equal(active, field);
  const again = planned(); keepFocus(find("Remove 1") as unknown as HTMLElement, named); find("Elsewhere").focus(); takeAway(again);
  assert.equal(active.name, "Elsewhere");
  const third = planned(); keepFocus(find("Remove 1") as unknown as HTMLElement); takeAway(third); assert.equal(active, body, "nobody was named: another panel is another subject");
});

test("while nothing waits, only the attribute `disabled` is watched", () => {
  const all = () => [...watching].map((w) => w.what);
  assert.deepEqual(all(), [{ subtree: true, attributes: true, attributeFilter: ["disabled"] }]);
  const b = find("Restore 2"); b.focus(); set(true, b); assert.equal(all().length, 2);
  set(false, b); find("Open 1").focus(); assert.equal(all().length, 1, "the person went on");
  assert.deepEqual(Object.values(listeners).map((l) => l.size), [0, 0]);
  stop(); assert.equal(all().length, 0);
});
