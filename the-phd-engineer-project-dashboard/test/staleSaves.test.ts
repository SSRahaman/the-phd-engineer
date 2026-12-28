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
const { getObjectStore, getStore, resetStores } = await import("../src/lib/store");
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

for (const [what, load, present] of [
  ["page", async () => (await import("../src/app/api/projects/[id]/docs/route")).POST, async (id: string) => (await (await getStore()).listDocs(id)).map((d) => [d.id, d.content])],
  ["note", async () => (await import("../src/app/api/projects/[id]/notes/route")).POST, async (id: string) => (await (await getStore()).listNotes(id)).map((d) => [d.id, d.content])],
] as const) {
  test(`a new ${what} that is saved twice is made once, and other words are not written over it`, async () => {
    const store = await getStore(), { id } = await store.createProject({ name: `Twice ${what}`, slug: `twice-${what}` }), other = await store.createProject({ name: `Other ${what}`, slug: `other-${what}` });
    const post = await load(), save = saver(post, id, "POST"), mine = { title: "Plan", content: "mine", id: `new-${"a1".repeat(12)}` };
    const both = await Promise.all([save(mine), save(mine)]);
    assert.deepEqual(both.map((r) => [r.status, r.body.id]).sort(), [[200, mine.id], [201, mine.id]]);
    const late = await save({ ...mine, content: "typed since" });
    assert.equal(late.status, 409);
    assert.match(late.body.error, /saved before.* Keep your text/);
    assert.equal((await saver(post, other.id, "POST")(mine)).status, 409, "an id of another project");
    assert.deepEqual(await present(id), [[mine.id, "mine"]]);
    assert.deepEqual(await present(other.id), []);
    const odd = await save({ ...mine, id: "file-of-somebody" });
    assert.deepEqual([odd.status, (await present(id)).length], [400, 1], "only an id of this form is taken, and no other one is made in its place");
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

test("a save of one part of the prompt keeps the text that was added to the other part long ago", async () => {
  const { id } = await (await getStore()).createProject({ name: "Vega", slug: "vega" });
  const save = saver(template.PUT, id, "PUT");
  await getObjectStore().put(`prompt-templates/${id}.json`, JSON.stringify({ beforeExtra: "Read the brief.", afterExtra: "Call the shop." }), "application/json");
  const { body } = await save({ before: "mine", beforeWas: "Read the brief." });
  assert.deepEqual([body.before, body.afterSaved], ["mine", "Call the shop."]);
  assert.match(body.after, /\n\nCall the shop\.$/);
  const both = (await save({ after: "ours", afterWas: "Call the shop." })).body;
  assert.deepEqual([both.before, both.after], ["mine", "ours"]);
  assert.equal((await save({ before: "" })).body.beforeSaved, "", "a part that is emptied does not go back to the old text");
});

test("a Drive file that was renamed or moved while somebody edited it is saved where it is now", async () => {
  const drive = await import("../src/app/api/drive/doc/route"), one = await import("../src/app/api/drive/[id]/route");
  const store = await getStore(), save = saver((req) => drive.POST(req), "", "POST");
  const words = async (id: string) => ((await (await one.GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id }) })).json()) as { content: string }).content;
  const { id } = (await save({ name: "plan.md", content: "# Plan" })).body, folder = await store.createDriveFolder({ parentId: null, name: "Archive" });
  await store.updateDriveNode(id, { name: "Plan (final).md", parentId: folder.id });
  const { body } = await save({ id, parentId: null, name: "plan.md", content: "# Plan\n\nMine", was: "# Plan" });
  assert.deepEqual([body.id, body.name, body.parentId], [id, "Plan (final).md", folder.id]);
  assert.equal(await words(id), "# Plan\n\nMine");
  assert.deepEqual((await store.listDrive(null)).filter((n) => n.kind === "file"), [], "no second file");

  // Another file with the same name in the same folder is not the one that is saved.
  const twin = (await save({ name: "twin.md", content: "the other one", parentId: folder.id })).body;
  await store.updateDriveNode(twin.id, { name: "Plan (final).md" });
  await save({ id, parentId: folder.id, name: "Plan (final).md", content: "again" });
  assert.deepEqual([await words(id), await words(twin.id)], ["again", "the other one"]);

  // Deleted meanwhile, with its folder: the words are saved as a file that can be seen.
  await store.deleteDriveNode(folder.id);
  const anew = (await save({ id, parentId: folder.id, name: "Plan (final).md", content: "last", was: "again" })).body;
  assert.deepEqual([anew.parentId, await words(anew.id)], [null, "last"]);
});

