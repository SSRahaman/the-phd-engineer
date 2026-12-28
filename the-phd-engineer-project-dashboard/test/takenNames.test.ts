import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RowOp } from "../src/lib/store/rows";
import type { ObjectStore, TrashEntry } from "../src/lib/store/types";

/*
  An upload under a name that is taken never costs anybody a file (#card1581).

  >>> WHY through the routes, with real files on disk: a new version was stored over the bytes of the one before, and the
  Bin knew nothing of it. What counts is what a person can open afterwards, in the folder and in the Bin.
*/
const dir = mkdtempSync(path.join(tmpdir(), "phd-taken-names-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
delete process.env.PHD_GCS_BUCKET;
const { getStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { rowsInUse } = await import("./rowsInUse");
const { deleteForGood } = await import("../src/lib/bin");
const { listFileInfo, listFiles } = await import("../src/lib/files");
const { assetFileName, driveFileName, freeName } = await import("../src/lib/fileName");
const { assetKey } = await import("../src/lib/storeFile");
const { assetFolder } = await import("../src/lib/assetKey");
const { isInvisible } = await import("../src/lib/docs/paths");
const { subscribe } = await import("../src/lib/live");
const search = await import("../src/app/api/drive/search/route");
const upload = await import("../src/app/api/drive/upload/route");
const docs = await import("../src/app/api/drive/doc/route");
const node = await import("../src/app/api/drive/[id]/route");
const raw = await import("../src/app/api/drive/[id]/raw/route");
const newFolder = await import("../src/app/api/drive/folder/route");
const assetFolders = await import("../src/app/api/projects/[id]/folders/route");
const uploadAsset = await import("../src/app/api/projects/[id]/assets/route");
const asset = await import("../src/app/api/assets/[id]/route");
const trash = await import("../src/app/api/trash/[id]/route");
const bin = await import("../src/app/api/trash/route");
after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const store = await getStore(), objects = getObjectStore();
const projectId = (await store.createProject({ name: "Atlas", slug: "atlas" })).id;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }), headers = { "sec-fetch-site": "same-origin" };
const request = (url: string, method: string, body?: string) => new Request(`http://localhost${url}`, { method, headers, body });
const read = async (res: Response) => ({ status: res.status, ...(await res.json()) }) as { status: number; id: string; name: string; size: number; replaced?: boolean; error?: string };

/** The two places that keep files under their name: how one is sent, what a person sees who opens it, and the name of the second. */
interface Place { send(name: string, bytes: string, more?: string): Promise<Response>; open(id: string): Promise<Response>; list(): Promise<Array<{ id: string; name: string; size: number }>>; second: string; remove(id: string): Promise<unknown> }
const PLACES: Record<string, Place> = {
  "the Drive": {
    send: (name, bytes, more = "") => upload.POST(request(`/api/drive/upload?name=${encodeURIComponent(name)}${more}`, "POST", bytes)),
    open: (id) => raw.GET(request("/raw", "GET"), ctx(id)), list: () => store.listDrive(null), second: "plan 2.txt", remove: (id) => store.deleteDriveNode(id),
  },
  "a project's assets": {
    send: (name, bytes, more = "") => uploadAsset.POST(request(`/api/projects/${projectId}/assets?folder=docs&name=${encodeURIComponent(name)}${more}`, "POST", bytes), ctx(projectId)),
    open: (id) => asset.GET(request("/x", "GET"), ctx(id)), list: () => store.listAssets(projectId, "docs"), second: "plan-2.txt", remove: (id) => store.deleteAsset(id),
  },
};
const text = async (res: Response) => (res.ok ? res.text() : res.status);
const stored = async () => (await Promise.all(["drive/", "assets/"].map((p) => objects.list(p)))).flat().map((o) => o.key).sort();
const restore = async (entry: TrashEntry) => (await (await trash.POST(request("/x", "POST"), ctx(entry.id))).json()) as { restored?: TrashEntry & { as?: string; atTop?: true }; error?: string };
/** Nothing in the folders, nothing in the Bin, and no bytes left that nothing names. */
async function clear() {
  for (const n of await store.listDrive(null)) await store.deleteDriveNode(n.id);
  for (const a of await store.listAssets(projectId)) await store.deleteAsset(a.id);
  for (const e of await store.listTrash(500)) await deleteForGood(e.id);
  assert.deepEqual(await stored(), [], "bytes that nothing names");
}
/** Run `change`, and right before (or after) the write that stores the file, `other`. */
async function around<T>(when: "before" | "after", other: () => Promise<unknown>, change: () => Promise<T>): Promise<T> {
  const rows = rowsInUse(), { write } = rows, stores = (op: RowOp) => (op.op === "insert" || op.op === "update") && (op.table === "drive_nodes" || op.table === "project_assets");
  rows.write = async function (ops: RowOp[]) {
    if (!ops.some(stores)) return write.call(this, ops);
    rows.write = write;
    if (when === "before") await other();
    await write.call(this, ops);
    if (when === "after") await other();
  };
  try { return await change(); } finally { rows.write = write; }
}
const breaks = async () => { throw new Error("the connection to the database broke"); };

for (const [where, place] of Object.entries(PLACES)) {
  test(`${where}: a file that replaces another one keeps its id, and the older one can be opened again from the Bin`, async () => {
    const first = await read(await place.send("plan.txt", "the first plan")), second = await read(await place.send("plan.txt", "another plan"));
    assert.deepEqual([first.replaced, second.replaced, second.id, second.size], [false, true, first.id, 12]);
    assert.equal(await text(await place.open(first.id)), "another plan");
    const [entry] = await store.listTrash();
    assert.deepEqual([entry.label, entry.origin?.includes("replaced by a newer file")], ["plan.txt", true]);
    const back = await restore(entry);
    assert.equal(back.restored?.as, place.second, "its name is taken, so the person is told the new one");
    assert.deepEqual(await Promise.all((await place.list()).map(async (f) => [f.name, await text(await place.open(f.id))])).then((l) => l.sort()), [[place.second, "the first plan"], ["plan.txt", "another plan"]].sort());
    await clear();
  });

  // The browser keeps what it has read for some minutes, so the same address opened the older file.
  test(`${where}: a new version has another address on the Files page`, async () => {
    const address = async (id: string) => (await listFileInfo()).files.find((f) => f.id === id)!.url;
    const { id } = await read(await place.send("plan.txt", "the first plan")), first = await address(id);
    await new Promise((r) => setTimeout(r, 2));
    await place.send("plan.txt", "another plan");
    assert.notEqual(await address(id), first);
    await clear();
  });

  test(`${where}: to keep both, the new one gets a number`, async () => {
    const names = [];
    for (const words of ["one", "two", "three"]) names.push((await read(await place.send("plan.txt", words, "&taken=both"))).name);
    assert.deepEqual(names, ["plan.txt", place.second, place.second.replace("2", "3")]);
    assert.deepEqual(await store.listTrash(), []);
    await clear();
  });

  test(`${where}: the same file sent twice is one version`, async () => {
    const first = await read(await place.send("plan.txt", "same")), before = await stored(), again = await read(await place.send("plan.txt", "same"));
    assert.deepEqual([again.id, again.replaced, await store.listTrash(), await stored()], [first.id, false, [], before]);
    await clear();
  });

  test(`${where}: two people send another file under one name in the same moment, and both can be opened`, async () => {
    for (const old of [true, false]) {
      if (old) await place.send("plan.txt", "the first plan");
      assert.equal((await around("before", () => place.send("plan.txt", "the other person's"), () => place.send("plan.txt", "mine"))).status, 201);
      for (const entry of await store.listTrash()) assert.equal((await restore(entry)).error, undefined);
      const words = await Promise.all((await place.list()).map(async (f) => { const t = String(await text(await place.open(f.id))); assert.equal(f.size, t.length, "the size is the one of its own bytes"); return t; }));
      assert.deepEqual(words.sort(), [...(old ? ["the first plan"] : []), "mine", "the other person's"].sort());
      await clear();
    }
  });

  test(`${where}: a file that is deleted while its new version comes in stays in the Bin as it was`, async () => {
    const first = await read(await place.send("plan.txt", "the first plan"));
    const next = await read(await around("before", () => place.remove(first.id), () => place.send("plan.txt", "another plan")));
    assert.deepEqual([next.status, next.replaced, await text(await place.open(next.id))], [201, false, "another plan"]);
    const back = await restore((await store.listTrash())[0]);
    assert.equal(await text(await place.open(back.restored!.entityId)), "the first plan");
    await clear();
  });

  test(`${where}: when a new version comes in while the file is deleted, the Bin has the newest one`, async () => {
    const first = await read(await place.send("plan.txt", "the first plan")), rows = rowsInUse(), { write } = rows;
    rows.write = async function (ops) { rows.write = write; await place.send("plan.txt", "another plan"); return write.call(this, ops); };
    try { await place.remove(first.id); } finally { rows.write = write; }
    assert.deepEqual(await place.list(), []);
    const words = await Promise.all((await store.listTrash()).map(async (e) => text(await place.open((await restore(e)).restored!.entityId))));
    assert.deepEqual(words.sort(), ["another plan", "the first plan"]);
    await clear();
  });

  test(`${where}: an upload that is not stored leaves nothing behind, and one whose answer gets lost keeps its bytes`, async () => {
    const first = await read(await place.send("plan.txt", "the first plan")), before = await stored();
    await assert.rejects(around("before", breaks, () => place.send("plan.txt", "another plan")));
    assert.deepEqual([await text(await place.open(first.id)), await stored(), await store.listTrash()], ["the first plan", before, []]);
    await assert.rejects(around("after", breaks, () => place.send("plan.txt", "another plan")));
    assert.equal(await text(await place.open(first.id)), "another plan");
    await clear();
  });
}

test("a replaced file that is deleted for good takes its own bytes along, and no others", async () => {
  const send = PLACES["the Drive"].send, first = await read(await send("plan.txt", "one"));
  await send("plan.txt", "two"); await send("plan.txt", "three");
  const [second, oldest] = await store.listTrash();
  await deleteForGood(oldest.id);
  assert.deepEqual([(await stored()).length, await text(await PLACES["the Drive"].open(first.id))], [2, "three"]);
  assert.equal(await text(await PLACES["the Drive"].open((await restore(second)).restored!.entityId)), "two");
  await clear();
});

test("an asset from before that lost its bytes to a newer file says so, and does not come back with that one's", async () => {
  // Until 27 Dec 2026 a file that was uploaded again after its deletion got the same storage name.
  const key = `assets/${projectId}/docs/logo.txt`, save = async (words: string) => { await objects.put(key, words, "text/plain"); return store.upsertAsset({ projectId, folder: "docs", name: "logo.txt", key, contentType: "text/plain", size: words.length }); };
  await store.deleteAsset((await save("the first logo")).id);
  const live = await save("the newer logo"), [entry] = await store.listTrash();
  assert.match((await restore(entry)).error ?? "", /^“logo\.txt” can't come back\. A newer file was stored over it/);
  assert.deepEqual((await store.listAssets(projectId, "docs")).map((a) => a.id), [live.id]);
  await clear();
});

const saveDoc = async (body: object) => read(await docs.POST(new Request("http://localhost/api/drive/doc", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) })));
test("an edit of a text changes the file itself: no entry in the Bin, and the older bytes go", async () => {
  const made = await saveDoc({ name: "plan.md", content: "one", was: "" });
  const edited = await saveDoc({ id: made.id, name: "plan.md", content: "one, two", was: "one" });
  assert.deepEqual([edited.id, edited.size, (await stored()).length, await store.listTrash()], [made.id, 8, 1, []]);
  assert.equal(await text(await PLACES["the Drive"].open(made.id)), "one, two");
  await clear();
});

