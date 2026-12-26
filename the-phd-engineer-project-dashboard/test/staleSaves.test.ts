import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  What a save of a note or a page answers when somebody saved the same thing meanwhile (#card1372). The card's
  own fields are tested in storeSuite.ts and readCost.test.ts.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const note = await import("../src/app/api/notes/[id]/route");
const page = await import("../src/app/api/docs/[id]/route");
after(() => resetStores());

type Route = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const saver = (route: Route, id: string) => async (body: object) => {
  const res = await route(new Request("http://localhost/api/x", { method: "PATCH", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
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
