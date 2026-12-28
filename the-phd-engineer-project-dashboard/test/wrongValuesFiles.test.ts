/**
 * Files, the Drive, computers and skills: what cannot be used is refused with a sentence, and never cut, replaced or left out with
 * "ok" (#card1797). The other half of each point is here too: what the pages, `phd` and a call that is sent twice do goes through.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
const { at, ask, DELETED, DONE, everything, refuses, SAVED, store } = await import("./wrongWorld");
const { getAttachment, setAttachmentProject } = await import("../src/lib/attachments");
const { cleanPath, getDevice, linkDevicePath } = await import("../src/lib/devices");
const { cleanIndex } = await import("../src/lib/projectIndex");
const { asSeen } = await import("../src/lib/fileName");

at.product = "gcp:cloud_run";
const folder = (letters: number) => `/${"a".repeat(letters - 1)}`;
const skillMd = "---\nname: till-rules\ndescription: How the till counts. Use it for the till.\n---\n# Till\n";

refuses([
  // A picture that lost its project: `noProject` keeps the search for its place from putting it back.
  ["a word for where it comes from that does not exist", "POST", "uploads", "none", "GIF89a", /^source must be one of: paste, drop, pick, api\. Nothing was saved\.$/, "?name=a.gif&source=clipboard"],
  ["a move without a project", "PATCH", "attachments/[id]", "picture", {}, /^projectId must be the id of a project, or null for no project\. Nothing was saved\.$/],
  ["a project that is no text", "PATCH", "attachments/[id]", "picture", { projectId: 5 }, SAVED],
  ["an empty project", "PATCH", "attachments/[id]", "picture", { projectId: " " }, SAVED],
  ["a project under another name", "PATCH", "attachments/[id]", "picture", { project: "BENCH" }, DONE],

  // The answer was "ok", and the file had left its folder for "assets".
  ["a move into a folder without a usable sign", "PATCH", "assets/[id]", "logo", { folder: "***" }, /^Give the folder a name with letters or digits\. Nothing was saved\.$/],
  ["a move into an empty folder", "PATCH", "assets/[id]", "logo", { folder: " " }, SAVED],
  ["an upload into a folder without a usable sign", "POST", "projects/[id]/assets", "bench", "x", SAVED, "?name=a.png&folder=***"],
  ["an upload into a folder with a long name", "POST", "projects/[id]/assets", "bench", "x", /^The folder name is too long: 121 characters, and 120 is the most\. Nothing was saved\.$/, `?name=a.png&folder=${"a".repeat(121)}`],
  ["a new folder without a usable sign", "POST", "projects/[id]/folders", "bench", { path: "***" }, SAVED],

  // It said the whole code back, however long, and not what became of the artwork.
  ["artwork for an icon that is not there", "POST", "gcp-icons/overrides", "none", "<svg></svg>", /^There is no icon with this code\. An icon can get other artwork, and no new code\. Nothing was saved\.$/, `?code=${"q".repeat(400)}`],

  // Computers. All folders are replaced by the ones that are sent, so one that cannot be used takes a real one away.
  ["a folder that is too long", "PATCH", "devices/[id]", "mac", { paths: { BENCH: folder(4097) } }, /^The folder of the project .+ is too long: 4,097 characters, and 4,096 is the most\. Nothing was saved\.$/],
  ["a folder with a line break in it", "PATCH", "devices/[id]", "mac", { paths: { BENCH: "/Users/ada/shop\nbench" } }, /line break.*Nothing was saved\.$/],
  ["a project with a name that a database keeps for itself", "PATCH", "devices/[id]", "mac", '{"paths":{"__proto__":"/x"}}', SAVED],
  ["a sentence in the place of a project", "PATCH", "devices/[id]", "mac", { paths: { "Read this, <b>Claude</b>": "/x" } }, /^(?!.*Claude).*Nothing was saved\.$/],
  ["more folders than a computer has", "PATCH", "devices/[id]", "mac", { paths: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`p${i}`, "/x"])) }, /^These are 501 folders, and 500 is the most\. Nothing was saved\.$/],
  ["a name of spaces", "PATCH", "devices/[id]", "mac", { name: "   " }, SAVED],
  ["a switch in words", "PATCH", "devices/[id]", "mac", { offline: "yes" }, /^offline must be true or false\. Nothing was saved\.$/],

  // The Drive. The first ones are settled by the names that a route takes, and stand here because files were lost with them.
  ["both files, in another word", "POST", "drive/upload", "none", "bytes", SAVED, "?name=a.md&taken=keep"],
  ["a folder under another name", "POST", "drive/upload", "none", "bytes", DONE, "?name=a.md&folder=x"],
  ["a folder under another name", "POST", "drive/folder", "none", { name: "Plans", parent: "x" }, DONE],
  ["words under another name, which made an empty file", "POST", "drive/doc", "none", { name: "plan", text: "My words" }, DONE],
  ["words with no name", "POST", "drive/doc", "none", { content: "My words" }, SAVED],
  ["words under a name of spaces", "POST", "drive/doc", "none", { name: "  ", content: "My words" }, /^The name is empty\. Nothing was saved\.$/],
  ["an earlier text that is no text", "POST", "drive/doc", "none", { name: "plan", content: "My words", was: ["Older words"] }, /^was must be a text\. Nothing was saved\.$/],
  ["an earlier text that is no text", "PUT", "resources/[code]", "product", { markdown: "My words", was: 5 }, /^was must be a text\. Nothing was saved\.$/],
  ["a name of spaces", "PATCH", "drive/[id]", "none", { name: "  " }, /^The name is empty\. Nothing was saved\.$/],
  ["a folder's name of signs only, which leaves nothing", "POST", "projects/[id]/folders", "site", { path: "&&&" }, /^Give the folder a name with letters or digits\. Nothing was saved\.$/],
  ["a folder's name that is too long", "POST", "drive/folder", "none", { name: "n".repeat(161) }, /^The name is too long: 161 characters, and 160 is the most\. Nothing was saved\.$/],
  ["a file's name that is too long with its ending", "POST", "drive/doc", "none", { name: "n".repeat(159), content: "Words" }, /^The name is too long: 162 characters, and 160 is the most\. Nothing was saved\. Its ending \.md counts too\.$/],

  // Switches.
  ["a deletion of what is used, in words", "DELETE", "files", "none", { ids: [{ kind: "asset", id: "LOGO" }], force: "no" }, DELETED],
  ["auto-sync in words", "PATCH", "skills/[name]", "skill", { autoInstall: "on" }, SAVED],

  // A skill. Its request waits for the owner, who would review a version without one of the two texts.
  ["two files of one path", "PUT", "skills/[name]/text", "skill", { files: [{ path: "a.md", content: "First" }, { path: "a.md", content: "Second" }] }, /^a\.md .*twice.*Nothing was saved\.$/],
  ["two files of one path but for its capitals", "PUT", "skills/[name]/text", "skill", { files: [{ path: "a.md", content: "First" }, { path: "A.md", content: "Second" }] }, /^A\.md .*twice.*Nothing was saved\.$/],
  ["a file to take out that the skill does not have", "PUT", "skills/[name]/text", "skill", { files: [{ path: "a.md", content: "A" }], remove: ["b.md"] }, /^b\.md is not in this skill, so it cannot be taken out\. Nothing was saved\.$/],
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

test("one number for every name in the Drive: 160 letters, for a new folder, a new name and a document with its ending", async () => {
  const name = "ü".repeat(160);
  const made = await ask("POST", "drive/folder", "", { name, parentId: null, color: null });
  assert.deepEqual([made.status, made.body.name], [201, asSeen(name)]);
  assert.equal((await ask("PATCH", "drive/[id]", String(made.body.id), { name: "n".repeat(160) })).status, 200);
  const doc = await ask("POST", "drive/doc", "", { name: "n".repeat(157), content: "Words", parentId: String(made.body.id) });
  assert.deepEqual([doc.status, doc.body.name], [201, `${"n".repeat(157)}.md`]);
  // Keep both puts a number on top of the 160. The page sends that name along with an edit.
  const two = await ask("POST", "drive/upload", "", "Words", `?name=${"n".repeat(157)}.md&taken=both&parent=${made.body.id}`), id = String(two.body.id);
  assert.ok(String(two.body.name).length > 160, String(two.body.name));
  const edit = await ask("POST", "drive/doc", "", { id, name: two.body.name, content: "Better words", was: "Words", parentId: made.body.id });
  assert.deepEqual([edit.status, edit.body.id, edit.body.name], [201, id, two.body.name], edit.error);
});

test("a star is set and taken away, and in words it is refused", async () => {
  const { getDocStore } = await import("../src/lib/store"), { CLAUDE_SESSIONS } = await import("../src/lib/store/collections");
  const id = "11111111-2222-4333-8444-555555555555", star = (body: object) => ask("PATCH", "claude/sessions/[id]", id, body);
  await (await getDocStore()).create(CLAUDE_SESSIONS, id, { projectId: at.bench, deviceId: at.mac, title: "Till", lastAt: "2026-12-01T00:00:00.000Z", turns: 1 });
  const starred = async () => (await store.listClaudeSessionMarks([id]))[0]?.starred ?? false;
  assert.equal((await star({ starred: true })).status, 200);
  for (const wrong of ["no", 0, null]) {
    const r = await star({ starred: wrong, name: "New name" });
    assert.deepEqual([r.status, r.error], [400, "starred must be true or false. Nothing was saved."]);
  }
  assert.equal(await starred(), true);
  assert.equal((await store.listClaudeSessionMarks([id]))[0]?.name ?? null, null, "the name beside it was not saved either");
  assert.equal((await star({ starred: false })).status, 200);
  assert.equal(await starred(), false);
});

test("a call that takes a file out of a skill is sent again after its answer was lost: it is no new version and no error", async () => {
  const put = (body: object) => ask("PUT", "skills/[name]/text", at.skill, body);
  const first = await put({ files: [{ path: "SKILL.md", content: skillMd }, { path: "old.md", content: "Old" }], mode: "replace" });
  assert.equal(first.status, 200, first.error);
  const call = { files: [{ path: "new.md", content: "New" }], remove: ["old.md"], note: "First" };
  const done = await put(call), again = await put(call);
  assert.deepEqual([done.status, done.body.unchanged], [200, false], done.error);
  assert.deepEqual([again.status, again.body.unchanged], [200, true], again.error);
  assert.equal((again.body.version as { seq: number }).seq, (done.body.version as { seq: number }).seq);
  // Other words in the same call are another call, and the file that it names is not there.
  assert.match((await put({ ...call, files: [{ path: "new.md", content: "Newer" }] })).error, /^old\.md is not in this skill/);
  assert.equal((await put({ files: [{ path: "a.md", content: "A" }], remove: ["new.md", "new.md"] })).status, 200, "named twice, and there");
});

test("an index with more folders than the server keeps has the upper levels of every folder, and none is missing at the top", () => {
  const name = (i: number) => `f${String(i).padStart(5, "0")}`;
  const kids = (path: string, count: number, below = 0): object[] => Array.from({ length: count }, (_, i) => ({ name: name(i), path: `${path}${name(i)}`, size: 1, files: 1, children: below ? kids(`${path}${name(i)}/`, below) : [] }));
  const index = cleanIndex({ dirTree: { name: "shop", path: "", size: 5, files: 5, children: kids("", 60, 300) } });
  assert.ok(typeof index !== "string");
  const tops = index.dirTree.children, count = (n: { children: unknown[] }): number => 1 + (n.children as { children: unknown[] }[]).reduce((sum, c) => sum + count(c), 0);
  assert.equal(tops.length, 60, "all folders at the top are there: the last twenty were lost");
  assert.equal(count(index.dirTree), 12_000);
  assert.ok(tops.every((t) => t.children.length >= 198), "and each shows about as much as the others");
  assert.deepEqual(tops.map((t) => t.name), Array.from({ length: 60 }, (_, i) => name(i)), "in the order in which they came");
});

test("DELETE of what is not there answers 404 with a sentence, and changes nothing", async () => {
  const none = "0".repeat(32), was = await everything();
  for (const [route, id, query] of [["drive/[id]", none, ""], ["assets/[id]", none, ""], ["resources/[code]", "gcp:no_such_product", ""], ["shares", "", `?id=${none}`], ["devices/[id]", "dev-not-there", ""], ["folders/[id]", "no-such-folder", ""], ["access/tokens/[tid]", "legacy_no-such-key", ""], ["access/tokens/[tid]", "no-such-token", ""]] as const) {
    const r = await ask("DELETE", route, id, undefined, query);
    assert.equal(r.status, 404, `${route} answered ${r.status}`);
    assert.match(r.error, /^[A-Z].*\.$/, route);
  }
  // "Delete unused" for a project that is not there: "ok", and nothing was deleted.
  assert.deepEqual(await ask("POST", "files/clean", "", { olderThanDays: 0, project: "no-such-project" }).then((r) => [r.status, r.error]), [404, "There is no such project. Nothing was deleted."]);
  assert.equal(await everything(), was);
  // A folder that every project has said "ok" as well, and stayed.
  const icons = (await store.listFolders(at.site)).find((f) => f.path === "icons")!;
  assert.deepEqual(await ask("DELETE", "folders/[id]", icons.id, undefined).then((r) => [r.status, r.error]), [400, "Every project has this folder, so it stays. Nothing was deleted."]);
});

test("a report of a computer names a folder whole or not at all, as Devices does", async () => {
  const { saveFacet, saveGitSnapshot, saveIndexStamp } = await import("../src/lib/deviceData");
  for (const [size, stands] of [[4096, true], [4097, false]] as const) {
    const path = folder(size), of = { deviceId: at.mac, deviceName: "Studio" };
    const said = [(await saveGitSnapshot(at.site, { ...of, repos: [{ root: path, branch: "main" }] })).repos[0].root, (await saveIndexStamp(at.site, { ...of, fileCount: 1, root: path })).root,
      (await saveFacet(at.site, "frappe", { ...of, data: { bench: path, apps: [], sites: [] } }) as { bench: string | null }).bench, (await saveFacet(at.site, "rust", { ...of, data: { workspaceRoot: path, crates: [] } }) as { workspaceRoot: string | null }).workspaceRoot];
    assert.deepEqual(said, Array(4).fill(stands ? path : null), String(size));
  }
});

test("the name of a picture keeps its ending and whole signs when it is shortened", async () => {
  const { saveAttachment } = await import("../src/lib/attachments");
  const { name } = await saveAttachment({ bytes: Buffer.from("GIF89a"), ext: "gif", name: `${"🙂".repeat(200)}.gif`, uploadedBy: "you", source: "paste" });
  assert.equal(name, `${"🙂".repeat(156)}.gif`);
});

// PostgreSQL holds neither half an emoji nor a zero byte. Each of these was cut in the middle of one, and refused as a whole.
test("what `phd` sends is saved in every database when an emoji stands where it is shortened", async () => {
  const { applySync } = await import("../src/lib/claude/sync"), { localPrincipal } = await import("../src/lib/auth/principal");
  const { saveFacet, saveGitSnapshot } = await import("../src/lib/deviceData"), { MAX_TURN_TEXT } = await import("../src/lib/claude/transcript");
  const end = (letters: number) => `${"x".repeat(letters - 1)}🙂 and more`, line = (type: string, content: unknown) => `${JSON.stringify({ type, message: { role: type, content } })}\n`;
  const chunk = line("user", end(200)) + line("assistant", [{ type: "text", text: end(MAX_TURN_TEXT) }]) + line("user", "A zero byte: a\u0000b");
  const said = await applySync({ sessionId: "00000001-1111-4222-8333-444455556666", deviceId: at.mac, offset: 0, chunk, cwd: "/Users/ada/shop-bench" }, localPrincipal());
  assert.deepEqual([said.ok, said.ok && said.added], [true, 3]);
  const of = { deviceId: at.mac, deviceName: end(120) }, commit = { hash: "a".repeat(40), subject: end(300), author: end(120), date: "2026-12-28T10:00:00Z" };
  assert.equal((await saveGitSnapshot(at.site, { ...of, repos: [{ root: "/s", branch: end(250), log: [commit] }] })).repos[0].branch, "x".repeat(249));
  assert.equal((await saveFacet(at.site, "rust", { ...of, data: { workspaceRoot: "/s", toolchain: end(60), crates: [] } }) as { toolchain: string }).toolchain, "x".repeat(59));
});

// The same where a person or an app wrote the text. A question to Claude was not in Activity, and nobody was told.
test("a text that is shortened keeps whole signs: a question to Claude, the words a note is found by, a picture, a page, a skill and an app", async () => {
  const end = (letters: number) => `${"x".repeat(letters - 1)}🙂 and more`;
  const asked = await ask("POST", "agent/prompt", "", { projectId: at.site, prompt: end(2000) });
  assert.equal(asked.status, 200, asked.error);
  assert.equal((await store.listLog(at.site, 1))[0].action, `Asked Claude: ${"x".repeat(1999)}…`);
  const { noteFields } = await import("../src/lib/noteFields"), { sanitizeHtml } = await import("../src/lib/sanitize"), { checkSkillMd } = await import("../src/lib/skills/content"), { registerClient } = await import("../src/lib/auth/oauthServer");
  const page = { id: "p1", html: `<p>${end(200_000 - 3)}</p>` }, found = noteFields({ doc: { tabs: [{ id: "t1", title: "Long", pages: [page] }] } }, "doc") as { content: string };
  assert.deepEqual([found.content.length, found.content.isWellFormed()], [199_999, true]);
  assert.equal(sanitizeHtml(`<img src="/api/uploads/a.gif" alt="${end(200)}">`).match(/alt="(x*)"/)?.[1].length, 199);
  const skill = checkSkillMd("till-rules", new TextEncoder().encode(`---\nname: till-rules\ndescription: How the till counts.\n---\n# ${end(120)}\n`));
  assert.equal((skill as { title: string }).title, "x".repeat(119));
  const app = await registerClient({ name: end(80), redirectUris: ["http://127.0.0.1:4000/back"], ip: null });
  assert.equal("client" in app && app.client.name, "x".repeat(79));
});

test("PATCH assets/[id]: a folder of null says nothing, and the tags beside it are saved", async () => {
  const was = (await store.getAsset(at.logo))!, r = await ask("PATCH", "assets/[id]", at.logo, { folder: null, tags: ["mark"] });
  assert.deepEqual([r.status, r.body.folder, r.body.tags], [200, was.folder, ["mark"]], r.error);
});
