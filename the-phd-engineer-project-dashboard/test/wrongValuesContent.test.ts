/**
 * What a project holds: its notes, cards, groups, plans, pictures and its own fields (#card1797). A note whose pages came under a
 * wrong name was stored with empty pages, and a `was` in a wrong form took away the guard for a colleague's words. Every row below
 * is refused with a sentence that says what happened to it, and everything that is stored is as before.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
const { at, ask, refuses, store } = await import("./wrongWorld");
type Row = import("./wrongWorld").Row;
const savedNote = (id: string) => store.findNote(id);

const DOC = /^doc must be \{ tabs: .* Nothing was saved\.$/, WAS = /^was must hold what you read before, as texts: .* Nothing was saved\.$/;
const TEXT = (field: string) => new RegExp(`^${field} must be a text\\. Nothing was saved\\.$`), SWITCH = (field: string) => new RegExp(`^${field} must be true or false\\. Nothing was saved\\.$`);
const PAGES = [{ id: "p1", html: "<h1>Till</h1><p>Old words</p>" }, { id: "p2", html: "<p>Second page</p>" }];

// A test and not a `before`: those of one file begin together, and this one needs what the one of `wrongWorld.ts` makes.
test("a note, a group, a connection and a file are there", async () => {
  const note = await store.createNote({ projectId: at.bench, title: "A note with pages", content: "Old words", format: "doc", doc: { tabs: [{ id: "t1", title: "Part one", pages: PAGES }] } });
  const plain = await store.createNote({ projectId: at.bench, title: "A plain note", content: "Old words", format: "md" });
  const group = await store.createGroup({ name: "Shop", description: "What they share" });
  const link = await store.addAppConnection({ projectId: at.bench, appRef: "shop", connectedId: at.site, connectedApp: null, role: "shop front", appRole: "backend", note: "Orders" });
  const step = await store.addSopStep({ projectId: at.bench, text: "Read the rules", appRef: null });
  const fact = await store.addMemory({ projectId: at.bench, content: "A fact", author: "you", appRef: null });
  const foreign = await store.upsertAsset({ projectId: at.site, folder: "assets", name: "site.png", key: "k2", contentType: "image/png", size: 1 });
  Object.assign(at, { note: note.id, plain: plain.id, group: group.id, link: link.id, step: step.id, fact: fact.id, foreign: foreign.id, board: (await store.listBoards(at.bench))[0].id, sites: (await store.listBoards(at.site))[0].id, product: "gcp:cloud_run" });
  const file = await ask("POST", "drive/doc", "", { name: "Plan", content: "Old words" }); assert.equal(file.status, 201, file.error);
  at.file = file.body.id as string;
  for (const [method, route, id, body] of [
    ["POST", "projects/[id]/cheatsheets", at.bench, { library: "react", content: "Old words" }], ["PUT", "resources/[code]", at.product, { markdown: "Old words" }],
  ] as const) { const r = await ask(method, route, id, body); assert.ok(r.status < 300, `${route}: ${r.error}`); }
});

const tabs = (...pages: unknown[]) => ({ tabs: [{ id: "t1", title: "Part one", pages }] });
refuses([
  // 1. The pages of a note. All of these were stored, most of them without a word of the note.
  ...([
    ["pages with `content` in place of `html`", tabs({ id: "p1", content: "New words" })], ["a page with an empty `html` and its words beside it", tabs({ id: "p1", html: "", content: "New words" })],
    ["pages that are a text", { tabs: [{ title: "Part one", pages: "New words" }] }], ["pages that are an object", { tabs: [{ title: "Part one", pages: { p1: { html: "New words" } } }] }],
    ["`page` in place of `pages`", { tabs: [{ title: "Part one", page: [{ html: "New words" }] }] }], ["a tab that is null", { tabs: [null] }], ["a tab that is a text", { tabs: ["Part one"] }],
    ["no tab at all", { tabs: [] }], ["pages beside the tabs", { tabs: tabs(...PAGES).tabs, pages: ["New words"] }], ["html that is an object", tabs({ html: { text: "New words" } })],
    ["html that is a list", tabs({ html: ["a", "b"] })], ["html that has no form of a text", tabs({ html: { toString: "x" } })], ["a page that is null", tabs(null)],
    ["a title that is no text", { tabs: [{ title: ["Part one"], pages: PAGES }] }], ["a tab with a `name`", { tabs: [{ name: "Part one", pages: PAGES }] }],
    ["a heading that is no text", tabs({ html: "New", heading: 5 })], ["an index that is no list", tabs({ html: "", index: "p1" })], ["an id of 41 characters", tabs({ id: "p".repeat(41), html: "New" })],
  ] as const).map(([what, doc]): Row => [what, "PATCH", "notes/[id]", "note", { doc }, DOC]),
  ["pages with `content` in place of `html`", "POST", "projects/[id]/notes", "bench", { title: "New", format: "doc", doc: tabs({ content: "New words" }) }, DOC],

  // 2. The words under the name of the other kind of note.
  ["a new note with pages and no format", "POST", "projects/[id]/notes", "bench", { title: "New", doc: tabs(...PAGES) }, /^A note with pages needs format "doc"\. Nothing was saved\.$/],
  ["a new Markdown note with pages", "POST", "projects/[id]/notes", "bench", { title: "New", format: "md", content: "Words", doc: tabs(...PAGES) }, /^A note with pages needs format "doc"\. Nothing was saved\.$/],
  ["`content` alone for a note with pages", "PATCH", "notes/[id]", "note", { content: "<p>New words</p>" }, /^This note has pages: send them in doc\. Nothing was saved\.$/],
  ["pages for a Markdown note", "PATCH", "notes/[id]", "plain", { doc: tabs(...PAGES) }, /^This note is Markdown and has no pages: send its text in content\. Nothing was saved\.$/],

  // 3. What somebody read before they wrote, in a form that says nothing.
  ["a `was` that is a text", "PATCH", "groups/[id]", "group", { description: "New words", was: "Another text" }, WAS],
  ["a `was` with a list in it", "PATCH", "groups/[id]", "group", { description: "New words", was: { description: ["Another text"] } }, WAS],
  ["a `was` with a misspelt name", "PATCH", "groups/[id]", "group", { description: "New words", was: { descripton: "Another text" } }, WAS],
  ["a `was` that is a text", "PATCH", "connections/[id]", "link", { note: "New words", was: "Another text" }, WAS],
  ["a `was` that is a number", "PATCH", "projects/[id]", "bench", { description: "New words", was: 5 }, WAS],
  ["a `was` with a number in it", "PATCH", "projects/[id]", "bench", { description: "New words", was: { description: 5 } }, WAS],
  ["a `was` that is a list", "POST", "drive/doc", "none", { id: "FILE", name: "Plan.md", content: "New words", was: ["Another text"] }, TEXT("was")],
  ["a `was` that is a number", "POST", "projects/[id]/cheatsheets", "bench", { library: "react", content: "New words", was: 5 }, TEXT("was")],
  ["a `was` that is a list", "PUT", "resources/[code]", "product", { markdown: "New words", was: ["Another text"] }, TEXT("was")],
  ["a `textWas` that is a list", "PATCH", "sop/[id]", "step", { text: "New words", textWas: ["Another text"] }, TEXT("textWas")],
  ["a `titleWas` that is a list", "PATCH", "cards/[id]", "card", { title: "New words", titleWas: ["Another text"] }, TEXT("titleWas")],
  ["a `bodyWas` that is a number", "PATCH", "cards/[id]", "card", { body: "New words", bodyWas: 5 }, TEXT("bodyWas")],
  ["a `tagsWas` that is a text", "PATCH", "cards/[id]", "card", { tags: ["new"], tagsWas: "till" }, /^tagsWas must be a list of texts\. Nothing was saved\.$/],
  ["a `beforeWas` that is a list", "PUT", "projects/[id]/template", "bench", { before: "New words", beforeWas: ["Another text"] }, TEXT("beforeWas")],
  ["an `afterWas` that is a number", "PUT", "projects/[id]/template", "bench", { after: "New words", afterWas: 5 }, TEXT("afterWas")],
  ["a `base` that is a number", "PATCH", "notes/[id]", "plain", { content: "New words", base: 5 }, TEXT("base")],

  // 8. The small fields of a connection and of a note.
  ["the side of a connection in words", "PATCH", "connections/[id]", "link", { role: "client", inbound: "true" }, SWITCH("inbound")],
  ...(["POST", "PATCH"] as const).flatMap((method): Row[] => {
    const to = method === "POST" ? ["projects/[id]/notes", "bench", { title: "New", content: "Words" }] as const : ["notes/[id]", "plain", {}] as const;
    return [
      ["tags that are a text", method, to[0], to[1], { ...to[2], tags: "urgent" }, /^tags must be a list of texts\. Nothing was saved\.$/],
      ["a pin in words", method, to[0], to[1], { ...to[2], pinned: "false" }, SWITCH("pinned")],
      ["page numbers in words", method, to[0], to[1], { ...to[2], pageNumbers: "no" }, SWITCH("pageNumbers")],
    ];
  }),
]);

test("everything that the editor of a note sends goes through", async () => {
  const save = (id: string, body: object) => ask("PATCH", "notes/[id]", id, body), page = (more: object) => ({ id: "p3a9x1k2m4", html: "", ...more });
  // A new note, before a word is typed. Then the buttons: a new page, an index, a page of references, a new tab.
  const words = { title: "New", tags: [], content: "", header: "", footer: "", pageNumbers: false };
  const made = await ask("POST", "projects/[id]/notes", at.bench, { ...words, id: `new-${"a1".repeat(12)}`, format: "doc", app: "", doc: { tabs: [{ id: "t1", title: "Tab 1", pages: [{ id: "p1", html: "" }] }] } });
  assert.equal(made.status, 201, made.error);
  const id = made.body.id as string, doc = { tabs: [
    { id: "t1", title: "", pages: [{ id: "p1", html: "" }, page({ heading: "References", html: "<h1>References</h1><ol><li></li></ol>" }), { id: "p4", html: "", heading: "Index", index: ["p1", "gone"] }, { id: "p5", html: "", heading: "Empty index", index: [] }] },
    { id: "t2k3m4", title: "Tab 2", pages: [{ id: "p6", html: "<p>Words</p>" }] },
  ] };
  const saved = await save(id, { ...words, content: "made from the pages", doc, pageNumbers: true, base: made.body.updatedAt });
  assert.equal(saved.status, 200, saved.error);
  assert.deepEqual((await savedNote(id))!.doc, doc);
  assert.equal((await save(id, { pinned: true })).status, 200);
  assert.deepEqual([(await savedNote(id))!.pinned, (await savedNote(id))!.pageNumbers], [true, true]);
  // A note from the first days: its pages are plain texts, and a tab can be without a page. The editor sends back what it read.
  const old = await store.createNote({ projectId: at.bench, title: "Old", content: "", format: "doc", doc: { tabs: [{ title: "One", pages: ["<p>First</p>"] }, { title: "Two", pages: [] }] } as never });
  const read = (await savedNote(old.id))!;
  assert.equal((await save(old.id, { title: "Old", tags: [], content: "", doc: read.doc, header: "", footer: "", pageNumbers: false, base: read.updatedAt })).status, 200);
  assert.deepEqual((await savedNote(old.id))!.doc, read.doc);
  assert.equal((await save(old.id, { doc: { tabs: [{ title: "One", pages: ["<p>As a plain text</p>"] }] } })).status, 200);
  assert.equal((await save(at.plain, { title: "A plain note", tags: ["till"], content: "New words", base: (await savedNote(at.plain))!.updatedAt })).status, 200);
});

test("a new note is pinned when that was asked for", async () => {
  const made = await ask("POST", "projects/[id]/notes", at.bench, { title: "Pinned", content: "Words", tags: ["urgent"], pinned: true });
  assert.deepEqual([made.status, made.body.pinned, made.body.tags], [201, true, ["urgent"]], made.error);
  assert.equal((await savedNote(made.body.id as string))!.pinned, true);
});

test("the right `was` still guards, and null says that nobody read anything", async () => {
  const group = (was: unknown) => ask("PATCH", "groups/[id]", at.group, { description: "New words", was });
  assert.equal((await group({ description: "Another text" })).status, 409);
  assert.equal((await group({ description: "What they share" })).status, 200);
  assert.equal((await group(null)).status, 200);
  assert.equal((await ask("PATCH", "projects/[id]", at.bench, { homepage: "https://example.com", was: { homepage: "https://example.org" } })).status, 409);
  assert.equal((await ask("PATCH", "projects/[id]", at.bench, { homepage: "https://example.com", framework: "frappe", was: { homepage: "", framework: "frappe", description: null } })).status, 200);
  assert.equal((await ask("PATCH", "cards/[id]", at.card, { tags: ["till", "new"], tagsWas: ["till"], title: "A card", titleWas: "A card", bodyWas: null })).status, 200);
});
