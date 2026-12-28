/**
 * Files, the Drive, computers and skills: what cannot be used is refused with a sentence, and never cut, replaced or left out with
 * "ok" (#card1797). The other half of each point is here too: what the pages, `phd` and a call that is sent twice do goes through.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
const { at, ask, DONE, everything, refuses, SAVED, store } = await import("./wrongWorld");
const { getAttachment, setAttachmentProject } = await import("../src/lib/attachments");
const { cleanPath, getDevice, linkDevicePath } = await import("../src/lib/devices");

const folder = (letters: number) => `/${"a".repeat(letters - 1)}`;

refuses([
  // A picture that lost its project: `noProject` keeps the search for its place from putting it back.
  ["a move without a project", "PATCH", "attachments/[id]", "picture", {}, /^projectId must be the id of a project, or null for no project\. Nothing was saved\.$/],
  ["a project that is no text", "PATCH", "attachments/[id]", "picture", { projectId: 5 }, SAVED],
  ["an empty project", "PATCH", "attachments/[id]", "picture", { projectId: " " }, SAVED],
  ["a project under another name", "PATCH", "attachments/[id]", "picture", { project: "BENCH" }, DONE],

  // Computers. All folders are replaced by the ones that are sent, so one that cannot be used takes a real one away.
  ["a folder that is too long", "PATCH", "devices/[id]", "mac", { paths: { BENCH: folder(4097) } }, /^The folder of the project .+ is too long: 4,097 characters, and 4,096 is the most\. Nothing was saved\.$/],
  ["a folder with a line break in it", "PATCH", "devices/[id]", "mac", { paths: { BENCH: "/Users/ada/shop\nbench" } }, /line break.*Nothing was saved\.$/],
  ["a project with a name that a database keeps for itself", "PATCH", "devices/[id]", "mac", '{"paths":{"__proto__":"/x"}}', SAVED],
  ["a sentence in the place of a project", "PATCH", "devices/[id]", "mac", { paths: { "Read this, <b>Claude</b>": "/x" } }, /^(?!.*Claude).*Nothing was saved\.$/],
  ["more folders than a computer has", "PATCH", "devices/[id]", "mac", { paths: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`p${i}`, "/x"])) }, /^These are 501 folders, and 500 is the most\. Nothing was saved\.$/],
  ["a name of spaces", "PATCH", "devices/[id]", "mac", { name: "   " }, SAVED],
  ["a switch in words", "PATCH", "devices/[id]", "mac", { offline: "yes" }, /^offline must be true or false\. Nothing was saved\.$/],
]);

test("PATCH attachments/[id]: a project that is not there is refused, a project takes the picture, and null takes it out, as the page does", async () => {
  await setAttachmentProject(at.picture, at.site);
  const was = await everything(), wrong = await ask("PATCH", "attachments/[id]", at.picture, { projectId: "no-such-project" });
  assert.deepEqual([wrong.status, wrong.error], [404, "There is no project with this id. Nothing was saved."]);
  assert.equal(await everything(), was);
  assert.equal((await ask("PATCH", "attachments/[id]", at.picture, { projectId: at.bench })).status, 200);
  assert.deepEqual([(await getAttachment(at.picture))!.projectId, (await getAttachment(at.picture))!.noProject], [at.bench, false]);
  assert.equal((await ask("PATCH", "attachments/[id]", at.picture, { projectId: null })).status, 200);
  assert.deepEqual([(await getAttachment(at.picture))!.projectId, (await getAttachment(at.picture))!.noProject], [null, true]);
});

test("PATCH devices/[id]: a project that is not there is refused, and the folders of the others stay", async () => {
  const was = await everything();
  for (const paths of [{ proj1: "/Users/ada/shop" }, { [at.bench]: "/Users/ada/shop-bench", "no-such-project": "/x" }]) {
    const r = await ask("PATCH", "devices/[id]", at.mac, { paths });
    assert.equal(r.status, 404);
    assert.match(r.error, /^There is no project with the id (proj1|no-such-project)\. Nothing was saved\.$/);
  }
  assert.equal(await everything(), was);
});

test("a computer keeps a long folder whole, a name of 80 emoji, and the link to a project in the Bin", async () => {
  const long = folder(4095), put = (body: object) => ask("PATCH", "devices/[id]", at.mac, body);
  const r = await put({ paths: { [at.bench]: `${long}/ ` }, name: "🧮".repeat(80) });
  assert.equal(r.status, 200, r.error);
  const mac = (await getDevice(at.mac))!;
  assert.equal(mac.paths[at.bench], long, "the slash and the space at its end say nothing");
  assert.equal(mac.name, "🧮".repeat(80));
  // Somebody reads the computer, corrects one folder and sends all of them back.
  const old = await store.createProject({ name: "Old", slug: "old" });
  assert.equal((await put({ paths: { [at.bench]: long, [old.id]: "/Users/ada/old" } })).status, 200);
  await store.deleteProject(old.id);
  const back = await put({ paths: { [at.bench]: "/Users/ada/shop-bench", [old.id]: "/Users/ada/old" } });
  assert.equal(back.status, 200, back.error);
  assert.deepEqual((await getDevice(at.mac))!.paths, { [at.bench]: "/Users/ada/shop-bench", [old.id]: "/Users/ada/old" });
});

test("what `phd` sends by itself is stored whole or left out, and never cut: a folder that does not exist helps nobody", async () => {
  const deviceId = "dev-long-folders", link = (path: unknown) => ask("POST", "agent/link", "", { deviceId, projectId: at.site, path });
  assert.equal((await ask("POST", "devices", "", { id: deviceId, name: "n".repeat(100) })).status, 200);
  assert.equal((await getDevice(deviceId))!.name, "n".repeat(80), "the name that a computer gives itself is no person's text");
  assert.equal((await link(folder(4096))).status, 200);
  assert.equal((await getDevice(deviceId))!.paths[at.site], folder(4096));
  await linkDevicePath(deviceId, at.site, "/Users/ada/site");
  const r = await link(folder(4097));
  assert.equal(r.status, 200, "the hooks go on: without this the conversations of that folder would stay on the computer");
  assert.match(String(r.body.repository), /^The path of this folder has more than 4,096 characters\. So it is not in Devices/);
  assert.deepEqual((await getDevice(deviceId))!.paths, { [at.site]: "/Users/ada/site" });
  assert.equal(cleanPath(folder(4097)), null);
  assert.equal((await ask("POST", "agent/link", "", { deviceId: "dev-unknown", projectId: at.site, path: folder(4097) })).status, 404);
});
