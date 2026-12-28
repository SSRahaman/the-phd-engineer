/**
 * A request whose body cannot be read is told so. 37 routes answered broken JSON with an empty error 500, 65 the word
 * `null`, and a list made a document in the Drive (#card1720). This goes through every route that reads JSON, by its file.
 * So does the second test: a field that a route does not know is named, and never left out without a word (#card1797).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const dir = mkdtempSync(path.join(tmpdir(), "phd-body-")), SITE = "https://phd.example.com";
// Firebase is set up with made-up values, because two of the routes answer only then. Nobody is asked: no body gets that far.
Object.assign(process.env, {
  PHD_DB_BACKEND: "memory", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: dir, PHD_MODE: "local", PHD_SECRET: "test-secret-for-unreadable-bodies", PHD_PUBLIC_URL: SITE,
  PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: "phd-test-project", PHD_FIREBASE_API_KEY: "made-up-key", PHD_FIREBASE_GOOGLE: "1", PHD_FIREBASE_GITHUB_WEB_KEY: "another-made-up-key",
});
delete process.env.PHD_AUTH;
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { CLAUDE_SESSIONS } = await import("../src/lib/store/collections");
const { saveAttachment } = await import("../src/lib/attachments");
const { registerDevice } = await import("../src/lib/devices");
const { createUser, scopesForRole } = await import("../src/lib/auth/users");
const { PRINCIPAL_HEADER, localPrincipal, signPrincipal } = await import("../src/lib/auth/principal");

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const API = path.resolve(import.meta.dirname, "../src/app/api");
/** Every method that reads JSON: the code from its export on says so, or the function above that it is one line for. */
const handlers: { route: string; method: string; run: Handler }[] = [];
for (const file of (readdirSync(API, { recursive: true }) as string[]).sort()) {
  if (!file.endsWith("route.ts")) continue;
  const code = readFileSync(path.join(API, file), "utf8");
  for (const [found, method, line] of code.matchAll(/^export (?:async function|const) (POST|PUT|PATCH|DELETE)\b(.*)/gm)) {
    const above = method !== "DELETE" && line.match(/(\w+)\(req, ?ctx/)?.[1];
    if (!/\breadJson[(<]/.test(code.slice(above ? code.indexOf(`function ${above}(`) : code.indexOf(found)))) continue;
    handlers.push({ route: path.dirname(file), method, run: ((await import(path.join(API, file))) as Record<string, Handler>)[method] });
  }
}

/** The thing each address names. A route looks for it before it reads the body. */
const ids: Record<string, string> = { "resources/[code]": "gcp:cloud_run", "auth/[provider]": "google", "projects/[id]/facets": "frappe" };
let owner = "";
before(async () => {
  const store = await getStore(), docs = await getDocStore(), p = await store.createProject({ name: "Atlas", slug: "atlas" }), app = { projectId: p.id };
  const board = (await store.listBoards(p.id))[0].id, lane = (await store.listColumns(board))[0].id, at = new Date().toISOString();
  const session = "44444444-4444-4444-8444-000000000001";
  await docs.set(CLAUDE_SESSIONS, session, { deviceId: "laptop-0001", projectId: p.id, title: "A session", startedAt: at, lastActivityAt: at });
  const user = await createUser({ email: "owner@example.com", name: "Owner", role: "owner" });
  owner = signPrincipal({ ...localPrincipal(), kind: "user", userId: user!.id, name: "Owner", email: user!.email, scopes: scopesForRole("owner") });
  Object.assign(ids, {
    projects: p.id, boards: board, columns: lane, cards: (await store.createCard({ columnId: lane, title: "A card" })).id, groups: (await store.createGroup({ name: "Shop" })).id,
    connections: (await store.addAppConnection({ ...app, appRef: "till", connectedId: p.id, connectedApp: "shop", role: null, note: null })).id,
    sop: (await store.addSopStep({ ...app, text: "Read first" })).id, roadmap: (await store.addRoadmapItem({ ...app, title: "Later" })).id,
    notes: (await store.createNote({ ...app, title: "A note", content: "Words", format: "md" })).id, docs: (await store.createDoc({ ...app, kind: "dev", title: "A page", content: "Words" })).id,
    drive: (await store.createDriveFolder({ parentId: null, name: "Plans", color: null, addedBy: "you" })).id,
    assets: (await store.upsertAsset({ ...app, folder: "docs", name: "plan.txt", key: "assets/plan.txt", contentType: "text/plain", size: 5 })).id,
    attachments: (await saveAttachment({ bytes: Buffer.from("GIF89a"), ext: "gif", name: "pasted", uploadedBy: "you" })).id,
    devices: (await registerDevice({ id: "laptop-0001", name: "Laptop" }, localPrincipal()) as { id: string }).id, "claude/sessions": session,
    "access/users": user!.id, "settings/forge": "a-saved-account", skills: "field-notes",
  });
});
after(async () => { await resetStores(); rmSync(dir, { recursive: true, force: true }); });

const NOT_JSON = /^400 The request is not valid JSON\. Nothing was saved\.$/, NO_OBJECT = /^400 The request must be a JSON object\. Nothing was saved\.$/;
const BODIES: [what: string, body: string, answer: RegExp][] = [
  ["broken", '{"title": ', NOT_JSON], ["empty", "", NOT_JSON],
  ["null", "null", NO_OBJECT], ["a list", "[]", NO_OBJECT], ["a text", '"a text"', NO_OBJECT], ["a number", "7", NO_OBJECT],
  ["too large", "{}", /^413 This is too large\. At most [\d.]+ [KM]B can be sent at once\. Nothing was saved\.$/],
];
async function ask({ route, method, run }: (typeof handlers)[number], what: string, body: string, agent?: string): Promise<string> {
  const known = Object.keys(ids).filter((k) => route === k || route.startsWith(`${k}/`)).sort((a, b) => a.length - b.length);
  const id = ids[known[0]] ?? "none", last = ids[known.at(-1)!] ?? "none";
  const headers = { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-phd-draft-owner": "local", [PRINCIPAL_HEADER]: owner, ...(what === "too large" && { "content-length": "999999999" }), ...(agent && { "user-agent": agent }) };
  const req = new Request(`${SITE}/api/${route.replace(/\[\w+\]/g, encodeURIComponent(id))}`, { method, headers, body });
  return run(req, { params: Promise.resolve({ id, name: route.includes("/facets/") ? last : id, code: id, provider: id }) })
    .then(async (r) => `${r.status} ${((await r.json()) as { error?: string }).error}`, (e: Error) => `threw ${e.message.slice(0, 90)}`);
}

test("a body that cannot be read is refused in words, by every route that reads one", async () => {
  assert.ok(handlers.length > 80, `${handlers.length} methods`);
  const wrong: string[] = [];
  for (const h of handlers) for (const [what, body, answer] of BODIES) {
    const said: string[] = [];
    // Both ways: some routes look at the body only with sign-in, and the one for a draft only without it.
    for (const auth of ["", "required"]) { process.env.PHD_AUTH = auth; said.push(await ask(h, what, body)); }
    if (!said.some((s) => answer.test(s)) || said.some((s) => /^(threw|5\d\d|2\d\d) /.test(s))) wrong.push(`${h.method} ${h.route}, ${what}: ${said.join(" / ")}`);
  }
  assert.deepEqual(wrong, [], "use readJson inside withBody (lib/api.ts)");
});

/** Only `phd` sends to these, by itself. Its version can be another than the server's, so they leave out what they do not know. */
const FROM_PHD = [
  "agent/link", "agent/prompt", "agent/resolve", "claude/files", "claude/sync", "devices", "projects/[id]/app-api", "projects/[id]/docs/sync",
  "projects/[id]/facets/[name]", "projects/[id]/git/snapshot", "projects/[id]/index", "skills/sync",
];
test("a field that a route does not know is named, with the ones it takes, and a newer phd may send one", async () => {
  const NAMED = /^400 This address does not know `no_such_field`\. It takes [\w, ]+\. Nothing was done\.$/, silent = new Set<string>(), wrong: string[] = [];
  for (const h of handlers) {
    const both = async (agent?: string) => {
      const said: string[] = [];
      for (const auth of ["", "required"]) { process.env.PHD_AUTH = auth; said.push(await ask(h, "strange", '{"no_such_field":"x"}', agent)); }
      return said;
    };
    if (!(await both()).some((s) => NAMED.test(s))) silent.add(h.route);
    if ((await both("phd-agent/9.9.9 (node 26.0.0; darwin)")).some((s) => s.includes("does not know"))) wrong.push(`${h.method} ${h.route}`);
  }
  assert.deepEqual([...silent].sort(), FROM_PHD, "give readJson the names of the fields (lib/api.ts)");
  assert.deepEqual(wrong, []);
});
