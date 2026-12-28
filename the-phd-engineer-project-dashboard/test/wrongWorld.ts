/**
 * The workspace that `wrongValues*.test.ts` share (#card1797): a bench, a project without apps, and one of each thing that a route
 * can change. `refuses` makes a test of each row: the route says what happened, and everything that is stored is as before.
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
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { saveFacet } = await import("../src/lib/deviceData");
const { saveAttachment } = await import("../src/lib/attachments");
const { registerDevice } = await import("../src/lib/devices");
const { localPrincipal } = await import("../src/lib/auth/principal");

export const store = await getStore();
const ada = (await createUser({ email: "ada@example.com", name: "Ada", role: "owner", passwordHash: null }))!;
const signed = signPrincipal({ kind: "user", userId: ada.id, name: ada.name, email: ada.email, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
/** The ids of the things, by name. In a body they stand as "BENCH", "SITE", "LANE" and so on. */
export const at: Record<string, string> = { none: "" };
type Reply = { status: number; error: string; body: Record<string, unknown> };

/** Calls the route as Ada, who may do everything. `query` stands behind the address. */
export async function ask(method: string, route: string, id: string, sent: unknown, query = ""): Promise<Reply> {
  const handler = (await import(`../src/app/api/${route}/route`))[method] as (r: Request, c: unknown) => Promise<Response>;
  const req = new Request(`http://localhost:4300/api/${route.replace(/\[\w+\]/, encodeURIComponent(id))}${query}`,
    { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", [PRINCIPAL_HEADER]: signed }, body: typeof sent === "string" ? sent : JSON.stringify(sent) });
  const r = await handler(req, { params: Promise.resolve({ id, name: id, code: id, clientId: id, tid: id }) });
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
  // Something that a wide deletion would take: an entry in the Bin, and the standing prompt of the whole bench.
  await store.deleteMemory((await store.addMemory({ projectId: bench.id, content: "An old fact", author: "you", appRef: null })).id);
  const words = await ask("PUT", "projects/[id]/template", bench.id, { before: "Read the rules first." });
  assert.equal(words.status, 200, words.error);
  const made = await ask("PUT", "skills/[name]/text", at.skill, { files: [{ path: "SKILL.md", content: "---\nname: till-rules\ndescription: How the till counts. Use it for the till.\n---\n# Till\n" }] });
  assert.equal(made.status, 200, made.error);
});
after(async () => { await resetStores(); rmSync(dir, { recursive: true, force: true }); });

/**
 * All documents, in every database: each named collection, and the ones that have a part for each project, computer or skill.
 * Without the counters of tries: a refused one is counted and given back, and that is no change of the workspace.
 */
export async function documents(): Promise<[name: string, rows: unknown[]][]> {
  const docs = await getDocStore(), parts = [at.bench, at.site, at.mac, at.skill];
  const all = await import("../src/lib/store/collections"), inParts = Object.values(all).filter((c) => typeof c === "function");
  const names = [...all.FLAT_COLLECTIONS.filter((name) => name !== all.RATE_LIMITS), ...inParts.flatMap((name) => parts.map((part) => name(part)))];
  const found = await Promise.all(names.map(async (name): Promise<[string, unknown[]]> => [name, await docs.query(name)]));
  return found.filter(([, rows]) => rows.length);
}
/** Everything that is stored: the rows of all tables, all documents, and the files. */
export async function everything(): Promise<string> {
  const { d } = store as unknown as { d: import("../src/lib/store/rows").RowDriver & { tables(): Promise<string[]> } };
  const tables = await Promise.all((await d.tables()).map(async (name) => [name, await d.find(name, {})]));
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => [f.name, readFileSync(join(f.parentPath, f.name), "base64")]);
  return JSON.stringify([tables, await documents(), files]);
}

export const SAVED = /Nothing was saved\.$/, DELETED = /Nothing was deleted\.$/, DONE = /Nothing was done\.$/;
/** What it is, method, route, the name of the id in `at`, the body, what the sentence says, and what stands behind the address. */
export type Row = [what: string, method: string, route: string, id: string, body: unknown, says: RegExp, query?: string];
/** The body with the ids that `before` made. */
const filled = (body: unknown) => (body === undefined || typeof body === "string" ? body : JSON.parse(JSON.stringify(body).replace(/"([A-Z]{3,10})"/g, (_, name: string) => JSON.stringify(at[name.toLowerCase()] ?? name))));

let now = "";     // what the test before found at its end: reading all of it takes a moment in a real database
export const refuses = (rows: Row[]) => rows.forEach(([what, method, route, id, body, says, query]) => test(`${method} ${route}: ${what} is refused, and nothing changes`, async () => {
  const was = now || await everything();
  const r = await ask(method, route, at[id], filled(body), query);
  assert.ok(r.status === 400 || r.status === 413, `answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.match(r.error, says);
  assert.ok(r.error.length < 300, "`phd` cuts a sentence after 300 characters");
  now = await everything();
  assert.equal(now, was);
}));
