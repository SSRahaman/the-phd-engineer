import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/*
  What is stored of a note that is created (app/api/projects/[id]/notes). A save over a newer one is in
  staleSaves.test.ts.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { noteTitle } = await import("../src/lib/noteDoc");
const { POST } = await import("../src/app/api/projects/[id]/notes/route");
const { PATCH } = await import("../src/app/api/notes/[id]/route");
const { GET: DOCX } = await import("../src/app/api/notes/[id]/docx/route");
const { listZip, readZipEntry } = await import("../src/lib/skills/zip"), { inflateRaw } = await import("../src/lib/skills/zipNode");
after(() => resetStores());

const project = await (await getStore()).createProject({ name: "Orbit", slug: "orbit" });
type Route = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const send = async (route: Route, method: string, id: string, body: object) => {
  const res = await route(new Request("http://localhost/api/x", { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() };
};
const DOC = { tabs: [
  { id: "t1", title: "Plan", pages: [{ id: "p1", html: "<p>First</p>" }, { id: "p2", html: "", heading: "Index", index: ["p1"] }] },
  { id: "t2", title: "Costs", pages: [{ id: "p3", html: '<p>Second <script>alert(1)</script></p>' }] },
] };

test("a document is created with its tabs, pages, header and footer in one request (#card1372)", async () => {
  const { status, body } = await send(POST, "POST", project.id, { title: "Meeting", format: "doc", content: "<p>First</p>", doc: DOC, header: "Example", footer: "Page", pageNumbers: true, tags: ["plan"] });
  assert.equal(status, 201);
  const kept = await (await getStore()).findNote(body.id);
  assert.deepEqual(kept!.doc!.tabs.map((t) => [t.title, t.pages.map((p) => p.id)]), [["Plan", ["p1", "p2"]], ["Costs", ["p3"]]]);
  assert.deepEqual([kept!.doc!.tabs[0].pages[1].index, kept!.header, kept!.footer, kept!.pageNumbers, kept!.tags], [["p1"], "Example", "Page", true, ["plan"]]);
  assert.equal(kept!.doc!.tabs[1].pages[0].html, "<p>Second </p>", "and what is stored is safe to show");
});

test("a tab of the release before still creates one in two steps, and a markdown note keeps its source", async () => {
  const first = await send(POST, "POST", project.id, { title: "Older tab", format: "doc", content: "<p>First</p>" });
  assert.equal(first.body.doc.tabs[0].pages[0].html, "<p>First</p>");
  const second = await send(PATCH, "PATCH", first.body.id, { doc: DOC, header: "Example", footer: "", pageNumbers: false });
  assert.deepEqual([second.status, second.body.doc.tabs.length, second.body.header], [200, 2, "Example"]);
  const md = await send(POST, "POST", project.id, { title: "Types", format: "md", content: "Vec<u8> and <https://example.com>", doc: DOC });
  assert.deepEqual([md.body.content, md.body.doc], ["Vec<u8> and <https://example.com>", null]);
  assert.equal((await send(PATCH, "PATCH", md.body.id, { content: "Box<u8>" })).body.content, "Box<u8>");
});

test("a note sent without a text is stored with an empty one, as by the release before", async () => {
  for (const format of ["md", "doc"]) {
    const { status, body } = await send(POST, "POST", project.id, { title: "Only a title", format, content: null, header: null, footer: null });
    assert.deepEqual([status, body.title, body.content], [201, "Only a title", ""], format);
    const kept = await send(PATCH, "PATCH", body.id, { content: null, title: null, tags: ["x"] });
    assert.deepEqual([kept.status, kept.body.title, kept.body.content, kept.body.tags], [200, "Only a title", "", ["x"]], format);
  }
});

test("a note whose title was emptied is called Untitled in the list, on its buttons too (#card1720)", async () => {
  for (const [title, shown] of [["", "Untitled"], [" \n ", "Untitled"], [undefined, "Untitled"], ["Plan", "Plan"]]) assert.equal(noteTitle(title), shown);
  const { body } = await send(POST, "POST", project.id, { title: "Plan", content: "Words", format: "md" });
  assert.equal(noteTitle((await send(PATCH, "PATCH", body.id, { title: "" })).body.title), "Untitled", "an editor saves an emptied title");
  const rows = readFileSync(new URL("../src/components/NotesTab.tsx", import.meta.url), "utf8").split('<ul className="list card">')[1].split("</ul>")[0];
  assert.match(rows, /const title = noteTitle\(n\.title\);/);
  assert.doesNotMatch(rows.replace("noteTitle(n.title)", ""), /n\.title/, "the row, Download, Pin and Delete say the same");
});

test("a long document is stored whole, and a refusal names the tab and the page (#card1796)", async () => {
  const page = (id: string, letter: string, n = 150_000) => ({ id, html: `<h2>Part ${letter}</h2><p>${letter.repeat(n)}</p>` });
  const long = { tabs: [{ id: "t1", title: "Plan", pages: [page("p1", "a"), page("p2", "b")] }, { id: "t2", title: "Costs", pages: [page("p3", "c")] }] };
  const made = await send(POST, "POST", project.id, { title: "Long", format: "doc", content: "what a page says of it", doc: long });
  assert.equal(made.status, 201);
  const kept = await (await getStore()).findNote(made.body.id);
  assert.deepEqual(kept!.doc!.tabs.map((t) => t.pages.map((p) => p.html)), long.tabs.map((t) => t.pages.map((p) => p.html)));
  assert.ok(kept!.content.startsWith("<h2>Part a</h2><p>aaa"), "the search reads what the document holds, whatever was sent as its content");
  const refused = async (doc: object) => { const r = await send(PATCH, "PATCH", made.body.id, { title: "Other", doc }); return [r.status, r.body.error]; };
  assert.deepEqual(await refused({ tabs: [long.tabs[0], { ...long.tabs[1], pages: [page("p3", "c"), page("p4", "d", 200_000)] }] }),
    [413, 'The page "Part d" in the tab "Costs" is too long: 200,022 characters, and 200,000 is the most. Nothing was saved.']);
  assert.deepEqual(await refused({ tabs: [{ ...long.tabs[0], pages: [{ id: "p1", html: "", heading: "h".repeat(201) }] }] }),
    [413, 'The heading of page 1 in the tab "Plan" is too long: 201 characters, and 200 is the most. Nothing was saved.']);
  assert.deepEqual(await refused({ tabs: Array.from({ length: 21 }, (_, i) => ({ id: `t${i}`, title: `Tab ${i}`, pages: [] })) }), [413, "These are 21 tabs, and 20 is the most. Nothing was saved."]);
  for (const doc of [{ pages: [] }, [], "<p>First</p>", { tabs: "one" }])
    assert.deepEqual(await refused(doc as object), [400, "doc must be { tabs: [{ title, pages: [{ html }] }] }. Nothing was saved."]);
  assert.deepEqual([(await (await getStore()).findNote(made.body.id))!.title], ["Long"]);
  const odd = await send(POST, "POST", project.id, { title: "Odd", format: "html", content: "x" });
  assert.deepEqual([odd.status, odd.body.error], [400, 'format must be "doc" or "md". Nothing was saved.']);
});

test("words in angle brackets stay in a header, a footer and a heading, and reach the Word file (#card1796)", async () => {
  const doc = { tabs: [{ id: "t1", title: "Plan", pages: [{ id: "p1", html: "<p>First</p>", heading: "Vec<u8>  and\nmore" }, { id: "p2", html: "", index: ["p1"] }] }] };
  const { body } = await send(POST, "POST", project.id, { title: "Draft", format: "doc", doc, header: "Draft <confidential> for Ada & Bo", footer: "<script>alert(1)</script>" });
  const kept = (await (await getStore()).findNote(body.id))!;
  assert.deepEqual([kept.header, kept.footer, kept.doc!.tabs[0].pages[0].heading], ["Draft <confidential> for Ada & Bo", "<script>alert(1)</script>", "Vec<u8> and more"]);
  assert.match(kept.content, /Vec&lt;u8&gt; and more/, "and the index of the document shows them as words");
  const zip = new Uint8Array(await (await DOCX(new Request("http://localhost/api/x"), { params: Promise.resolve({ id: body.id }) })).arrayBuffer());
  const file = listZip(zip, { maxEntries: 50 }).filter((e) => e.name.endsWith(".xml")).map((e) => Buffer.from(readZipEntry(zip, e, inflateRaw)).toString("utf8")).join("\n");
  assert.match(file, /Draft &lt;confidential&gt; for Ada &amp; Bo/);
  assert.match(file, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(file, /<script>/);
});