test("a text saved by its name alone, as Claude does, puts the older one into the Bin", async () => {
  const made = await saveDoc({ name: "plan.md", content: "a person's words" }), next = await saveDoc({ name: "plan.md", content: "Claude's words" });
  assert.deepEqual([next.id, next.replaced], [made.id, true]);
  const [entry] = await store.listTrash();
  assert.equal(await text(await PLACES["the Drive"].open((await restore(entry)).restored!.entityId)), "a person's words");
  await clear();
});

test("a file that cannot be read any more is mended by sending it again (#card1655)", { skip: process.getuid?.() === 0 ? "root may read everything" : false }, async () => {
  await clear();
  const again: Record<string, () => Promise<Response>> = {
    ...Object.fromEntries(Object.entries(PLACES).map(([where, place]) => [where, () => place.send("plan.txt", "the plan")])),
    "a text of Claude": () => docs.POST(request("/api/drive/doc", "POST", JSON.stringify({ name: "rules.md", content: "# Rules" }))),
  };
  for (const send of Object.values(again)) await send();
  for (const key of await stored()) chmodSync(path.join(dir, "objects", key), 0o000);
  for (const [where, send] of Object.entries(again)) assert.deepEqual([where, (await send()).status], [where, 201]);
  for (const place of Object.values(PLACES)) assert.equal(await text(await place.open((await place.list()).find((f) => f.name === "plan.txt")!.id)), "the plan");
  assert.equal((await store.listTrash(500)).length, 3, "the older ones are in the Bin");
});

