import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  What a save of a note, a page or a part of the standing prompt answers when somebody saved the same thing
  meanwhile (#card1372). The card's own fields are tested in storeSuite.ts and readCost.test.ts.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const note = await import("../src/app/api/notes/[id]/route");
const page = await import("../src/app/api/docs/[id]/route");
const template = await import("../src/app/api/projects/[id]/template/route");
after(() => resetStores());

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
