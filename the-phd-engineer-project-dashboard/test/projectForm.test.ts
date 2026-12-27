import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RowOp } from "../src/lib/store/rows";

/*
  An old form of a project cannot replace newer words of the same field (#card1562).

  >>> WHY: the form sends only the fields that were changed. When Claude had changed the same field meanwhile,
  Claude's words were gone: not in the answer, not in the log and not in the Bin.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-form-"));
Object.assign(process.env, { PHD_DB_BACKEND: "memory", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: dir, PHD_SECRET: "test-secret-for-the-form", PHD_MODE: "local" });
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_AUTH;

const { readsOf } = await import("./readMeter");
const { getStore, resetStores } = await import("../src/lib/store");
const { MemoryRows } = await import("../src/lib/store/memoryRows");
const { PATCH } = await import("../src/app/api/projects/[id]/route");
after(() => { mock.restoreAll(); resetStores(); rmSync(dir, { recursive: true, force: true }); });

const store = await getStore();
let n = 0;
/** A project, and a way to save its form. */
async function opened() {
  const name = `Shop ${++n}`, { id } = await store.createProject({ name, slug: name.toLowerCase().replace(" ", "-") });
  await store.updateProject(id, { description: "A shop.", setupGuide: "npm ci" });
  const save = async (body: object) => {
    const res = await PATCH(new Request(`http://localhost/api/projects/${id}`, { method: "PATCH", headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    return { status: res.status, body: await res.json() };
  };
  return { id, name, save, there: async () => (await store.getProject(id))! };
}
const was = { description: "A shop." };

test("the same field changed meanwhile: nothing is saved, and the answer brings the newer words", async () => {
  const { id, save, there } = await opened();
  await store.updateProject(id, { description: "A shop for tea, said by Claude." });
  const late = await save({ description: "A shop for coffee.", homepage: "https://example.com", was: { ...was, homepage: "" } });
  assert.equal(late.status, 409);
  assert.deepEqual([late.body.code, late.body.now], ["changed", { description: "A shop for tea, said by Claude." }]);
  assert.match(late.body.error, /^Someone changed this project after you began\./);
  const p = await there();
  assert.deepEqual([p.description, p.homepage], ["A shop for tea, said by Claude.", null], "not a part of it either");
  // The person has read the newer words and keeps theirs.
  assert.equal((await save({ description: "A shop for coffee.", was: late.body.now })).status, 200);
  assert.equal((await there()).description, "A shop for coffee.");
});

test("another field changed meanwhile, the same save sent twice and an older tab are served", async () => {
  const { id, save, there } = await opened();
  await store.updateProject(id, { setupGuide: "npm ci, then npm run dev" });
  const mine = { description: "A shop for coffee.", was };
  assert.equal((await save(mine)).status, 200);
  assert.equal((await save(mine)).status, 200, "the answer to the first one was lost on the way");
  assert.equal((await save({ setupGuide: "" })).status, 200, "a tab of the release before says nothing of what it saw");
  const p = await there();
  assert.deepEqual([p.description, p.setupGuide], ["A shop for coffee.", null]);
  assert.equal((await save({ setupGuide: "yarn", was: { setupGuide: "" } })).status, 200, "it was empty when the form was opened, and still is");
});

test("a save looks at the project once, and the store once more as it writes", async () => {
  const { save } = await opened();
  // The file tree and the code graph are part of the project, so each look at it can be 2 MB. Only the memory store counts.
  const { projects = 0 } = (await readsOf(() => save({ description: "A shop for coffee.", was }))).by;
  assert.ok(projects <= 2, `${projects} looks`);
});

test("a name that is taken is told apart from a field that was changed", async () => {
  const one = await opened(), two = await opened();
  const res = await two.save({ name: one.name, was: { name: two.name } });
  assert.equal(res.status, 409);
  assert.notEqual(res.body.code, "changed");
});

test("an address that was stored with a token can be changed, and the token never comes out", async () => {
  const { id, save, there } = await opened();
  await store.updateProject(id, { repoUrl: "https://me:hidden-token@example.com/shop.git" });
  const shown = "https://example.com/shop.git";
  const late = await save({ repoUrl: "https://example.com/new.git", was: { repoUrl: "https://example.com/older.git" } });
  assert.deepEqual([late.status, late.body.now], [409, { repoUrl: shown }]);
  assert.equal((await save({ repoUrl: "https://example.com/new.git", was: { repoUrl: shown } })).status, 200, "nobody changed what the form showed");
  assert.equal((await there()).repoUrl, "https://example.com/new.git");
});

/** Runs `f` once, in the moment before the next change of a project is written. */
function justBeforeWrite(f: () => Promise<unknown>) {
  const real = MemoryRows.prototype.write;
  const held = mock.method(MemoryRows.prototype, "write", async function (this: InstanceType<typeof MemoryRows>, ops: RowOp[]) {
    if (ops.some((op) => op.op === "update" && op.table === "projects")) {
      held.mock.restore();
      await f();
    }
    return real.call(this, ops);
  });
}

test("words that arrive between the look and the write are not lost either", async () => {
  const { id, save, there } = await opened();
  justBeforeWrite(() => store.updateProject(id, { description: "Claude was faster." }));
  const late = await save({ description: "A shop for coffee.", was });
  if (process.env.PHD_TEST_DB_BACKEND) return mock.restoreAll();   // the moment can only be held on the memory store
  assert.deepEqual([late.status, late.body.now], [409, { description: "Claude was faster." }]);
  assert.equal((await there()).description, "Claude was faster.");
});

test("a computer that sends its index in that moment does not stop the save", async () => {
  const { id, save, there } = await opened();
  const index = { sizeBytes: 1, fileCount: 7, techStack: [], dirTree: { name: "root", path: "", size: 1, files: 7, children: [] }, features: [], libraries: [], docs: { files: [], undocumentedDirs: [] }, depGraph: { nodes: [], edges: [], sourceFiles: 0, parsedAt: "" } };
  justBeforeWrite(async () => { await new Promise((r) => setTimeout(r, 5)); await store.saveProjectIndex(id, index); });
  assert.equal((await save({ description: "A shop for coffee.", was })).status, 200);
  mock.restoreAll();
  assert.equal((await there()).description, "A shop for coffee.");
});