test("what a person deleted is still on the page of the Bin after Claude has saved a text 250 times", async () => {
  await store.deleteDriveNode((await saveDoc({ name: "mine.md", content: "a person's words" })).id);
  for (let i = 0; i <= 250; i++) await saveDoc({ name: "status.md", content: `status ${i}` });
  assert.equal(((await (await bin.GET(new Request("http://localhost/api/trash"))).json()) as TrashEntry[]).filter((e) => e.label === "mine.md").length, 1);
  await clear();
});

test("an edit of a text that was deleted, while its name went to another file, gets a name of its own", async () => {
  const made = await saveDoc({ name: "plan.md", content: "one", was: "" });
  await store.deleteDriveNode(made.id);
  await saveDoc({ name: "plan.md", content: "somebody else's", was: "" });
  const saved = await saveDoc({ id: made.id, name: "plan.md", content: "one, two", was: "one" });
  assert.deepEqual([saved.status, saved.name], [201, "plan 2.md"]);
  await clear();
});

test("two edits in one moment: the second person is told, and nothing is lost", async () => {
  const made = await saveDoc({ name: "plan.md", content: "one", was: "" }), edit = (content: string) => saveDoc({ id: made.id, name: "plan.md", content, was: "one" });
  const late = await around("before", () => edit("one, by the first"), () => edit("one, by the second"));
  assert.deepEqual([late.status, await text(await PLACES["the Drive"].open(made.id)), (await stored()).length], [409, "one, by the first", 1]);
  await clear();
});