test("words for the Drive are never written over a file that somebody else made under the same name", async () => {
  const drive = await import("../src/app/api/drive/doc/route"), store = await getStore(), save = saver((req) => drive.POST(req), "", "POST");
  const words = async (id: string) => (await getObjectStore().get((await store.getDriveNode(id))!.objectKey!))!.toString("utf8");
  const mine = (await save({ name: "budget.md", content: "Mine" })).body;
  await store.deleteDriveNode(mine.id);
  const theirs = (await save({ name: "budget.md", content: "Theirs" })).body, edit = { id: mine.id, parentId: null, name: "budget.md", content: "Mine, continued", was: "Mine" };
  const saved = await save(edit), again = await save(edit);
  assert.deepEqual([saved.status, saved.body.name, await words(saved.body.id), await words(theirs.id)], [201, "budget 2.md", "Mine, continued", "Theirs"]);
  assert.equal(again.body.id, saved.body.id, "the answer was lost on the way, and the same words came again");

  const fresh = await save({ parentId: null, name: "budget", content: "# budget\n", was: "" });
  assert.equal(fresh.status, 409, "a new document is not that one");
  assert.match(fresh.body.error, /budget\.md.*already/);
  assert.equal(await words(theirs.id), "Theirs");
  assert.equal((await save({ parentId: null, name: "budget", content: "From Claude" })).body.id, theirs.id, "phd_add_drive_doc says that it replaces");
});

test("a Drive file that is longer than the editor holds loses nothing", async () => {
  const drive = await import("../src/app/api/drive/doc/route"), one = await import("../src/app/api/drive/[id]/route");
  const store = await getStore(), save = saver((req) => drive.POST(req), "", "POST"), long = `${"word ".repeat(100_001)}The end.`;
  const node = await store.upsertDriveFile({ key: "drive/long.md", parentId: null, name: "long.md", contentType: "text/markdown", size: long.length });
  await getObjectStore().put(node.objectKey!, long, "text/markdown");
  const served = await (await one.GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id: node.id }) })).json() as { content: string; cut?: boolean };
  assert.deepEqual([served.content.length, served.cut], [500_000, true], "the page is told, and offers no editor");
  const edit = await save({ id: node.id, name: "long.md", content: `${served.content}!`, was: served.content }), cut = await save({ id: node.id, name: "long.md", content: `!${served.content.slice(1)}`, was: served.content });
  for (const r of [edit, cut]) { assert.equal(r.status, 413); assert.match(r.body.error, /and 500,000 is the most/); }
  assert.equal((await getObjectStore().get(node.objectKey!))!.toString("utf8"), long);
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
  ["text of a group (#card1673)", async () => {
    const { GET, PATCH } = await import("../src/app/api/groups/[id]/route");
    const { id } = await (await getStore()).createGroup({ name: "Shop", description: "The first words" }), ctx = { params: Promise.resolve({ id }) };
    const there = async () => ((await (await GET(new Request("http://localhost/api/x"), ctx)).json()) as { description: string | null }).description ?? "";
    return { first: "The first words", there, save: (description, was) => saver(PATCH, id)({ description, ...(was === undefined ? {} : { was: { description: was } }) }) };
  }],
  ["note of a connection (#card1673)", async () => {
    const { PATCH } = await import("../src/app/api/connections/[id]/route"), store = await getStore();
    const [from, to] = [await store.createProject({ name: "Bench", slug: "bench" }), await store.createProject({ name: "Phone", slug: "phone" })];
    const { id } = await store.addAppConnection({ projectId: from.id, appRef: "shop", connectedId: to.id });
    const there = async () => (await store.listAppConnections(from.id))[0].note ?? "";
    return { first: "", there, save: (note, was) => saver(PATCH, id)({ role: "Phone app", note, ...(was === undefined ? {} : { was: { role: was ? "Phone app" : "", note: was } }) }) };
  }],
  ["tags of a file (#card1801)", async () => {
    const { PATCH } = await import("../src/app/api/assets/[id]/route"), store = await getStore();
    const { id: projectId } = await store.createProject({ name: "Pictures", slug: "pictures" });
    const { id } = await store.upsertAsset({ projectId, folder: "assets", name: "logo.png", key: "k1", contentType: "image/png", size: 1 });
    return { first: "", there: async () => (await store.getAsset(id))!.tags.join(), save: (tag, was) => saver(PATCH, id)({ tags: [tag], ...(was === undefined ? {} : { tagsWas: was ? [was] : [] }) }) };
  }],
  ["colours of a project (#card1801)", async () => {
    const { POST } = await import("../src/app/api/projects/[id]/palette/route"), store = await getStore();
    const { id } = await store.createProject({ name: "Colours", slug: "colours" }), one = (name: string) => [{ name: name.slice(0, 40), color: "#2f6fed" }];
    return { first: "", there: async () => (await store.getProject(id))!.palette[0]?.name ?? "", save: (name, was) => saver(POST, id, "POST")({ palette: one(name), ...(was === undefined ? {} : { was: was ? one(was) : [] }) }) };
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
    assert.ok((await save("from an older tab, which names nothing")).status < 300);
    assert.equal(await there(), "from an older tab, which names nothing");
  });
}
