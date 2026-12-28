/**
 * A value that a route could not use was replaced or left out, and the answer was "ok" (#card1797). "a year" for the age of
 * unused pictures deleted them all at once, and a key asked for with the permission "readonly" could write. Every row below is
 * refused with a sentence that says what happened to it, and everything that is stored is as before.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
const { at, ask, DELETED, documents, DONE, refuses, SAVED, store } = await import("./wrongWorld");
type Row = import("./wrongWorld").Row;
const { listLiveTokens } = await import("../src/lib/auth/tokens");
const { saveFacet, saveGitSnapshot } = await import("../src/lib/deviceData");
const { getAttachment } = await import("../src/lib/attachments");
const { getDevice } = await import("../src/lib/devices");
const { SKILL_LIMITS } = await import("../src/lib/skills/contract");

refuses([
  ["an age in words", "POST", "files/clean", "none", { olderThanDays: "a year" }, /^olderThanDays must be a whole number.*Nothing was deleted\.$/],
  ["an age below zero", "POST", "files/clean", "none", { olderThanDays: -1 }, DELETED],
  ["half a day, which became 0", "POST", "files/clean", "none", { olderThanDays: 0.5 }, DELETED],
  ["an age of null, which became 0", "POST", "files/clean", "none", { olderThanDays: null }, DELETED],
  ["a project that is no text, which meant all", "POST", "files/clean", "none", { olderThanDays: 0, project: 5 }, DELETED],
  ["an empty project, which meant all", "POST", "files/clean", "none", { olderThanDays: 0, project: "" }, DELETED],
  ["days in words", "PUT", "files/settings", "none", { attachmentRetentionDays: "soon" }, SAVED],
  ["more days than ten years", "PUT", "files/settings", "none", { binRetentionDays: 4000 }, SAVED],
  ["files that are no list", "DELETE", "files", "none", { ids: "all" }, DELETED],
  ["a file of an unknown kind", "DELETE", "files", "none", { ids: [{ kind: "asset", id: "x" }, { kind: "picture", id: "x" }] }, /^File 2 of the list.*Nothing was deleted\.$/],
  ["a file without an id", "DELETE", "files", "none", { ids: [{ kind: "asset" }] }, DELETED],
  ["more files than one call takes", "DELETE", "files", "none", { ids: Array.from({ length: 1001 }, () => ({ kind: "asset", id: "x" })) }, DELETED],
  ["a permission that does not exist", "POST", "access/tokens", "none", { name: "CI", scope: "readonly" }, /read, write, admin.*Nothing was saved\.$/],
  ["an end in words", "POST", "access/tokens", "none", { name: "CI", expiresInDays: "30 days" }, SAVED],
  ["an end after eleven years", "POST", "access/tokens", "none", { name: "CI", expiresInDays: 4000 }, SAVED],
  ["a role that does not exist", "POST", "access/invites", "none", { email: "eve@example.com", role: "admin" }, SAVED],
  ["a role that does not exist", "PATCH", "access/users/[id]", "bob", { role: "admin" }, SAVED],
  ["a switch in words", "PATCH", "access/users/[id]", "bob", { disabled: "yes" }, SAVED],
  ["a name that is no text", "PATCH", "access/users/[id]", "bob", { role: "owner", name: 5 }, SAVED],
  ["a move and an edit in one", "PATCH", "cards/[id]", "card", { toColumnId: "OTHER", title: "New words" }, /^A move and an edit are two calls: send title.*Nothing was saved\.$/],
  ["a place in words", "PATCH", "cards/[id]", "card", { toColumnId: "OTHER", toPosition: "top" }, /The card was not moved\.$/],
  ["a place below zero", "PATCH", "cards/[id]", "card", { toColumnId: "OTHER", toPosition: -1 }, /The card was not moved\.$/],
  ["a priority that does not exist", "PATCH", "cards/[id]", "card", { priority: "critical" }, /high, medium, low.*Nothing was saved\.$/],
  ["a kind that does not exist", "PATCH", "cards/[id]", "card", { kind: "story" }, SAVED],
  ["tags that are no list", "PATCH", "cards/[id]", "card", { tags: "till" }, SAVED],
  ["a priority that does not exist", "POST", "cards", "none", { columnId: "LANE", title: "New", priority: "urgent" }, SAVED],
  ["a kind that does not exist", "POST", "cards", "none", { columnId: "LANE", title: "New", kind: "chore" }, SAVED],
  ["a folder that is not a whole path", "PATCH", "devices/[id]", "mac", { paths: { BENCH: "~/shop-bench" } }, /its whole path.*Nothing was saved\.$/],
  ["folders that are no list of projects", "PATCH", "devices/[id]", "mac", { paths: ["/Users/ada/shop"] }, SAVED],
  ["more folders than a computer has", "PATCH", "devices/[id]", "mac", { paths: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`p${i}`, "/x"])) }, SAVED],
  ["a name that is too long", "PATCH", "devices/[id]", "mac", { name: "x".repeat(81) }, SAVED],
  ["a switch in words", "PATCH", "devices/[id]", "mac", { name: "New name", offline: "yes" }, SAVED],
  ["a misspelt field of a feature", "PUT", "projects/[id]/features", "bench", { docs: { till: { purpos: "Counts" } } }, /purpose, useCases, navigation, and not purpos\. Nothing was saved\.$/],
  ["a feature that is no object", "PUT", "projects/[id]/features", "bench", { docs: { till: "Counts" } }, SAVED],
  ["another kind for a page", "PATCH", "docs/[id]", "doc", { title: "New", kind: "user" }, SAVED],
  ["another app for a page", "PATCH", "docs/[id]", "doc", { title: "New", app: "shop" }, SAVED],
  ["a title that is no text", "PATCH", "docs/[id]", "doc", { title: 5, content: "New" }, SAVED],
  ["a way to merge that does not exist", "POST", "projects/[id]/git", "bench", { action: "pr-merge", number: 7, method: "fast" }, /squash, merge, rebase.*Nothing was saved\.$/],
  ["a title that is no text", "POST", "projects/[id]/git", "bench", { action: "pr-create", title: 5, base: "main" }, SAVED],
  ["a colour for a lane that is there", "PATCH", "columns/[id]", "lane", { title: "New", color: "red" }, SAVED],
  ["other words for an item of the roadmap", "PATCH", "roadmap/[id]", "plan", { status: "done", title: "New" }, SAVED],
  ["a note of a skill that is too long", "PUT", "skills/[name]/text", "skill", { note: "n".repeat(SKILL_LIMITS.noteChars + 1), files: [{ path: "a.md", content: "A" }] }, SAVED],
  ["a file that the skill does not have", "PUT", "skills/[name]/text", "skill", { mode: "merge", remove: ["references/old.md"], files: [{ path: "a.md", content: "A" }] }, /^references\/old\.md is not in this skill.*Nothing was saved\.$/],
  // An app that the bench does not have, in every place that takes one. "Shop" is the usual mistake for `shop`.
  ...([
    ["projects/[id]/memory", "POST", { content: "A fact" }], ["projects/[id]/roadmap", "POST", { title: "Later" }], ["projects/[id]/sop", "POST", { text: "Test it" }],
    ["projects/[id]/docs", "POST", { title: "New", content: "Words" }], ["projects/[id]/notes", "POST", { title: "New", content: "Words" }], ["projects/[id]/template", "PUT", { before: "Begin" }],
  ] as const).flatMap(([route, method, body]) => [
    [`an app that the bench does not have (${route})`, method, route, "bench", { ...body, app: "Shop" }, /^The app "Shop" is not in this project\. Nothing was saved\. It has shop, frappe\./],
    [`an app in a project without apps (${route})`, method, route, "site", { ...body, app: "shop" }, /because it has no apps\. Leave the app out\. Nothing was saved\.$/],
  ] as Row[]),
  ["an app that the bench does not have", "POST", "cards", "none", { projectId: "BENCH", title: "New", app: "Shop" }, /^The app "Shop" is not in this project\./],
  ["an app that the bench does not have", "PATCH", "cards/[id]", "card", { app: "Shop" }, /^The app "Shop" is not in this project\./],
  ["an app that the bench does not have", "PUT", "projects/[id]/features", "bench", { docs: { till: { purpose: "Counts" } } }, /^The app "Shop" is not in this project\./, "?app=Shop"],
  ["an app that the bench does not have", "POST", "projects/[id]/assets", "bench", "bytes", /^The app "Shop" is not in this project\./, "?name=a.png&app=Shop"],
  ["an app that the bench does not have", "POST", "projects/[id]/connections", "bench", { app: "Shop", connectedId: "SITE" }, /^The app "Shop" is not in this project\./],
  ["an app at the other end that is not there", "POST", "projects/[id]/connections", "bench", { app: "shop", connectedId: "SITE", connectedApp: "till" }, /^The app "till" is not in Site, because it has no apps\./],
  ["a name that no app can have", "POST", "projects/[id]/memory", "bench", { content: "A fact", app: "my-shop" }, /letters, digits and _ only.*Nothing was saved\.$/],
  // A part of the address under another name, or an empty one: the wider thing happened, or the name was not asked for.
  ["one entry of the Bin in the address", "DELETE", "trash", "none", undefined, /^This empties the whole Bin.*Nothing was deleted\.$/, "?id=x"],
  ["one entry of the Bin in a body", "DELETE", "trash", "none", { id: "x" }, DELETED],
  ["a person under a wrong name", "DELETE", "access/sessions", "none", undefined, /^This address does not know `userId`\. It takes user\. Nothing was done\.$/, "?userId=x"],
  ["no person", "DELETE", "access/sessions", "none", undefined, /^`user` has no value\. Nothing was done\.$/, "?user="],
  ["everybody in other words", "DELETE", "access/clients/[clientId]", "none", undefined, /^all takes 1.*Nothing was done\.$/, "?all=true"],
  ["an app under a wrong name", "DELETE", "projects/[id]/template", "bench", undefined, DONE, "?App=shop"],
  ["an app without its name", "DELETE", "projects/[id]/template", "bench", undefined, DONE, "?app="],
  ["an app under a wrong name", "PUT", "projects/[id]/features", "bench", { docs: { till: { purpose: "Counts" } } }, DONE, "?App=shop"],
  ["one app of a project", "DELETE", "projects/[id]", "bench", undefined, DONE, "?app=shop"],
  ["the version of a page under a wrong name", "DELETE", "docs/[id]", "doc", undefined, DONE, "?Base=x"],
  ["a folder under a wrong name", "POST", "drive/upload", "none", "bytes", /^This address does not know `parentId`\. It takes parent, name, taken\./, "?name=a.md&parentId=x"],
  ["both files, written with a capital", "POST", "drive/upload", "none", "bytes", /^taken must be one of: both, replace\. Nothing was saved\.$/, "?name=a.md&taken=Both"],
  ["both files, written with a capital", "POST", "projects/[id]/assets", "bench", "bytes", SAVED, "?name=a.png&taken=Both"],
  ["a project under a wrong name", "POST", "uploads", "none", "GIF89a", DONE, "?name=a.gif&projectId=x"],
  // The same in a body, where the most was lost. `test/unreadableBody.test.ts` sends one to every route.
  ["a project under a wrong name, which meant all", "POST", "files/clean", "none", { olderThanDays: 0, projectId: "BENCH" }, /^This address does not know `projectId`\. It takes project, olderThanDays\. Nothing was done\.$/],
  ["permissions under a wrong name", "POST", "access/tokens", "none", { name: "CI", scopes: ["read"] }, DONE],
]);

test("no key was made on the way", async () => {
  assert.deepEqual((await listLiveTokens({})).tokens, []);
});

test("what is right goes through, also in the ways that worked before", async () => {
  const key = (body: object) => ask("POST", "access/tokens", "", { name: "CI", ...body });
  const made = [await key({}), await key({ scope: "read", expiresInDays: 30 }), await key({ expiresInDays: null }), await key({ expiresInDays: 0 }), await key({ expiresInDays: "90" })];
  const tokens = made.map((r) => { assert.equal(r.status, 201, r.error); return r.body.token as { scopes: string[]; expiresAt: string | null }; });
  assert.deepEqual(tokens.map((t) => [t.scopes.includes("write"), t.expiresAt ? Math.round((Date.parse(t.expiresAt) - Date.now()) / 86_400_000) : null]), [[true, null], [false, 30], [true, null], [true, null], [true, 90]]);

  assert.equal((await ask("PATCH", "cards/[id]", at.card, { toColumnId: at.other, toPosition: "end", app: "shop" })).status, 200, "a move may name the app of the briefing");
  assert.equal((await ask("PATCH", "cards/[id]", at.card, { toColumnId: at.lane })).status, 200, "without a place the card goes to the top");
  assert.equal((await ask("PATCH", "cards/[id]", at.card, { priority: "", kind: null })).status, 200, "empty clears");
  assert.deepEqual([(await store.getCard(at.card))!.priority, (await store.getCard(at.card))!.kind], [null, null]);
  assert.equal((await ask("PATCH", "docs/[id]", at.doc, { title: "A better page", kind: "dev", app: "" })).status, 200, "what the page is already is no change");
  assert.equal((await ask("PATCH", "devices/[id]", at.mac, { name: "Desk", paths: { [at.bench]: "/Users/ada/work/shop-bench" } })).status, 200);
  assert.deepEqual((await getDevice(at.mac))!.paths, { [at.bench]: "/Users/ada/work/shop-bench" });
});

test("a card keeps an app that its bench has lost, and a bench that no computer reported takes any app", async () => {
  await saveFacet(at.bench, "frappe", { deviceId: "d1", deviceName: "Laptop", data: { bench: "/bench", sites: [], apps: [{ name: "frappe", core: true }, { name: "stock" }] } });
  assert.equal((await ask("PATCH", "cards/[id]", at.card, { title: "Another title", app: "shop" })).status, 200);
  const fresh = await store.createProject({ name: "From a phone", slug: "fresh" });
  await store.updateProject(fresh.id, { framework: "frappe" });
  assert.equal((await ask("POST", "projects/[id]/memory", fresh.id, { content: "A fact", app: "shop" })).status, 201);
});

test("an app of any computer counts, and so does the project's own one: two people have other apps in their benches", async () => {
  const two = await store.createProject({ name: "Two benches", slug: "two" }), fact = (app: string) => ask("POST", "projects/[id]/memory", two.id, { content: "A fact", app });
  await store.updateProject(two.id, { framework: "frappe", frappeApp: "till" });
  await store.setAppAccount(two.id, "loans", { repoUrl: "https://github.com/example/loans", forgeCredentialId: "a-saved-account" });
  for (const [deviceId, names] of [["d1", ["frappe", "shop"]], ["d2", ["frappe", "hr_tools"]]] as const) {
    await saveGitSnapshot(two.id, { deviceId, repos: names.map((app) => ({ root: `apps/${app}`, app, branch: "main" })) });
    await saveFacet(two.id, "frappe", { deviceId, deviceName: deviceId, data: { bench: "/bench", sites: [], apps: names.map((name) => ({ name, core: name === "frappe" })) } });
  }
  // The second computer sent its list last. `till` is the project's own app, and no list names it: `phd` lists no link to a folder elsewhere.
  for (const app of ["hr_tools", "shop", "till", "loans"]) assert.equal((await fact(app)).status, 201, app);
  assert.equal((await fact("Shop")).error, 'The app "Shop" is not in this project. Nothing was saved. It has till, hr_tools, frappe, shop, loans. Is the app new? Then run `phd index` in its bench, or leave the app out.');
  await store.updateProject(two.id, { framework: "nextjs" });
  assert.equal((await fact("shop")).status, 201, "the apps are still there after the kind of the project was changed by mistake");
});

test("a picture gets its folder and its tags in one call: the tags were left out", async () => {
  const r = await ask("PATCH", "assets/[id]", at.logo, { folder: "brand", tags: ["logo"] });
  assert.equal(r.status, 200, r.error);
  const now = (await store.getAsset(at.logo))!;
  assert.deepEqual([now.folder, now.tags, r.body.folder, r.body.tags], ["brand", ["logo"], "brand", ["logo"]]);
});

test("a new purpose leaves the use cases of a feature, null takes a field away, and a feature that is not there is named", async () => {
  await saveFacet(at.bench, "frappe", { deviceId: "d1", deviceName: "Laptop", data: { bench: "/bench", sites: [], apps: [{ name: "shop", modules: ["till", "stock"] }] } });
  const put = (docs: object) => ask("PUT", "projects/[id]/features", at.bench, { docs }, "?app=shop");
  assert.equal((await put({ till: { purpose: "Counts", useCases: ["Sell"], navigation: "Desk" } })).body.notShown, undefined);
  const next = await put({ till: { purpose: "Counts the day", navigation: null }, tills: { purpose: "Misspelt" } });
  assert.deepEqual((next.body.docs as Record<string, unknown>).till, { purpose: "Counts the day", useCases: ["Sell"] });
  assert.deepEqual(next.body.notShown, ["tills"]);
});

test("the note of a skill is kept whole up to its limit, and the picture that nobody shows was there all the time", async () => {
  const note = "n".repeat(SKILL_LIMITS.noteChars);
  const r = await ask("PUT", "skills/[name]/text", at.skill, { note, mode: "merge", files: [{ path: "a.md", content: "A" }] });
  assert.equal(r.status, 200, r.error);
  assert.match(JSON.stringify(await documents()), new RegExp(`"note":"${note}"`));
  assert.ok(await getAttachment(at.picture));
  assert.equal((await ask("POST", "files/clean", "", { olderThanDays: "0" })).body.deleted, 1, "digits in quotes are a number");
});