test("a text is read while somebody saves it: the reader gets the newer one, never an error", async () => {
  const made = await saveDoc({ name: "plan.md", content: "one", was: "" });
  const held = await (globalThis as unknown as { __phdStores: { objects: Promise<ObjectStore> } }).__phdStores.objects, get = held.get;
  for (const open of [async () => text(await PLACES["the Drive"].open(made.id)), async () => (await (await node.GET(request("/x", "GET"), ctx(made.id))).json() as { content?: string }).content]) {
    const was = String(await text(await PLACES["the Drive"].open(made.id)));
    held.get = async function (key) { held.get = get; await saveDoc({ id: made.id, name: "plan.md", content: `${was}, more`, was }); return get.call(this, key); };
    try { assert.equal(await open(), `${was}, more`); } finally { held.get = get; }
  }
  await clear();
});

test("a file for a folder that is gone, before or in that moment, is refused with a sentence and leaves nothing behind", async () => {
  const says = "This folder was deleted meanwhile. Choose another folder.";
  for (const send of [
    (parent: string) => PLACES["the Drive"].send("plan.txt", "words", `&parent=${parent}`),
    (parent: string) => docs.POST(new Request("http://localhost/api/drive/doc", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ name: "plan", content: "words", parentId: parent }) })),
    (parent: string) => newFolder.POST(new Request("http://localhost/api/drive/folder", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ name: "Inside", parentId: parent }) })),
  ]) {
    const folder = await store.createDriveFolder({ parentId: null, name: "Designs" });
    const late = await read(await around("before", () => store.deleteDriveNode(folder.id), () => send(folder.id)));
    assert.deepEqual([late.status, late.error], [404, says], "in that moment");
    const later = await read(await send(folder.id));
    assert.deepEqual([later.status, later.error], [404, says], "before");
    await clear();
  }
});

