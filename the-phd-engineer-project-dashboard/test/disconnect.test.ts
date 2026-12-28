import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

/*
  Taking projects out of their group from the page (#card1716): the requests of the dialog in Connected projects against the
  real routes, on the memory store. How the dialog looks and where the keyboard goes was seen in a browser.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { deed, result, takeOut, thingsIn, toBin, unlinkCommand } = await import("../src/components/project/disconnect");
const route = await import("../src/app/api/projects/[id]/route");

const realFetch = globalThis.fetch, asked: string[] = [];
/** What stands between the page and the server: an answer in place of the server's, or nobody there. */
let between: (what: string) => Response | "nobody" | null = () => null;
globalThis.fetch = (async (url: string, init: RequestInit) => {
  const id = url.split("/").pop()!, method = init.method as "PATCH" | "DELETE", name = (await (await getStore()).getProjectInfo(id))?.name ?? "gone";
  asked.push(`${method} ${name}`);
  const answer = between(name);
  if (answer === "nobody") throw new TypeError("Failed to fetch");
  return answer ?? route[method](new Request("http://localhost" + url, { ...init, signal: undefined, headers: { ...init.headers, "sec-fetch-site": "same-origin" } }), { params: Promise.resolve({ id }) });
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; resetStores(); });

let group = "", all: { id: string; name: string }[] = [];
const members = async () => (await (await getStore()).getGroup(group))!.members.map((m) => m.name).sort();
beforeEach(async () => {
  resetStores(); asked.length = 0; between = () => null;
  const store = await getStore();
  group = (await store.createGroup({ name: "Shop" })).id; all = [];
  for (const name of ["Backend", "Website", "Phone"]) {
    const { id } = await store.createProject({ name, slug: name.toLowerCase() });
    await store.updateProject(id, { groupId: group, groupRole: name.toLowerCase() });
    all.push({ id, name });
  }
});

test("one that is refused does not stop the others, and a second try finishes it", async () => {
  between = (name) => (name === "Website" ? new Response("Internal Server Error", { status: 500 }) : null);
  assert.deepEqual(await takeOut(all, group, "keep"), { out: [all[0], all[2]], again: [all[1]], why: ["Website is still connected. The server answered with an error. Try again."] });
  assert.deepEqual(await members(), ["Website"]);
  between = () => null;
  assert.deepEqual(await takeOut([all[1]], group, "keep"), { out: [all[1]], again: [], why: [] });
  const kept = await (await getStore()).listProjects();
  assert.deepEqual(kept.map((p) => [p.name, p.groupId]).sort(), [["Backend", null], ["Phone", null], ["Website", null]], "they stay in Projects, each by itself");
});

test("when nobody answers, the others are not asked one after the other", async () => {
  between = (name) => (name === "Backend" ? null : "nobody");
  const why = "Website and Phone are still connected. The server could not be reached. Check the connection and try again.";
  assert.deepEqual(await takeOut(all, group, "keep"), { out: [all[0]], again: [all[1], all[2]], why: [why] });
  assert.deepEqual(asked, ["PATCH Backend", "PATCH Website"]);
});

test("a person who may not do it hears so once", async () => {
  between = () => Response.json({ error: "forbidden" }, { status: 403 });
  assert.deepEqual(await takeOut(all, group, "bin"), { out: [], again: all, why: ["Backend, Website and Phone were not deleted. You do not have permission for this."] });
  assert.equal(asked.length, 1);
});

test("what somebody else did with a project in that moment stays, and is not tried again", async () => {
  const store = await getStore(), other = await store.createGroup({ name: "Harbour" });
  await store.updateProject(all[0].id, { groupId: other.id });
  await store.updateProject(all[1].id, { groupId: null });
  await store.deleteProject(all[2].id);
  assert.deepEqual(await takeOut(all, group, "keep"), { out: [all[1]], again: [], why: ["Backend was connected to another group meanwhile, and there it stays.", "Phone was deleted meanwhile."] }, "the website is out already, and that is no error");
  assert.equal((await store.getProjectInfo(all[0].id))!.groupId, other.id);
});

test("a deleted project goes to the Bin as it was, and is connected again when it comes back", async () => {
  const store = await getStore();
  assert.deepEqual(await takeOut(all.slice(0, 2), group, "bin"), { out: all.slice(0, 2), again: [], why: [] });
  assert.deepEqual([asked, await members()], [["DELETE Backend", "DELETE Website"], ["Phone"]]);
  const entry = (await store.listTrash()).find((t) => t.entityId === all[1].id)!;
  await store.restoreTrash(entry.id);
  assert.deepEqual(await members(), ["Phone", "Website"]);
  assert.equal((await store.getProjectInfo(all[1].id))!.groupRole, "website");
});

test("the words say how many there are, and what is in one", () => {
  assert.deepEqual([deed(1, "keep"), deed(2, "keep"), deed(1, "bin"), deed(3, "bin")], ["Disconnect project", "Disconnect 2 projects", "Disconnect and delete", "Disconnect and delete 3 projects"]);
  assert.equal(result([all[1]], "keep"), "Website is disconnected. It stays in Projects.");
  assert.equal(result(all.slice(0, 2), "keep"), "Backend and Website are disconnected. They stay in Projects.");
  assert.equal(result(all, "bin"), "Backend, Website and Phone moved to the Bin.");
  // The owner types the days under Settings. 0 keeps everything, and without an answer the number is not known.
  assert.deepEqual([30, 1, 0, undefined].map(toBin), ["to the Bin for 30 days", "to the Bin for 1 day", "to the Bin", "to the Bin"]);
  const nothing = { cards: 0, notes: 0, steps: 0, memory: 0, log: 0, roadmap: 0, files: 0, pages: 0, ownPages: 0, texts: 0, other: 0, conversations: 0, folders: [] };
  assert.equal(thingsIn(nothing), "Nobody has written anything in it yet");
  assert.equal(thingsIn({ ...nothing, log: 1 }), "Holds 1 entry in Activity", "what somebody asked Claude in the folder");
  assert.equal(thingsIn({ ...nothing, cards: 1200, notes: 1, pages: 2, ownPages: 1, conversations: 4 }), "Holds 1,200 cards, 1 note, 2 pages and 4 conversations with Claude");
});

test("the line for the terminal holds the folder as one word, whatever it is called", () => {
  assert.equal(unlinkCommand("/Users/alex/My product/website"), "cd '/Users/alex/My product/website' && phd unlink --here", "what happens with the project was answered on the page");
  assert.equal(unlinkCommand("/Users/alex/it's $(whoami) `id`"), "cd '/Users/alex/it'\\''s $(whoami) `id`' && phd unlink --here");
  for (const path of ["C:\\Users\\alex", "relative", "", "/a\nrm", "/a\u202eb", "/a\u200bb"]) assert.equal(unlinkCommand(path), null, JSON.stringify(path));
});
