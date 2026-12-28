/**
 * A value that a route could not use was replaced or left out, and the answer was "ok" (#card1797). "a year" for the age of
 * unused pictures deleted them all at once, and a key asked for with the permission "readonly" could write. Every row below is
 * refused with a sentence that says what happened to it, and everything that is stored is as before.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "phd-wrong-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-wrong-values";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { createUser } = await import("../src/lib/auth/users");
const { listLiveTokens } = await import("../src/lib/auth/tokens");
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { saveFacet } = await import("../src/lib/deviceData");
const { getAttachment, saveAttachment } = await import("../src/lib/attachments");
const { getDevice, registerDevice } = await import("../src/lib/devices");
const { localPrincipal } = await import("../src/lib/auth/principal");
const { SKILL_LIMITS } = await import("../src/lib/skills/contract");

const store = await getStore();
const ada = (await createUser({ email: "ada@example.com", name: "Ada", role: "owner", passwordHash: null }))!;
const signed = signPrincipal({ kind: "user", userId: ada.id, name: ada.name, email: ada.email, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
const at: Record<string, string> = { none: "" };
type Reply = { status: number; error: string; body: Record<string, unknown> };

/** Calls the route as Ada, who may do everything. `query` stands behind the address. */
async function ask(method: string, route: string, id: string, sent: unknown, query = ""): Promise<Reply> {
  const handler = (await import(`../src/app/api/${route}/route`))[method] as (r: Request, c: unknown) => Promise<Response>;
  const req = new Request(`http://localhost:4300/api/${route.replace(/\[\w+\]/, encodeURIComponent(id))}${query}`,
    { method, headers: { "content-type": "application/json", [PRINCIPAL_HEADER]: signed }, body: typeof sent === "string" ? sent : JSON.stringify(sent) });
  const r = await handler(req, { params: Promise.resolve({ id, name: id }) });
  const body = await r.json() as Record<string, unknown>;
  return { status: r.status, error: String(body.error ?? (body.message ?? "")), body };
}

before(async () => {
  const bench = await store.createProject({ name: "Shop bench", slug: "bench" }), site = await store.createProject({ name: "Site", slug: "site" });
  await store.updateProject(bench.id, { framework: "frappe" });
  await store.updateProject(site.id, { framework: "nextjs" });
  await saveFacet(bench.id, "frappe", { deviceId: "d1", deviceName: "Laptop", data: { bench: "/bench", sites: [], apps: [{ name: "frappe", core: true }, { name: "shop", modules: ["till", "stock"] }] } });
  const lanes = await store.listColumns((await store.listBoards(bench.id))[0].id);
  const card = await store.createCard({ columnId: lanes[0].id, title: "A card", priority: "high", tags: ["till"], appRef: "shop" });
  const doc = await store.createDoc({ projectId: bench.id, kind: "dev", title: "A page", content: "Words", appRef: null });
  const plan = await store.addRoadmapItem({ projectId: bench.id, title: "Later", detail: "Words", status: "planned", appRef: null });
  const logo = await store.upsertAsset({ projectId: bench.id, folder: "assets", name: "logo.png", key: "k", contentType: "image/png", size: 1 });
  const picture = await saveAttachment({ bytes: Buffer.from("GIF89a-nobody-shows-this"), ext: "gif", name: "loose.gif", uploadedBy: "you", source: "paste" });
  await registerDevice({ id: "dev-made-up-mac", name: "Studio", agentVersion: "0.3.9" }, localPrincipal());
  const { linkDevicePath } = await import("../src/lib/devices");
  await linkDevicePath("dev-made-up-mac", bench.id, "/Users/ada/shop-bench");
  const bob = (await createUser({ email: "bob@example.com", name: "Bob", role: "member", passwordHash: null }))!;
  Object.assign(at, { bench: bench.id, site: site.id, lane: lanes[0].id, other: lanes[1].id, card: card.id, doc: doc.id, plan: plan.id, logo: logo.id, picture: picture.id, mac: "dev-made-up-mac", bob: bob.id, skill: "till-rules" });
  const made = await ask("PUT", "skills/[name]/text", at.skill, { files: [{ path: "SKILL.md", content: "---\nname: till-rules\ndescription: How the till counts. Use it for the till.\n---\n# Till\n" }] });
  assert.equal(made.status, 200, made.error);
});
after(async () => { await resetStores(); rmSync(dir, { recursive: true, force: true }); });