test("a file comes back to its folder, and to the top of the Drive when the folder was deleted for good", async () => {
  const folder = await store.createDriveFolder({ parentId: null, name: "Designs" }), send = (words: string) => PLACES["the Drive"].send("plan.txt", words, `&parent=${folder.id}`);
  await send("one"); await send("two");
  const [older] = await store.listTrash();
  await store.deleteDriveNode(folder.id);
  assert.match((await restore(older)).error ?? "", /Its folder in the Drive is in the Bin too\. Restore the folder first/);
  const [whole] = await store.listTrash();
  await deleteForGood(whole.id);
  const back = await restore(older);
  assert.deepEqual([back.restored?.atTop, back.restored?.as, (await store.listDrive(null)).map((n) => n.name)], [true, undefined, ["plan.txt"]]);
  await clear();
});

test("the older version of an asset waits for its project, and the sentence says so", async () => {
  const { id } = await store.createProject({ name: "Harbour", slug: "harbour" }), send = (words: string) => uploadAsset.POST(request(`/api/projects/${id}/assets?folder=docs&name=plan.txt`, "POST", words), ctx(id));
  await send("one"); await send("two");
  const [older] = await store.listTrash();
  await store.deleteProject(id);
  assert.match((await restore(older)).error ?? "", /^“plan\.txt” can't come back yet\. Its project “Harbour” is in the Bin too\. Restore the project first, then try again\.$/);
  await clear();
});

test("a file keeps its name in every script, wherever it comes from (#card1606)", async () => {
  const drive = PLACES["the Drive"], given = "প্রতিবেদন ১.pdf", file = await read(await drive.send(given, "one"));
  assert.equal(file.name, given);
  const header = (await raw.GET(request("/raw?download=1", "GET"), ctx(file.id))).headers.get("content-disposition") ?? "";
  assert.equal(decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(header)?.[1] ?? ""), given, "the download has it too");
  assert.equal((await read(await drive.send("Größe.txt", "x"))).id, (await read(await drive.send("Gro\u0308ße.txt", "x"))).id, "written in two ways, it is one name");
  assert.equal((await read(await drive.send(given, "two", "&taken=both"))).name, "প্রতিবেদন ১ 2.pdf");
  assert.equal((await read(await docs.POST(request("/api/drive/doc", "POST", JSON.stringify({ name: "নোট ১/২", content: "x" }))))).name, "নোট ১_২.md");

  await assetFolders.POST(request("/folders", "POST", JSON.stringify({ path: "ছবি/লোগো" })), ctx(projectId));
  assert.ok((await store.listFolders(projectId)).some((f) => f.path === "ছবি/লোগো"), "a folder of assets keeps its letters too");
  const logo = await (await uploadAsset.POST(request(`/x?folder=${encodeURIComponent("ছবি/লোগো")}&name=${encodeURIComponent("লোগো ১.png")}`, "POST", "png"), ctx(projectId))).json() as { folder: string; name: string };
  assert.deepEqual([logo.folder, logo.name], ["ছবি/লোগো", "লোগো_১.png"]);
  await clear();
});

