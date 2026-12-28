/**
 * What a project holds: its notes, cards, groups, plans, pictures and its own fields (#card1797). A note whose pages came under a
 * wrong name was stored with empty pages, and a `was` in a wrong form took away the guard for a colleague's words. Every row below
 * is refused with a sentence that says what happened to it, and everything that is stored is as before.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
const { at, ask, everything, refuses, store } = await import("./wrongWorld");
type Row = import("./wrongWorld").Row;
const { saveFacet } = await import("../src/lib/deviceData");
const savedNote = (id: string) => store.findNote(id);

const DOC = /^doc must be \{ tabs: .* Nothing was saved\.$/, WAS = /^was must hold what you read before, as texts: .* Nothing was saved\.$/;
const TEXT = (field: string) => new RegExp(`^${field} must be a text\\. Nothing was saved\\.$`), SWITCH = (field: string) => new RegExp(`^${field} must be true or false\\. Nothing was saved\\.$`);
const STATUS = /^status must be one of: planned, in_progress, done\. Nothing was saved\.$/, SCOPE = /^scope must be one of: module, section, option\. Nothing was saved\.$/;
const NO_APP = /^That is not the name of an app\. Nothing was saved\.$/;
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
  Object.assign(at, { note: note.id, plain: plain.id, group: group.id, link: link.id, step: step.id, fact: fact.id, foreign: foreign.id, board: (await store.listBoards(at.bench))[0].id, sites: (await store.listBoards(at.site))[0].id, away: (await store.listColumns((await store.listBoards(at.site))[0].id))[0].id, product: "gcp:cloud_run" });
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

  // 4 and 11. The fields of a project. The bench has the apps frappe and shop.
  ...["../../etc", "shop/till", "shop\\till", ".."].map((frappeApp): Row => [`the app ${frappeApp}`, "PATCH", "projects/[id]", "bench", { frappeApp }, NO_APP]),
  ["an app of the group outside the bench", "PATCH", "projects/[id]", "bench", { groupAppRef: "../shop" }, NO_APP],
  ["a new project with an app outside the bench", "POST", "projects", "none", { name: "Outside", framework: "frappe", benchPath: "/bench", frappeApp: "../../etc" }, NO_APP],
  ["an app with other capitals", "PATCH", "projects/[id]", "bench", { frappeApp: "Shop" }, /^The app is called "shop" here, and not "Shop"\. Nothing was saved\.$/],
  ["an app of the group with other capitals", "PATCH", "projects/[id]", "bench", { groupAppRef: "SHOP" }, /^The app is called "shop" here, and not "SHOP"\. Nothing was saved\.$/],
  ["a colour in words", "PATCH", "projects/[id]", "bench", { brandColor: "cornflower blue" }, /^The brand colour must be a hex value such as #2f5bd3\. Nothing was saved\.$/],
  ["a colour in another way of writing", "PATCH", "projects/[id]", "bench", { brandColor: "rgb(47, 111, 237)" }, /^The brand colour must be a hex value such as #2f5bd3\. Nothing was saved\.$/],
  // 13. What the core settled for these routes: a name that the route does not know.
  // An answer calls the field `appRef`, so a script that copies an entry sends that. A rule of one app was then in force for all.
  ...([["sop", { text: "Test it" }], ["memory", { content: "A fact" }], ["roadmap", { title: "Later" }], ["docs", { title: "New", content: "Words" }], ["notes", { title: "New", content: "Words" }]] as const)
    .map(([of, body]): Row => ["the app under the name of the answer", "POST", `projects/[id]/${of}`, "bench", { ...body, appRef: "shop" }, /^This address does not know `appRef`\. .* Nothing was done\.$/]),
  ["the app under the name of the answer", "POST", "cards", "none", { projectId: "BENCH", title: "New", appRef: "shop" }, /^This address does not know `appRef`\. .* Nothing was done\.$/],
  ["the words of a card under another name", "POST", "cards", "none", { projectId: "BENCH", title: "Till is slow", description: "Every sale takes nine seconds" }, /^This address does not know `description`\. .* Nothing was done\.$/],
  ["the project of a board under a misspelt name", "POST", "boards", "none", { title: "Second board", projectid: "BENCH" }, /^This address does not know `projectid`\. .* Nothing was done\.$/],
  ["the app of an account under another name", "PUT", "projects/[id]/git/account", "bench", { application: "shop", forgeCredentialId: null }, /^This address does not know `application`\. .* Nothing was done\.$/],
  ["a new project with its setup steps", "POST", "projects", "none", { name: "New", setupGuide: "Run it" }, /^This address does not know `setupGuide`\. .* Nothing was done\.$/],

  // 5. Where a card goes, and what belongs to a move.
  ["a lane by its id and by its title", "POST", "cards", "none", { columnId: "LANE", lane: "Done", title: "New" }, /^Send columnId or lane, and not both\. Nothing was saved\.$/],
  ["a lane of another board", "POST", "cards", "none", { columnId: "LANE", boardId: "SITES", title: "New" }, /^That lane is not on this board\. Nothing was saved\.$/],
  ["a lane of another project", "POST", "cards", "none", { columnId: "LANE", projectId: "SITE", title: "New" }, /^That lane is not in this project\. Nothing was saved\.$/],
  ["a board of another project", "POST", "cards", "none", { boardId: "BOARD", projectId: "SITE", title: "New" }, /^That board is not in this project\. Nothing was saved\.$/],
  ["an app that the bench of the lane does not have", "POST", "cards", "none", { columnId: "LANE", title: "New", app: "Shop" }, /^The app "Shop" is not in this project\./],
  ["an app that the bench of the board does not have", "POST", "cards", "none", { boardId: "BOARD", title: "New", app: "Shop" }, /^The app "Shop" is not in this project\./],
  // Its number, its app and its history stayed behind with the project it came from.
  ["a move into a lane of another project", "PATCH", "cards/[id]", "card", { toColumnId: "AWAY", note: "Go on" }, /^That lane is on another board\. Nothing was saved\.$/],
  ["rework in a lane of another project", "POST", "cards/[id]/feedback", "card", { note: "Not yet", rework: true, toColumnId: "AWAY" }, /^That lane is on another board\. Nothing was saved\.$/],
  ["a note without a move", "PATCH", "cards/[id]", "card", { note: "Please look at the till" }, /^A note goes with a move: send toColumnId too, or send it to \/feedback\. Nothing was saved\.$/],
  ["a note beside a new title", "PATCH", "cards/[id]", "card", { title: "New", note: "Please look at the till" }, /^A note goes with a move: .* Nothing was saved\.$/],
  ["a place without a move", "PATCH", "cards/[id]", "card", { toPosition: 0 }, /^toPosition goes with a move: send toColumnId too\. Nothing was saved\.$/],
  ["the lane it was seen in without a move", "PATCH", "cards/[id]", "card", { fromColumnId: "LANE" }, /^fromColumnId goes with a move: send toColumnId too\. Nothing was saved\.$/],
  ["rework in words", "POST", "cards/[id]/feedback", "card", { note: "Not yet", rework: "false", toColumnId: "OTHER" }, SWITCH("rework")],
  ["a lane for feedback that asks for no rework", "POST", "cards/[id]/feedback", "card", { note: "Not yet", toColumnId: "OTHER" }, /^toColumnId goes with rework\. Nothing was saved\.$/],

  // 6. A picture. That one is not there, or is another project's, is not found: see below.
  ["a logo without saying which", "POST", "projects/[id]/logo", "bench", {}, /^assetId is missing: the id of a picture, or null to take the logo away\. Nothing was saved\.$/],
  // An own id that has not the form of one was left out, and the thing got another. Sent twice, it was there twice.
  ...(["docs", "notes"] as const).flatMap((of) => ["my-page", "", `new-${"A1".repeat(12)}`, 5].map((id): Row =>
    [`the own id ${JSON.stringify(id)}`, "POST", `projects/[id]/${of}`, "bench", { title: "New", content: "Words", id }, /^id must be "new-" and 24 characters of 0 to 9 and a to f\. .* Nothing was saved\.$/])),
  ...["", false, 0].map((kind): Row => [`the audience ${JSON.stringify(kind)}, which became "dev"`, "POST", "projects/[id]/docs", "bench", { title: "New", content: "Words", kind }, /^kind must be dev or user\. Nothing was saved\.$/]),
  ...([["POST", "cards", "none", { columnId: "LANE", title: "New" }], ["PATCH", "cards/[id]", "card", {}], ["PATCH", "assets/[id]", "logo", {}], ["POST", "projects/[id]/notes", "bench", { title: "New", content: "Words" }], ["PATCH", "notes/[id]", "plain", {}]] as const)
    .map(([method, route, id, body]): Row => ["an empty tag", method, route, id, { ...body, tags: ["till", "  "] }, /^A tag is empty\. To take all tags away, send an empty list\. Nothing was saved\.$/]),
  // The number of a pull request and the way to merge it. An empty way was "squash", and a list of one number that number.
  ...["", false].map((method): Row => [`the way to merge ${JSON.stringify(method)}`, "POST", "projects/[id]/git", "bench", { action: "pr-merge", number: 7, method }, /^method must be one of: squash, merge, rebase\. Nothing was saved\.$/]),
  // 7. The one name that an object swallows.
  ["a feature called __proto__", "PUT", "projects/[id]/features", "bench", '{"docs":{"__proto__":{"purpose":"Words"},"till":{"purpose":"Counts"}}}', /^A feature cannot be called "__proto__"\. Nothing was saved\.$/],
  // 9. The roadmap, and the word that says where an icon is.
  ["a detail that is too long", "POST", "projects/[id]/roadmap", "bench", { title: "Later", detail: "x".repeat(100_001) }, /^The detail is too long: 100,001 characters, and 100,000 is the most\. Nothing was saved\.$/],
  ["a status that does not exist", "POST", "projects/[id]/roadmap", "bench", { title: "Later", status: "soon" }, STATUS],
  ["a status that does not exist", "PATCH", "roadmap/[id]", "plan", { status: "soon" }, STATUS],
  ["no status", "PATCH", "roadmap/[id]", "plan", {}, STATUS],
  ["a place that does not exist", "POST", "projects/[id]/icons", "bench", { scope: "modules", key: "till", assetId: "LOGO" }, SCOPE],
  ["no place", "POST", "projects/[id]/icons", "bench", { key: "till", assetId: "LOGO" }, SCOPE],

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

test("a name, a folder and an address of a project are stored without the spaces around them, and a long text as it was written", async () => {
  const edit = (body: object) => ask("PATCH", "projects/[id]", at.bench, body), now = async () => (await store.getProject(at.bench))!;
  const text = "  Two spaces, and a last line.\n";
  const saved = await edit({ name: " Shop bench ", homepage: " https://example.com/shop ", rootPath: " /bench ", benchPath: " /bench ", brandColor: " #2f5bd3 ", groupId: ` ${at.group} `, groupRole: " backend ", description: text });
  assert.equal(saved.status, 200, saved.error);
  const p = await now();
  assert.deepEqual([p.name, p.homepage, p.rootPath, p.benchPath, p.brandColor, p.groupId, p.groupRole, p.description], ["Shop bench", "https://example.com/shop", "/bench", "/bench", "#2f5bd3", at.group, "backend", text]);
  assert.deepEqual((await store.getGroup(at.group))!.members.map((m) => m.id), [at.bench], "the group knows it");
  assert.equal((await edit({ frappeApp: " shop " })).status, 200);
  assert.deepEqual([(await now()).frappeApp, (await now()).rootPath], ["shop", "/bench/apps/shop"]);
  // Without an app it is the whole bench again. The folder of the app stayed.
  assert.equal((await edit({ frappeApp: "" })).status, 200);
  assert.deepEqual([(await now()).frappeApp, (await now()).rootPath], [null, "/bench"]);
});

test("a cheatsheet keeps its version when a script sends the words alone", async () => {
  const save = (more: object) => ask("POST", "projects/[id]/cheatsheets", at.site, { library: "zod", content: "Words", ...more }).then((r) => [r.status, r.body.version]);
  assert.deepEqual(await save({ version: "4.1.0" }), [201, "4.1.0"]);
  assert.deepEqual(await save({ content: "Better words" }), [201, "4.1.0"], "it was gone");
  assert.deepEqual(await save({ content: "Other words", was: "Better words" }), [201, "4.1.0"]);
  assert.deepEqual(await save({ version: "" }), [201, null]);
});

test("a project does not go into a group that is not there", async () => {
  const was = await everything();
  assert.deepEqual(await ask("PATCH", "projects/[id]", at.site, { groupId: "no-such-group", name: "New" }).then((r) => [r.status, r.error]), [404, "That group no longer exists. Nothing was saved."]);
  assert.equal(await everything(), was);
  assert.equal((await ask("PATCH", "projects/[id]", at.site, { groupId: at.group, groupRole: "" })).status, 200);
  assert.equal((await ask("PATCH", "projects/[id]", at.site, { groupId: "", groupRole: "" })).status, 200, "and out again");
});

test("`phd link` names the app before the list of the bench is there, and a wrong name can be corrected", async () => {
  const fresh = await ask("POST", "projects", "", { name: "Till bench", framework: "frappe", rootPath: "/till", benchPath: "/till", frappeApp: "Till", description: " Words.\n" });
  assert.deepEqual([fresh.status, fresh.body.frappeApp, fresh.body.benchPath, fresh.body.description], [201, "Till", "/till", " Words.\n"], fresh.error);
  const id = fresh.body.id as string, app = (frappeApp: string) => ask("PATCH", "projects/[id]", id, { frappeApp }).then((r) => r.status);
  assert.equal(await app("Till_app"), 200, "no computer has said which apps there are");
  assert.equal(await app("till-shop"), 200, "`phd link` sends the name of the folder, also one that Frappe would not give");
  assert.equal(await app("Till"), 200);
  await saveFacet(id, "frappe", { deviceId: "d1", deviceName: "Laptop", data: { bench: "/till", sites: [], apps: [{ name: "till" }] } });
  assert.deepEqual([await app("Till"), await app("till"), await app("Till"), await app("new_app")], [200, 200, 400, 200], "what is stored may be sent again");
});

test("what a new project is asked to hold is stored, whatever it is built on", async () => {
  const made = await ask("POST", "projects", "", { name: "Plain", framework: "nextjs", benchPath: "/bench", frappeApp: "shop" });
  assert.deepEqual([made.status, made.body.benchPath, made.body.frappeApp], [201, "/bench", "shop"], made.error);
});

test("a card goes where it was sent, in each of the ways that name a place", async () => {
  const add = async (body: object) => { const r = await ask("POST", "cards", "", { title: "New", ...body }); return [r.status, r.error || (r.body.columnId as string)]; };
  const lanes = await store.listColumns(at.board), todo = lanes.find((l) => /to do/i.test(l.title))!, testing = lanes.find((l) => /testing/i.test(l.title))!;
  assert.deepEqual(await add({ columnId: at.other, app: "shop" }), [201, at.other], "the button of a lane");
  assert.deepEqual(await add({ columnId: at.other, boardId: at.board, projectId: at.bench }), [201, at.other], "all of them, and they agree");
  assert.deepEqual(await add({ projectId: at.bench, app: "shop" }), [201, todo.id], "`phd_add_card`");
  assert.deepEqual(await add({ projectId: at.bench, lane: "testing" }), [201, testing.id]);
  assert.deepEqual(await add({ boardId: at.board, lane: "Testing", app: "shop" }), [201, testing.id], "a board and the title of a lane are one place");
  assert.deepEqual(await add({ projectId: at.bench, boardId: at.board }), [201, todo.id]);
  assert.deepEqual(await add({ columnId: "no-such-lane", app: "shop" }), [404, "That lane no longer exists. Open the board again."]);
  assert.deepEqual(await add({ boardId: "no-such-board" }), [404, "There is no such board. Nothing was saved."]);
  const card = (await store.createCard({ columnId: at.lane, title: "Checked" })).id, say = async (body: object) => (await ask("POST", "cards/[id]/feedback", card, { note: "Words", ...body })).status;
  assert.deepEqual([await say({ rework: false }), await say({}), await say({ rework: true, toColumnId: at.other })], [201, 201, 201]);
  assert.equal((await store.getCard(card))!.columnId, at.other);
});

test("a picture that is not there, or is another project's, is neither a logo nor an icon", async () => {
  const was = await everything(), NOT_HERE = [404, "That picture is not in this project. Nothing was saved."];
  for (const assetId of ["no-such-picture", at.foreign]) {
    assert.deepEqual(await ask("POST", "projects/[id]/logo", at.bench, { assetId }).then((r) => [r.status, r.error]), NOT_HERE);
    assert.deepEqual(await ask("POST", "projects/[id]/icons", at.bench, { scope: "module", key: "till", assetId }).then((r) => [r.status, r.error]), NOT_HERE);
  }
  assert.equal(await everything(), was);
  const logo = async (assetId: string | null) => [(await ask("POST", "projects/[id]/logo", at.bench, { assetId })).status, (await store.getProject(at.bench))!.logoAssetId];
  assert.deepEqual([await logo(at.logo), await logo(null), await logo(at.logo), await logo("")], [[200, at.logo], [200, null], [200, at.logo], [200, null]]);
  assert.equal((await ask("POST", "projects/[id]/icons", at.bench, { scope: "module", key: "till", assetId: at.logo })).status, 201);
});

test("a long plan is stored whole, and an empty page holds an empty text", async () => {
  const plan = await ask("POST", "projects/[id]/roadmap", at.bench, { title: "Later", detail: "x".repeat(100_000), status: "" });
  assert.deepEqual([plan.status, (plan.body.detail as string).length, plan.body.status], [201, 100_000, "planned"], plan.error);
  for (const words of [{ content: null }, {}]) {
    const page = await ask("POST", "projects/[id]/docs", at.bench, { kind: "dev", title: "An empty page", ...words });
    assert.deepEqual([page.status, page.body.content, (await store.getDoc(page.body.id as string))!.content], [201, "", ""], page.error);
  }
});

test("an empty note without a move is nothing to lose", async () => {
  const card = await store.createCard({ columnId: (await store.listColumns(at.board))[0].id, title: "Till" });
  assert.deepEqual((await ask("PATCH", "cards/[id]", card.id, { title: "Till is slow", note: "" })).status, 200);
});

test("what is deleted twice is deleted, and what never was there is not found", async () => {
  const lane = (await store.listColumns(at.board))[0].id, p = { projectId: at.bench };
  const one: Array<[route: string, thing: string, make: () => Promise<{ id: string }>, again?: number]> = [
    ["cards", "card", () => store.createCard({ columnId: lane, title: "Twice" })],
    ["notes", "note", () => store.createNote({ ...p, title: "Twice", content: "Words", format: "md" })],
    ["sop", "step", () => store.addSopStep({ ...p, text: "Twice" })],
    ["memory", "memory entry", () => store.addMemory({ ...p, content: "Twice", author: "ai" })],
    ["roadmap", "roadmap item", () => store.addRoadmapItem({ ...p, title: "Twice", status: "planned" })],
    ["connections", "connection", () => store.addAppConnection({ ...p, appRef: "shop", connectedId: at.site, connectedApp: "twice", role: null, note: null })],
    ["columns", "lane", () => store.createColumn({ boardId: at.board, title: "Twice" })],
    // For good. The page of the Bin says then that it was restored or deleted meanwhile, as after Restore.
    ["trash", "entry in the Bin", async () => { const { id } = await store.createCard({ columnId: lane, title: "Once" }); await store.deleteCard(id); return (await store.listTrash()).find((e) => e.entityId === id)!; }, 404],
    ["boards", "board", () => store.createBoard({ title: "Twice" })],
    ["projects", "project", () => store.createProject({ name: "Twice", slug: "twice" })],
    ["assets", "file", () => store.upsertAsset({ ...p, folder: "icons", name: "twice.png", key: "assets/twice", contentType: "image/png", size: 1 })],
    ["drive", "file or folder", () => store.createDriveFolder({ parentId: null, name: "Twice", color: null, addedBy: "you" })],
    // A group does not go to the Bin, and no page deletes one. A page of the documentation answered 404 before, and its tab takes that as done.
    ["groups", "group", () => store.createGroup({ name: "Twice" }), 404],
    ["docs", "page", () => store.createDoc({ ...p, kind: "dev", title: "Twice", content: "Words", appRef: null }), 404],
    ["abbreviations", "abbreviation", () => store.createAbbreviation({ key: "twice", value: "Words" }), 404],
    ["cheatsheets", "cheatsheet", () => store.setCheatsheet({ ...p, library: "twice", content: "Words", version: null }), 404],
    ["icons", "icon", () => store.setIconConfig({ ...p, scope: "module", key: "twice", assetId: at.logo }), 404],
  ];
  for (const [route, thing, make, again = 200] of one) {
    const was = await everything(), remove = (id: string) => ask("DELETE", `${route}/[id]`, id, undefined).then((r) => [r.status, r.error]);
    // `card1` is how a person writes it. The answer was "ok", and the card was still there.
    for (const id of ["no-such-id", "card1", "__x__"]) assert.deepEqual(await remove(id), [404, `There is no such ${thing}. Nothing was deleted.`], `${route} ${id}`);
    assert.equal(await everything(), was, route);
    const { id } = await make();
    assert.deepEqual([(await remove(id))[0], (await remove(id))[0]], [200, again], route);
  }
});

test('a board for the project "" has no project: it was stored with "" in place of none', async () => {
  const r = await ask("POST", "boards", "", { title: "Loose", projectId: "" });
  assert.deepEqual([r.status, r.body.projectId], [201, null], r.error);
  assert.equal((await store.getBoard(String(r.body.id)))?.projectId, null);
});

test("a lane, a library and an icon are found by their names with blanks around them, and get no second one", async () => {
  const lane = await store.createColumn({ boardId: at.board, title: " Review " });
  const card = await ask("POST", "cards", "", { projectId: at.bench, lane: "review", title: "Look" });
  assert.deepEqual([card.status, card.body.columnId], [201, lane.id], card.error);
  for (const library of ["frappe", " frappe "]) assert.equal((await ask("POST", "projects/[id]/cheatsheets", at.bench, { library, content: `Words of "${library}"` })).status, 201);
  assert.deepEqual((await store.listCheatsheets(at.bench)).filter((c) => c.library.trim() === "frappe").map((c) => [c.library, c.content]), [["frappe", 'Words of " frappe "']]);
  for (const key of ["stock", " stock "]) assert.equal((await ask("POST", "projects/[id]/icons", at.bench, { scope: "module", key, assetId: at.logo })).status, 201);
  assert.deepEqual((await store.listIconConfig(at.bench)).filter((i) => i.key.trim() === "stock").map((i) => i.key), ["stock"]);
});

test("a version, a session, a folder, a skill and a colour are stored without the blanks around them", async () => {
  const of = (route: string, body: object) => ask("POST", route, at.bench, body), said = async (route: string, body: object, field: string) => { const r = await of(route, body); assert.equal(r.status, 201, `${route}: ${r.error}`); return r.body[field]; };
  assert.equal(await said("projects/[id]/log", { action: "Did it", sessionId: " 6f305d00 " }, "sessionId"), "6f305d00");
  assert.equal(await said("projects/[id]/log", { action: "Did it", sessionId: "  " }, "sessionId"), null);
  assert.equal(await said("projects/[id]/cheatsheets", { library: "vue", content: "Words", version: " 3.5 " }, "version"), "3.5");
  const step = await of("projects/[id]/sop", { text: "Test it", dirRef: " src/till ", skillRef: " till-rules " });
  assert.deepEqual([step.body.dirRef, step.body.skillRef], ["src/till", "till-rules"], step.error);
  const now = await ask("PATCH", "sop/[id]", String(step.body.id), { dirRef: " src ", skillRef: "  " });
  assert.deepEqual([now.body.dirRef, now.body.skillRef], ["src", null], now.error);
  assert.equal(await said("columns", { boardId: at.board, title: "Colours", color: " #2f6fed " }, "color"), "#2f6fed");
});
