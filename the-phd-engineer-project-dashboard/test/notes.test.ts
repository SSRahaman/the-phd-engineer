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