test("the names a file gets", async () => {
  const drive: Array<[string, string]> = [
    ["C:\\Users\\me\\Größe 1.pdf", "Größe 1.pdf"], ["Gro\u0308ße.pdf", "Größe.pdf"], ["প্রতিবেদন র\u200d্যাব.pdf", "প্রতিবেদন র\u200d্যাব.pdf"], ["تقرير 2.pdf", "تقرير 2.pdf"],
    ["a/b/c.txt", "c.txt"], ["", "file"], ["..", "file"], ['a:b?"x"*.txt', "a_b__x__.txt"], ["photo\u202egnp.exe", "photognp.exe"], [" Screenshot 4.15\u202fPM.png", "Screenshot 4.15 PM.png"], ["a\ud800b.txt", "a_b.txt"],
  ];
  for (const [given, name] of drive) assert.equal(driveFileName(given), name, JSON.stringify(given));
  assert.deepEqual(["my logo.png", "লোগো (২).png", "../x&y.svg"].map(assetFileName), ["my_logo.png", "লোগো__২_.png", "x_y.svg"], "no sign that means something in an address");
  assert.deepEqual([[..."ক".repeat(300) + ".pdf"].join(""), "x".repeat(300)].map((n) => [...driveFileName(n)].length), [160, 160]);
  assert.match(driveFileName(`${"ক".repeat(300)}.pdf`), /ক\.pdf$/, "a long name keeps its ending");
  assert.match(assetKey("p1", "লোগো ২.png"), /^assets\/p1\/[\w-]+\/[_.\w-]+\.png$/, "the storage name stays plain: some disks take 255 bytes");
  const free = (used: string[], name: string) => freeName(name, async (names) => names.filter((n) => used.includes(n)));
  assert.deepEqual(await Promise.all([free([], "plan.md"), free(["plan.md"], "plan.md"), free(["plan.md", "plan 2.md"], "plan.md"), free(["README"], "README"), free([".env"], ".env")]), ["plan.md", "plan 2.md", "plan 3.md", "README 2", ".env 2"]);
  assert.equal(await free(["a.txt", ...Array.from({ length: 40 }, (_, i) => `a ${i + 2}.txt`)], "a.txt"), "a 42.txt", "asked for twenty at a time");
});

// A Bengali keyboard types "\u09df" as one sign, and NFC stores it as two. A Mac can send "ö" as two, and NFC stores one.
test("a file is found by its name, however the word is typed (#card1606)", async () => {
  const drive = PLACES["the Drive"], inDrive = async (q: string) => ((await (await search.GET(request(`/api/drive/search?q=${encodeURIComponent(q)}`, "GET"))).json()) as { nodes: Array<{ name: string }> }).nodes.map((n) => n.name);
  const onFiles = async (q: string) => (await listFiles({ q })).files.map((f) => f.name);
  await drive.send("নি\u09dfম.txt", "rules"); await drive.send("Größe.txt", "size");
  await drive.send("র\u200d্যাব.txt", "joined");
  for (const [typed, name] of [["র্যাব", "র\u200d্যাব.txt"], ["নি\u09dfম", "নি\u09af\u09bcম.txt"], ["\u09df", "নি\u09af\u09bcম.txt"], ["Gro\u0308ße", "Größe.txt"], ["GRÖ", "Größe.txt"]]) {
    assert.deepEqual(await inDrive(typed), [name], `the Drive, ${JSON.stringify(typed)}`);
    assert.deepEqual(await onFiles(typed), [name], `Files, ${JSON.stringify(typed)}`);
  }
  await clear();
});

test("a file that is renamed is one name with the file that is uploaded later (#card1606)", async () => {
  const drive = PLACES["the Drive"], { id } = await read(await drive.send("a.txt", "one"));
  await node.PATCH(request("/x", "PATCH", JSON.stringify({ name: "নি\u09dfম.txt" })), ctx(id));
  const again = await read(await drive.send("নি\u09dfম.txt", "two"));
  assert.deepEqual([again.id, again.replaced], [id, true]);
  // The box for the new name begins with the old one. Emoji count twice in JavaScript, and an upload counts letters.
  const long = `${"👩".repeat(100)}.pdf`, photo = await read(await drive.send(long, "three"));
  assert.equal((await read(await node.PATCH(request("/x", "PATCH", JSON.stringify({ name: long })), ctx(photo.id)))).name, long, "the ending is still there");
  // It is refused, because the answer "ok" said that the file had it (#card1797).
  assert.equal((await node.PATCH(request("/x", "PATCH", JSON.stringify({ name: "\u200b" })), ctx(photo.id))).status, 400, "a name that nobody sees is none");
  assert.equal((await newFolder.POST(request("/api/drive/folder", "POST", JSON.stringify({ name: "\u200b" })))).status, 400, "of a folder too");
  await clear();
});

