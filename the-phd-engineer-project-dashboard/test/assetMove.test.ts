import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RowDriver, RowOp } from "../src/lib/store/rows";

/*
  A file that is moved to another folder is never lost (#card1566).

  >>> WHY through the route, with real files on disk: the move stored a new copy, deleted the old one and wrote
  down the new place last. When that last step failed, or somebody deleted or moved the asset in that moment, the
  row or the entry in the Bin named a file that was gone.
*/
const dir = mkdtempSync(path.join(tmpdir(), "phd-asset-move-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
delete process.env.PHD_GCS_BUCKET;
const { getStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { rowsInUse } = await import("./rowsInUse");
const upload = await import("../src/app/api/projects/[id]/assets/route");
const assets = await import("../src/app/api/assets/[id]/route");
const folders = await import("../src/app/api/projects/[id]/folders/route");
after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const headers = { "sec-fetch-site": "same-origin" };
const store = await getStore();
const projectId = (await store.createProject({ name: "Atlas", slug: "atlas" })).id;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const put = async (folder: string, name: string, bytes: string): Promise<string> => {
  const res = await upload.POST(new Request(`http://localhost/api/projects/${projectId}/assets?folder=${folder}&name=${name}`, { method: "POST", headers, body: bytes }), ctx(projectId));
  assert.equal(res.status, 201);
  return ((await res.json()) as { id: string }).id;
};
const move = (id: string, folder: string) =>
  assets.PATCH(new Request(`http://localhost/api/assets/${id}`, { method: "PATCH", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ folder }) }), ctx(id));
/** What a person sees who opens the file. */
const seen = async (id: string) => { const res = await assets.GET(new Request("http://localhost/x"), ctx(id)); return res.ok ? res.text() : res.status; };
const files = async () => (await getObjectStore().list(`assets/${projectId}/`)).map((o) => o.key.split("/").slice(2).join("/"));

/** Run `change`, with `other` right before (or after) its first write of a row, or right before it looks whether the place is free. */
async function around<T>(when: "find" | "write" | "after", other: (this: RowDriver) => Promise<unknown>, change: () => Promise<T>): Promise<T> {
  const rows = rowsInUse(), { find, write } = rows, back = () => Object.assign(rows, { find, write });
  if (when === "find") rows.find = async function (...args) { back(); await other.call(this); return find.apply(this, args); };
  else rows.write = async function (ops: RowOp[]) {
    back();
    if (when === "write") await other.call(this);
    await write.call(this, ops);
    if (when === "after") await other.call(this);
  };
  try { return await change(); } finally { back(); }
}
const breaks = async () => { throw new Error("the connection to the database broke"); };

test("a moved file opens from its new folder, and no copy stays behind", async () => {
  const id = await put("assets", "a.txt", "a");
  assert.equal((await move(id, "icons")).status, 200);
  assert.deepEqual([(await store.getAsset(id))?.folder, await seen(id), await files()], ["icons", "a", ["icons/a.txt"]]);
  await store.deleteAsset(id);
});

test("a move whose last step fails leaves the file where it was", async () => {
  const id = await put("assets", "b.txt", "b"), before = await files();
  await assert.rejects(around("write", breaks, () => move(id, "icons")));
  assert.deepEqual([(await store.getAsset(id))?.folder, await seen(id), await files()], ["assets", "b", before]);
});

test("a move that is stored, but whose answer gets lost, keeps the file where the asset is now", async () => {
  const id = await put("assets", "c.txt", "c");
  await around("after", breaks, () => move(id, "icons")).catch(() => {});
  assert.deepEqual([(await store.getAsset(id))?.folder, await seen(id)], ["icons", "c"]);
});

test("an asset deleted while it is moved comes back from the Bin with its file", async () => {
  const id = await put("assets", "d.txt", "d"), before = await files();
  const res = await around("write", () => store.deleteAsset(id), () => move(id, "icons"));
  assert.equal(res.status, 404);
  assert.deepEqual(await files(), before, "no copy is left where nothing points to it");
  await store.restoreTrash((await store.listTrash()).find((t) => t.entityId === id)!.id);
  assert.equal(await seen(id), "d");
});

for (const [name, when, first, second] of [
  ["e.txt", "find", "icons", "live-codebase"], ["f.txt", "find", "icons", "icons"],
  ["g.txt", "write", "icons", "live-codebase"], ["h.txt", "write", "icons", "icons"],
] as const) {
  test(`two people move one file, to ${first} and to ${second}, the first before the second one's ${when}: it is where the asset says, once`, async () => {
    const id = await put("assets", name, "both");
    const late = await around(when, async () => assert.equal((await move(id, first)).status, 200), () => move(id, second));
    assert.equal(late.status, 409);
    assert.deepEqual([(await store.getAsset(id))?.folder, await seen(id)], [first, "both"]);
    assert.deepEqual((await files()).filter((f) => f.endsWith(name)), [`${first}/${name}`]);
  });
}

test("a file is not moved over another one with the same name", async () => {
  const mine = await put("assets", "logo.txt", "mine"), other = await put("icons", "logo.txt", "other");
  const res = await move(mine, "icons");
  assert.equal(res.status, 409);
  assert.match(((await res.json()) as { error: string }).error, /logo\.txt/);
  assert.deepEqual([await seen(mine), await seen(other)], ["mine", "other"]);
});

for (const [name, what, other, change] of [
  ["j", "a new version is uploaded while the file is moved", put, move], ["k", "the file is moved while a new version is uploaded", move, put],
] as const) for (const when of ["find", "write", "after"] as const) {
  test(`${what} (${when}): the new version is there, and no asset is without its file`, async () => {
    const file = `${name}-${when}.txt`, id = await put("assets", file, "old");
    const act = (does: typeof put | typeof move) => (does === move ? move(id, "icons") : put("assets", file, "new"));
    await around(when, () => act(other), () => act(change) as Promise<unknown>);
    const texts = await Promise.all((await store.listAssets(projectId)).filter((a) => a.name === file).map((a) => seen(a.id)));
    assert.ok(texts.includes("new") && !texts.includes(404), String(texts));
  });
}

test("a new version is uploaded when the move has read the old one: the move is refused, and the new version stays", async () => {
  const id = await put("assets", "m.txt", "old");
  const objects = await (globalThis as unknown as { __phdStores: { objects: Promise<{ get?(key: string): Promise<Buffer | null> }> } }).__phdStores.objects, get = objects.get!;
  objects.get = async function (key) { delete objects.get; const old = await get.call(this, key); await put("assets", "m.txt", "new"); return old; };
  assert.equal((await move(id, "icons")).status, 409);
  assert.deepEqual([(await store.getAsset(id))?.folder, await seen(id)], ["assets", "new"]);
});

test("a folder that is spelled in another way is the same place, so no other asset's file is replaced there", async () => {
  const mine = await put("assets", "l.txt", "mine"), other = await put("icons", "l.txt", "other");
  assert.equal((await move(mine, "./icons")).status, 409);
  assert.deepEqual([await seen(mine), await seen(other)], ["mine", "other"]);
  assert.equal(await put("icons/.", "l.txt", "newer"), other, "a new version of the one that is there");
  const made = await folders.POST(new Request(`http://localhost/api/projects/${projectId}/folders`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ path: "./icons//" }) }), ctx(projectId));
  assert.equal(((await made.json()) as { path: string }).path, "icons");
});

test("a folder that is spelled in another way is the same place, so nothing is moved or deleted", async () => {
  const id = await put("assets", "i.txt", "i");
  for (const folder of ["assets/.", "./assets", "assets//"]) assert.deepEqual([(await move(id, folder)).status, await seen(id)], [200, "i"], folder);
  assert.equal((await store.getAsset(id))?.folder, "assets");
});
