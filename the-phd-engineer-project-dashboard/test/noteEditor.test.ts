import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NOTE_LIMITS, type NoteDoc } from "../src/lib/noteDoc";
import { noteFields, noteTooLong, type NoteBody } from "../src/lib/noteFields";
import { control, fresh, labelled, load, on, refuse, saying, server, shown, told, typing, type El } from "./screen";

/*
  The editor of a note (#card1796): why it is not saved stands there until it is, no button makes more than a note holds, and what is
  typed is not changed without a word.
*/
const ui = await load({ NotesTab: "@/components/NotesTab" });
beforeEach(fresh);

const page = (n: number) => ({ id: `p${n}`, html: `<p>Page ${n}</p>` });
const docOf = (tabs: number, pages: number): NoteDoc => ({ tabs: Array.from({ length: tabs }, (_, t) => ({ id: `t${t + 1}`, title: `Tab ${t + 1}`, pages: Array.from({ length: t ? 1 : pages }, (_, p) => page(t * 1000 + p + 1)) })) });
/** What was typed is kept for each note, so every test has one of its own. */
let id = 0;
const note = (part: object) => ({
  id: `n${id}`, projectId: "p1", appRef: null, title: "Plan", content: "", format: "doc", doc: docOf(1, 1), header: null, footer: null, pageNumbers: false, tags: [], pinned: false,
  createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", ...part,
});
async function opened(part: object = {}) {
  id++;
  server.lists["/api/projects/p1/notes"] = [note(part)];
  const editor = await shown(ui.NotesTab, { projectId: "p1" }, (el: El) => "onLeft" in el.props);
  await editor.go(() => editor.get(saying("Plan"), "the note").props.onClick());
  return editor;
}
/** The server's own rule for what is sent. */
const holds = (body: NoteBody) => noteTooLong(noteFields(body, "doc")) === null;
const LONG = 'The page "Costs" in the tab "Plan" is too long: 200,412 characters, and 200,000 is the most.';

test("why a note is not saved stands in the editor until it is saved, and is not said twice", async () => {
  const { find, get, go, words, leave } = await opened();
  const title = () => get(labelled("Note title"), "the title").props;
  const save = () => go(() => get(saying("Save now"), "Save now").props.onClick());
  const why = () => find((el) => el.props.className === "error-text")?.props.children;
  await go(() => title().onChange(typing("Plan B")));
  assert.equal(why(), undefined);
  server.answer = () => refuse(`${LONG} Nothing was saved.`);
  await save();
  assert.deepEqual([why(), told], [`The note was not saved. ${LONG}`, [`The note was not saved. ${LONG}`]]);
  await go(() => title().onChange(typing("Plan C")));
  assert.equal(why(), `The note was not saved. ${LONG}`, "it is still not saved while the person types on");
  server.answer = () => null;
  await save();
  assert.equal(why(), "The note was not saved. The server could not be reached. Check the connection and try again.", "always the newest reason");
  server.answer = (_, __, body) => Response.json(note({ ...body, updatedAt: "2026-12-01T10:05:00Z" }));
  await save();
  assert.equal(why(), undefined, "saved");
  assert.match(words(), /Saved/);
  await go(() => title().onChange(typing("Plan D")));
  server.answer = () => refuse(`${LONG} Nothing was saved.`);
  await save();
  await go(() => get(saying("Discard"), "Discard").props.onClick({ currentTarget: { focus() {}, matches: () => true } }));
  assert.deepEqual([why(), title().value], [undefined, "Plan C"], "thrown away");
  await leave();
});

