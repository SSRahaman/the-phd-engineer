import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  How much is in a project and which computers have it linked (#card1716): what the page and `phd unlink` ask before they
  disconnect or delete it. The numbers themselves are held on every database in storeSuite.ts, the reads in readCost.test.ts.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-contents";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const disk = process.env.PHD_DATA_DIR = mkdtempSync(path.join(tmpdir(), "phd-contents-"));

const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { CLAUDE_SESSIONS, SHARES } = await import("../src/lib/store/collections");
const { saveTemplate } = await import("../src/lib/promptTemplate");
const { linkDevicePath, registerDevice } = await import("../src/lib/devices");
const { localPrincipal } = await import("../src/lib/auth/principal");
const { FRAMEWORKS } = await import("../src/lib/frameworks");
const projectsRoute = await import("../src/app/api/projects/route");
const projectRoute = await import("../src/app/api/projects/[id]/route");
const { GET } = await import("../src/app/api/projects/[id]/contents/route");
after(() => { resetStores(); rmSync(disk, { recursive: true, force: true }); });

const headers = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const read = (id: string, more: Record<string, string> = headers) => GET(new Request(`http://localhost/api/projects/${id}/contents`, { headers: more }), at(id));
/** As `phd link` makes it: with its board, its lanes, its folders and the standard steps. */
const linked = async (name: string, framework?: string) => {
  const res = await projectsRoute.POST(new Request("http://localhost/api/projects", { method: "POST", headers, body: JSON.stringify({ name, framework, rootPath: `/work/${name}` }) }));
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).id as string;
};

test("a folder that was just linked has nothing in it that somebody wrote, whatever it is built with", async () => {
  await registerDevice({ id: "dev-laptop", name: "Laptop" }, localPrincipal());
  await registerDevice({ id: "dev-studio", name: "Studio" }, localPrincipal());
  for (const framework of [undefined, ...FRAMEWORKS.map((f) => f.value)]) {
    const id = await linked(`shop-${framework}`, framework);
    assert.ok((await (await getStore()).listSop(id)).length >= 7, "it has the standard steps");
    await linkDevicePath("dev-laptop", id, "/work/shop");
    const res = await read(id);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { cards: 0, notes: 0, steps: 0, memory: 0, log: 0, roadmap: 0, files: 0, pages: 0, ownPages: 0, texts: 0, other: 0, conversations: 0, folders: [{ deviceId: "dev-laptop", computer: "Laptop", path: "/work/shop" }] });
  }
});

test("it names each computer with its folder, and counts what does not lie in the project's own rows", async () => {
  const id = await linked("harbour"), store = await getStore(), docs = await getDocStore();
  await linkDevicePath("dev-laptop", id, "/work/harbour");
  await linkDevicePath("dev-studio", id, "/srv/harbour");
  for (const [n, projectId] of [id, id, "another", null].entries()) await docs.set(CLAUDE_SESSIONS, `session-${n}`, { projectId, title: "Made up" });
  const [first] = await store.listSop(id);
  await store.updateSopStep(first.id, { text: `${first.text} And ask me first.` });
  await saveTemplate(id, { before: "Read the plan first." });
  await saveTemplate(id, { before: "And the prices." }, "sales_app");
  await docs.set(SHARES, "a".repeat(32), { type: "project", targetId: id, email: "guest@example.com" });
  const now = await (await read(id)).json();
  assert.deepEqual({ conversations: now.conversations, "an edited standard step": now.steps, "work prompts": now.texts, "a link for a guest": now.other },
    { conversations: 2, "an edited standard step": 1, "work prompts": 2, "a link for a guest": 1 });
  assert.deepEqual(now.folders.map((f: { computer: string; path: string }) => `${f.computer} ${f.path}`).sort(), ["Laptop /work/harbour", "Studio /srv/harbour"]);
  await linkDevicePath("dev-studio", id, null);
  assert.deepEqual((await (await read(id)).json()).folders.map((f: { deviceId: string }) => f.deviceId), ["dev-laptop"]);
});

test("a project that is not there is not found, in words that an older dashboard does not have", async () => {
  const id = await linked("ferry");
  await projectRoute.DELETE(new Request(`http://localhost/api/projects/${id}`, { method: "DELETE", headers }), at(id));
  const res = await read(id);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "project not found" }, "phd reads this: a dashboard without the address answers with a page");
  assert.equal((await read(id, {})).status, 401, "a stranger learns nothing");
});