test("a folder of assets has a name that can be seen, and no folder looks like another one (#card1606)", async () => {
  const made = async (path: string) => { const r = await assetFolders.POST(request("/folders", "POST", JSON.stringify({ path })), ctx(projectId)); return r.ok ? ((await r.json()) as { path: string }).path : r.status; };
  assert.equal(await made("👨\u200d👩\u200d👧"), 400, "nothing of it is left");
  for (const same of ["icons", "icons\u3164", "🖼\ufe0ficons", "icons\u200d", "\u200bicons"]) assert.equal(await made(same), "icons", JSON.stringify(same));
  // Claude asks for the files of a folder by the name a person typed, and the page asks which names are taken where its files will go.
  const listed = async (folder: string) => ((await (await uploadAsset.GET(request(`/x?folder=${encodeURIComponent(folder)}`, "GET"), ctx(projectId))).json()) as Array<{ name: string }>).map((a) => a.name);
  await uploadAsset.POST(request(`/x?folder=${encodeURIComponent("নি\u09dfম")}&name=a.png`, "POST", "png"), ctx(projectId));
  assert.deepEqual([await listed("নি\u09dfম"), await listed("নি\u09af\u09bcম"), await listed("???")], [["a.png"], ["a.png"], []]);
  await clear();
});

test("the name of a document stays the same when it is saved under it again (#card1606)", async () => {
  const save = async (name: string) => read(await docs.POST(request("/api/drive/doc", "POST", JSON.stringify({ name, content: "x" }))));
  assert.match((await save("x".repeat(170))).error!, /^The name is too long: 173 characters, and 160 is the most\./);
  const first = await save("x".repeat(157)), again = await save(first.name!);
  assert.deepEqual([again.id, again.name, [...first.name!].length], [first.id, first.name, 160]);
  await clear();
});

// Half of an emoji is no valid text: a database can refuse it, and the file could not be deleted.
test("the Bin and the message to other pages say the whole name of a file (#card1606)", async () => {
  const drive = PLACES["the Drive"], told: string[] = [], stop = subscribe((e) => { if (e.text) told.push(e.text); });
  const { id, name } = await read(await drive.send(`a${"🎉".repeat(159)}`, "x")); stop();
  await drive.remove(id);
  assert.deepEqual([(await store.listTrash(1))[0].label, told], [name, [`uploaded ${name} to Drive`]]);
  await clear();
});

// Page and server give a name one after the other, and Claude saves under the name it was told.
test("a name that was given once stays as it is, and nothing hides in it (#card1606)", () => {
  const signs = ["a", "é", "e", "\u0301", "\u0308", "ক", "\u09df", "\u09bc", "\u200d", "\u200c", "\u200b", "\u00ad", "\ufeff", "\u202e", "\u3164", "\u034f", "\ufe0f", "\u{e0100}", "👩", "🖼", ".", ".", "/", " ", "\t", "\u202f", ":", "%", "_", "\ud800", "\u0085"];
  let seed = 7; const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (const [what, rule] of Object.entries({ driveFileName, assetFileName, assetFolder })) for (let i = 0; i < 20000; i++) {
    const given = Array.from({ length: next(9) + (i % 50 ? 0 : 155) }, () => signs[next(signs.length)]).join(""), name = rule(given), said = `${what} ${JSON.stringify(given)} -> ${JSON.stringify(name)}`;
    assert.equal(rule(name), name, `${said}, and then another one`);
    assert.equal(name, name.normalize("NFC"), said);
    assert.equal(name, name.trim(), said);
    assert.ok(![...name].some((c) => c !== "\u200d" && c !== "\u200c" && isInvisible(c.codePointAt(0)!)) && !/(^|[ -~])[\u200c\u200d\ufe0f]/.test(name), `${said} hides a sign`);
  }
});