/** All documents, in every database: each named collection, and the ones that have a part for each project, computer or skill. */
async function documents(): Promise<[name: string, rows: unknown[]][]> {
  const docs = await getDocStore(), parts = [at.bench, at.site, at.mac, at.skill];
  const all = await import("../src/lib/store/collections"), inParts = Object.values(all).filter((c) => typeof c === "function");
  const names = [...all.FLAT_COLLECTIONS, ...inParts.flatMap((name) => parts.map((part) => name(part)))];
  const found = await Promise.all(names.map(async (name): Promise<[string, unknown[]]> => [name, await docs.query(name)]));
  return found.filter(([, rows]) => rows.length);
}
/** Everything that is stored: the rows of all tables, all documents, and the files. */
async function everything(): Promise<string> {
  const { d } = store as unknown as { d: import("../src/lib/store/rows").RowDriver & { tables(): Promise<string[]> } };
  const tables = await Promise.all((await d.tables()).map(async (name) => [name, await d.find(name, {})]));
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => [f.name, readFileSync(join(f.parentPath, f.name), "base64")]);
  return JSON.stringify([tables, await documents(), files]);
}

const SAVED = /Nothing was saved\.$/, DELETED = /Nothing was deleted\.$/;
/** What it is, method, route, the name of the id in `at`, the body, and what the sentence says. */
const REFUSED: [what: string, method: string, route: string, id: string, body: unknown, says: RegExp, query?: string][] = [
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
    [`an app that the bench does not have (${route})`, method, route, "bench", { ...body, app: "Shop" }, /^The app "Shop" is not in this project\. Nothing was saved\. It has frappe, shop\./],
    [`an app in a project without apps (${route})`, method, route, "site", { ...body, app: "shop" }, /because it has no apps\. Leave the app out\. Nothing was saved\.$/],
  ] as [string, string, string, string, unknown, RegExp][]),
  ["an app that the bench does not have", "POST", "cards", "none", { projectId: "BENCH", title: "New", app: "Shop" }, /^The app "Shop" is not in this project\./],
  ["an app that the bench does not have", "PATCH", "cards/[id]", "card", { app: "Shop" }, /^The app "Shop" is not in this project\./],
  ["an app that the bench does not have", "PUT", "projects/[id]/features", "bench", { docs: { till: { purpose: "Counts" } } }, /^The app "Shop" is not in this project\./, "?app=Shop"],
  ["an app that the bench does not have", "POST", "projects/[id]/assets", "bench", "bytes", /^The app "Shop" is not in this project\./, "?name=a.png&app=Shop"],
  ["an app that the bench does not have", "POST", "projects/[id]/connections", "bench", { app: "Shop", connectedId: "SITE" }, /^The app "Shop" is not in this project\./],
  ["an app at the other end that is not there", "POST", "projects/[id]/connections", "bench", { app: "shop", connectedId: "SITE", connectedApp: "till" }, /^The app "till" is not in Site, because it has no apps\./],
  ["a name that no app can have", "POST", "projects/[id]/memory", "bench", { content: "A fact", app: "my-shop" }, /letters, digits and _ only.*Nothing was saved\.$/],
];
/** The body with the ids that `before` made. */
const filled = (body: unknown) => (typeof body === "string" ? body : JSON.parse(JSON.stringify(body).replace(/"(OTHER|LANE|BENCH|SITE)"/g, (_, name: string) => JSON.stringify(at[name.toLowerCase()]))));

let now = "";     // what the test before found at its end: reading all of it takes a moment in a real database
for (const [what, method, route, id, body, says, query] of REFUSED) test(`${method} ${route}: ${what} is refused, and nothing changes`, async () => {
  const was = now || await everything();
  const r = await ask(method, route, at[id], filled(body), query);
  assert.ok(r.status === 400 || r.status === 413, `answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.match(r.error, says);
  assert.ok(r.error.length < 300, "`phd` cuts a sentence after 300 characters");
  // The number of tries to make a key is counted, and given back. That is no change of the workspace.
  now = await everything();
  if (route !== "access/tokens") assert.equal(now, was);
});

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
