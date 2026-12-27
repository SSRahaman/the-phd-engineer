import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  What a save of a note, a page or another longer text answers when somebody saved the same thing meanwhile
  (#card1372). The card's own fields are tested in storeSuite.ts and readCost.test.ts.
*/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phd-stale-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const note = await import("../src/app/api/notes/[id]/route");
const page = await import("../src/app/api/docs/[id]/route");
const template = await import("../src/app/api/projects/[id]/template/route");
const project = await import("../src/app/api/projects/[id]/route");
after(async () => { await resetStores(); fs.rmSync(dir, { recursive: true, force: true }); });

type Route = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const saver = (route: Route, id: string, method = "PATCH") => async (body: object) => {
  const res = await route(new Request("http://localhost/api/x", { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() };
};

for (const [what, make] of [
  ["note", async () => {
    const store = await getStore();
    const made = await store.createNote({ projectId: (await store.createProject({ name: "Orbit", slug: "orbit" })).id, title: "Plan", content: "first", format: "md" });
    return { made, save: saver(note.PATCH, made.id), present: async () => (await store.findNote(made.id))! };
  }],
  ["page", async () => {
    const store = await getStore();
    const made = await store.createDoc({ projectId: (await store.createProject({ name: "Comet", slug: "comet" })).id, kind: "dev", title: "Plan", content: "first" });
    return { made, save: saver(page.PATCH, made.id), present: async () => (await store.getDoc(made.id))! };
  }],
] as const) {
  test(`a ${what} is not replaced by a save that began from an older one, and the same save again is no conflict`, async () => {
    const { made, save, present } = await make();
    const base = made.updatedAt, mine = { title: "Plan", content: "mine", base };
    assert.equal((await save(mine)).status, 200);
    const again = await save(mine);
    assert.deepEqual([again.status, again.body.content], [200, "mine"], "the answer to the first one was lost on the way");
    assert.equal(again.body.updatedAt, (await present()).updatedAt, "the next save starts from this one");
    const late = await save({ title: "Plan", content: "of somebody else", base });
    assert.equal(late.status, 409);
    assert.match(late.body.error, /has changed. Keep your/);
    assert.equal((await present()).content, "mine");
    assert.equal((await save({ content: "from a tab that names no version" })).status, 200);
  });
}

test("the repository of a project can be changed when the stored address holds more than the form was served", async () => {
  // Stored before the routes took a token out of an address. Every save of it was a conflict with nobody.
  const store = await getStore(), { id } = await store.createProject({ name: "Quasar", slug: "quasar", repoUrl: "https://ada:made-up@example.com/a/b" });
  const served = await (await project.GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id }) })).json();
  assert.equal(served.repoUrl, "https://example.com/a/b");
  const save = saver(project.PATCH, id);
  assert.equal((await save({ repoUrl: "https://example.com/a/late", was: { repoUrl: "https://example.com/a/older" } })).status, 409);
  assert.equal((await save({ repoUrl: "https://example.com/a/c", was: { repoUrl: served.repoUrl } })).status, 200);
  assert.equal((await store.getProject(id))!.repoUrl, "https://example.com/a/c");
});

test("a part of the prompt is not replaced by a save that began from an older one", async () => {
  const { id } = await (await getStore()).createProject({ name: "Nova", slug: "nova" });
  const save = saver(template.PUT, id, "PUT");
  const read = async () => (await template.GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id }) })).json();
  const generated = await read();
  assert.deepEqual([generated.beforeSaved, generated.generated], ["", true], "the generated text is nobody's, so an edit of it begins from nothing");

  assert.equal((await save({ before: "mine", beforeWas: "" })).status, 200);
  assert.equal((await save({ before: "mine", beforeWas: "" })).status, 200, "the answer to the first one was lost on the way");
  const late = await save({ before: "of somebody else", beforeWas: "" });
  assert.equal(late.status, 409);
  assert.match(late.body.error, /has changed. Keep your/);
  assert.deepEqual([(await read()).before, (await read()).beforeSaved], ["mine", "mine"]);

  assert.equal((await save({ after: "the other part", afterWas: "" })).status, 200, "the parts are compared one by one");
  assert.deepEqual([(await read()).before, (await read()).after], ["mine", "the other part"]);
  assert.equal((await save({ before: "from a tab that names no text" })).status, 200);
  const back = await save({ before: "", beforeWas: "from a tab that names no text" });
  assert.deepEqual([back.body.before, back.body.beforeSaved], [generated.before, ""], "saved empty, it is the generated text again");
});

/*
  The other longer texts. Each save names the text it began from (`was`), and `there` reads what is stored.
*/
type Save = (text: string, was?: string) => Promise<{ status: number; body: { error?: string } }>;
const others: [string, () => Promise<{ first: string; save: Save; there: () => Promise<string> }>][] = [
  ["notes of a product", async () => {
    const { PUT, GET } = await import("../src/app/api/resources/[code]/route");
    const ctx = { params: Promise.resolve({ code: "gcp:cloud_run" }) }, url = "http://localhost/api/resources/gcp:cloud_run";
    const there = async () => ((await (await GET(new Request(url), ctx)).json()) as { markdown: string }).markdown;
    return { first: await there(), there, save: (markdown, was) => saver((req) => PUT(req, ctx), "", "PUT")({ markdown, was }) };
  }],
  ["cheatsheet", async () => {
    const { POST, GET } = await import("../src/app/api/projects/[id]/cheatsheets/route");
    const { id } = await (await getStore()).createProject({ name: "Sheets", slug: "sheets" });
    const there = async () => ((await (await GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id }) })).json()) as { content: string }[])[0]?.content ?? "";
    return { first: "", there, save: (content, was) => saver(POST, id, "POST")({ library: "left-pad", content, was }) };
  }],
  ["markdown file in the Drive", async () => {
    const { POST } = await import("../src/app/api/drive/doc/route");
    const { GET } = await import("../src/app/api/drive/[id]/route");
    const save = saver((req) => POST(req), "", "POST"), made = await save({ name: "plan.md", content: "# Plan" });
    const there = async () => ((await (await GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id: made.body.id }) })).json()) as { content: string }).content;
    return { first: "# Plan", there, save: (content, was) => save({ id: made.body.id, name: "plan.md", content, was }) };
  }],
  ["description of a project", async () => {
    const { id } = await (await getStore()).createProject({ name: "Form", slug: "form" });
    await (await getStore()).updateProject(id, { description: "The first words" });
    const there = async () => (await (await getStore()).getProject(id))!.description ?? "";
    return { first: "The first words", there, save: (description, was) => saver(project.PATCH, id)({ description, ...(was === undefined ? {} : { was: { description: was } }) }) };
  }],
];
for (const [what, make] of others) {
  test(`the ${what}: not replaced by a save that began from an older text`, async () => {
    const { first, save, there } = await make();
    assert.ok((await save("mine", first)).status < 300);
    assert.ok((await save("mine", first)).status < 300, "the answer was lost and the same words came again");
    const late = await save("of another tab", first);
    assert.equal(late.status, 409);
    assert.match(late.body.error ?? "", /changed/);
    assert.equal(await there(), "mine");
    assert.ok((await save("both", "mine")).status < 300);
    assert.ok((await save("from Claude or an older tab, which name no text")).status < 300);
    assert.equal(await there(), "from Claude or an older tab, which name no text");
  });
}