test("no button makes a tab, a page or a tag more than a note holds, and the page says how many fit", async () => {
  assert.ok(holds({ doc: docOf(NOTE_LIMITS.tabs, NOTE_LIMITS.pages), tags: Array.from({ length: NOTE_LIMITS.tags }, (_, i) => `t${i}`) }), "the server takes that many");
  assert.deepEqual([holds({ doc: docOf(NOTE_LIMITS.tabs + 1, 1) }), holds({ doc: docOf(1, NOTE_LIMITS.pages + 1) }), holds({ tags: Array.from({ length: NOTE_LIMITS.tags + 1 }, (_, i) => `t${i}`) })], [false, false, false], "and not one more");

  const { find, get, go, words, leave } = await opened({ doc: docOf(NOTE_LIMITS.tabs - 1, NOTE_LIMITS.pages - 1), tags: Array.from({ length: NOTE_LIMITS.tags - 1 }, (_, i) => `t${i}`) });
  assert.doesNotMatch(words(), /takes up to/);
  const pages = labelled("Add page"), tag = labelled("Add a tag");
  await go(() => get(pages, "Add page").props.items[0].onSelect());
  assert.match(words(), /A tab takes up to 200 pages\./);
  assert.equal(find(pages), undefined);
  await go(() => get(tag, "the field for a tag").props.onAdd("last"));
  assert.match(words(), /A note takes up to 20 tags\./);
  assert.equal(find(tag), undefined);
  // The keyboard goes on to the sentence. It went to the last tag, and one more Enter took that tag away.
  const full = get((el) => el.type === "span" && [el.props.children].flat().includes(" tags."), "the sentence").props;
  assert.deepEqual([typeof full.ref, full.tabIndex], ["function", -1]);
  await go(() => get(saying("Tab"), "a new tab").props.onClick({ currentTarget: { focus() {} } }));
  assert.match(words(), /A note takes up to 20 tabs\./);
  assert.equal(find(saying("Tab")), undefined);
  assert.ok(find(pages), "the new tab has room for pages");
  // What is taken out makes room again.
  await go(() => get(labelled("Remove tag last"), "the tag").props.onClick({ detail: 1, currentTarget: control() }));
  await go(() => get((el) => String(el.props.question).startsWith("Delete the tab"), "Delete tab").props.onConfirm());
  assert.ok(find(tag) && find(saying("Tab")));
  await leave();
});

test("a tag that is taken out leaves the keyboard in the field for tags, also when the field comes back with it, and never on the next tag (#card1795)", async () => {
  for (const many of [3, NOTE_LIMITS.tags]) {
    const { find, get, go, leave } = await opened({ tags: Array.from({ length: many }, (_, i) => `t${i}`) });
    const field = () => find(labelled("Add a tag"))?.props, input = control(), x = control();
    assert.equal(!!field(), many < NOTE_LIMITS.tags);
    field()?.ref(input);
    on.keyboard = x;
    await go(() => get(labelled("Remove tag t1"), "the tag").props.onClick({ detail: 0, currentTarget: x }));
    if (many === NOTE_LIMITS.tags) { on.keyboard = null; field()!.ref(input); }      // the x is gone, and the field is new on the page
    assert.equal(on.keyboard, input, `${many} tags`);
    assert.equal(find(labelled("Remove tag t1")), undefined);
    await leave();
  }
  // Nobody pressed an x: the title has the keyboard as the note opens. And a finger on an x opens no keyboard on a phone.
  const { get, go, leave } = await opened({ tags: ["one"] }), title = control();
  on.keyboard = title; get(labelled("Add a tag"), "the field").props.ref(control());
  await go(() => get(labelled("Remove tag one"), "the tag").props.onClick({ detail: 1, currentTarget: control() }));
  assert.equal(on.keyboard, title);
  await leave();
});

test("a tag, a heading and the name of a tab go to the server as they were typed: it says what is too long", async () => {
  const { get, go, leave } = await opened();
  const long = "word ".repeat(50).trim();
  await go(() => get(labelled("Add a tag"), "the field for a tag").props.onAdd("a tag of more than forty characters, whole"));
  await go(() => get((el) => el.type === "input" && el.props.placeholder === "Page 1", "the heading").props.onChange(typing(long)));
  await go(() => get(labelled("Tab name"), "Rename").props.onSubmit(long));
  server.answer = (_, __, body) => Response.json(note({ ...body, updatedAt: "2026-12-01T10:05:00Z" }));
  await go(() => get(saying("Save now"), "Save now").props.onClick());
  const { tags, doc } = server.sent[0].body as { tags: string[]; doc: NoteDoc };
  assert.deepEqual([tags, doc.tabs[0].title, doc.tabs[0].pages[0].heading], [["a tag of more than forty characters, whole"], long, long]);
  const no = await noteTooLong(noteFields({ doc }, "doc"))!.json() as { error: string };
  assert.equal(no.error, "The name of tab 1 is too long: 249 characters, and 200 is the most. Nothing was saved.");
  await leave();
});
