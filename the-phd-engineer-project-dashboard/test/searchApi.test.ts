import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Search through the real route, on the in-memory store, with signed callers.

  What these hold, beyond the pure rules (searchRank, searchSources):
    - who may search, and that a refused or malformed request reads nothing;
    - every kind is found, through one bounded read per kind;
    - a change is seen AT ONCE (the held text is dropped by the live feed), including a delete —
      nothing deleted, binned or still waiting for approval is ever found;
    - the held text is reused, a narrowed search reads only what it needs, a slow or failing
      source makes the answer partial instead of late or broken.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-search-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-search";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, getDocStore, resetStores } = await import("../src/lib/store");
const { CLAUDE_SESSIONS, DEVICES } = await import("../src/lib/store/collections");
const { publish } = await import("../src/lib/live");
const { searchCorpus, resetSearchCorpus, sourcesDroppedBy, SEARCH_CAPS, HOLD_MS } = await import("../src/lib/search/corpus");
const { writeZip } = await import("../src/lib/skills/zip");
const { deflateRaw } = await import("../src/lib/skills/zipNode");
const route = await import("../src/app/api/search/route");
const skillImport = await import("../src/app/api/skills/import/route");
const skillPublish = await import("../src/app/api/skills/[name]/publish/route");
const { deleteSkill } = await import("../src/lib/skills/service");

after(() => { resetSearchCorpus(); resetStores(); rmSync(dir, { recursive: true, force: true }); });

const ORIGIN = "https://phd.example.com";
type Who = "owner" | "reader" | "token" | "noread" | "none";
const principal = (who: Who): string | null => {
  if (who === "none") return null;
  if (who === "owner") return signPrincipal({ kind: "user", userId: "u_owner", name: "Asha", email: null, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
  if (who === "token") return signPrincipal({ kind: "token", userId: "u_member", name: "ci key", email: null, role: "member", scopes: ["read", "write"], tokenId: "tok_ci", deviceId: null });
  if (who === "noread") return signPrincipal({ kind: "token", userId: "u_member", name: "odd key", email: null, role: "member", scopes: [], tokenId: "tok_odd", deviceId: null });
  return signPrincipal({ kind: "token", userId: "u_member", name: "a laptop", email: null, role: "member", scopes: ["read"], tokenId: "tok_device", deviceId: "dev_1" });
};
function req(who: Who, method: string, url: string, body?: Buffer): Request {
  const h: Record<string, string> = {};
  const signed = principal(who);
  if (signed) h[PRINCIPAL_HEADER] = signed;
  return new Request(ORIGIN + url, { method, headers: h, body: body ? new Uint8Array(body) : undefined });
}
interface Hit { kind: string; id: string; title: { text: string }; snippet: { text: string } | null; url: string; projectId: string | null; projectName: string | null }
interface Answer { query: string; hits: Hit[]; counts: Record<string, number>; total: number; nextCursor: string | null; partial: boolean; missing: string[]; capped: string[] }
async function search(q: string, extra = "", who: Who = "reader"): Promise<Answer> {
  const res = await route.GET(req(who, "GET", `/api/search?q=${encodeURIComponent(q)}${extra}`));
  assert.equal(res.status, 200);
  return (await res.json()) as Answer;
}
const ids = (a: Answer, kind?: string) => a.hits.filter((h) => !kind || h.kind === kind).map((h) => h.id);

/** Count the store's search reads, by kind — to prove what a request did and did not read. */
const reads: string[] = [];
let slow = null as { kind: string; gate: Promise<void> } | null;
let broken: string | null = null;
{
  const store = await getStore();
  const real = store.listForSearch.bind(store);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test double over one generic method
  (store as any).listForSearch = async (kind: any, limit: number) => {
    reads.push(kind);
    if (broken === kind) throw new Error("select * from secrets where token = 'zzqqxx'");
    const page = await real(kind, limit);       // read first, wait after: what a slow answer holds is OLD
    const wait = slow;
    if (wait && wait.kind === kind) await wait.gate;
    return page;
  };
}

const md = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n\nFollow the steps.\n`;
const zipOf = (files: Record<string, string>) => Buffer.from(writeZip(Object.entries(files).map(([name, c]) => ({ name, data: Buffer.from(c, "utf8") })), deflateRaw));

const made: Record<string, string> = {};

test("who may search: nobody without a sign-in or the read permission, and a refusal reads nothing", async () => {
  assert.equal((await route.GET(req("none", "GET", "/api/search?q=x"))).status, 401);
  assert.equal((await route.GET(req("noread", "GET", "/api/search?q=x"))).status, 403);
  assert.deepEqual(reads, []);
});

test("a malformed request is a 400 that names the parameter, quotes nothing back and reads nothing", async () => {
  for (const [qs, name] of [["kinds=zzqqxx", "kinds"], ["limit=zzqqxx", "limit"], ["limit=51", "limit"], ["cursor=zzqqxx", "cursor"], ["cursor=200", "cursor"], ["project=..%2Fzzqqxx", "project"]] as const) {
    const res = await route.GET(req("reader", "GET", `/api/search?q=x&${qs}`));
    assert.equal(res.status, 400, qs);
    const text = await res.text();
    assert.match(text, new RegExp(`"error":"${name}:`));
    assert.ok(!text.includes("zzqqxx"), "what was sent is not in the answer");
  }
  assert.deepEqual(reads, []);
});

test("every kind is found, each through its own bounded read", async () => {
  const store = await getStore();
  const docs = await getDocStore();
  const p = await store.createProject({ name: "Quokka shop", slug: "quokka-shop" });
  const b = await store.createBoard({ projectId: p.id, title: "Quokka board" });
  const col = await store.createColumn({ boardId: b.id, title: "Doing" });
  const c = await store.createCard({ columnId: col.id, title: "Feed the quokka", body: "<p>Twice a <b>day</b>.</p>", tags: ["zoo"] });
  const n = await store.createNote({ projectId: p.id, title: "Quokka notes", content: "They smile." });
  const sub = await store.createNote({ projectId: p.id, title: "Quokka sub-project note", content: "In an app.", appRef: "web" });
  const d = await store.createDoc({ projectId: p.id, kind: "dev", title: "Quokka handbook", content: "Care guide" });
  const m = await store.addMemory({ projectId: p.id, content: "The quokka eats leaves", author: "you" });
  const r = await store.addRoadmapItem({ projectId: p.id, title: "Quokka enclosure", detail: "Bigger" });
  const s = await store.addSopStep({ projectId: p.id, text: "Count each quokka at dusk" });
  const ch = await store.setCheatsheet({ projectId: p.id, library: "quokka-js", content: "run()" });
  const a = await store.createAbbreviation({ key: "qk", value: "quokka" });
  const f = await store.upsertDriveFile({ key: "drive/quokka.pdf", parentId: null, name: "quokka.pdf", contentType: "application/pdf", size: 10 });
  const now = new Date().toISOString();
  await docs.set(CLAUDE_SESSIONS, "sess-quokka-1", { projectId: p.id, deviceId: "dev-q", deviceName: "laptop", devices: ["dev-q"], cwd: "/work/zoo", gitBranch: "main", title: "where does the quokka sleep", model: null, startedAt: now, lastActivityAt: now, status: "idle", turnCount: 1, lineCount: 1, byteCount: 1, parts: 1 });
  await docs.set(DEVICES, "dev-quokka", { name: "quokka-mini", hostname: "mini.local", platform: "darwin", userId: "u_owner", tokenId: null, agentVersion: null, createdAt: now, lastSeenAt: now, paths: {} });
  const imp = await skillImport.POST(req("owner", "POST", "/api/skills/import", zipOf({ "quokka-care/SKILL.md": md("quokka-care", "Use when looking after a quokka.") })));
  assert.equal(imp.status, 200);
  Object.assign(made, { project: p.id, board: b.id, column: col.id, card: c.id, note: n.id, sub: sub.id, doc: d.id, memory: m.id, roadmap: r.id, sop: s.id, cheatsheet: ch.id, abbreviation: a.id, file: f.id });

  reads.length = 0;
  const all = await search("quokka", "&limit=50");
  // (board: 2 — every project is born with a board of its own, named after it)
  assert.deepEqual(all.counts, { project: 1, board: 2, card: 1, note: 2, doc: 1, memory: 1, roadmap: 1, sop: 1, cheatsheet: 1, abbreviation: 1, file: 1, session: 1, device: 1, skill: 1 });
  assert.deepEqual([all.partial, all.missing, all.capped], [false, [], []]);
  assert.deepEqual([...reads].sort(), ["abbreviations", "boards", "cards", "cheatsheets", "columns", "docs", "drive", "memory", "notes", "projects", "roadmap", "sop"], "one read per table, no more");
  assert.ok(ids(all, "note").includes(sub.id), "a sub-project's note is found too");
  const card = all.hits.find((h) => h.kind === "card")!;
  assert.equal(card.url, `/boards/${b.id}?card=${c.id}`);
  assert.equal(card.projectName, "Quokka shop");
  assert.equal(card.snippet?.text, "Twice a day. · #zoo · Doing", "stored markup never reaches an excerpt");
  assert.equal(all.hits.find((h) => h.kind === "session")!.url, "/sessions/sess-quokka-1");
  assert.equal(all.hits.find((h) => h.kind === "skill")!.url, "/skills/quokka-care");
});

test("the held text is reused; a narrowed search reads only what it needs", async () => {
  reads.length = 0;
  await search("quokka");
  await search("smile");
  assert.deepEqual(reads, [], "nothing changed, so nothing is read again");

  resetSearchCorpus();
  const only = await search("quokka", "&kinds=card");
  assert.deepEqual(only.counts, { card: 1 });
  assert.deepEqual([...reads].sort(), ["boards", "cards", "columns", "projects"], "cards need their boards; nothing else is read");
});

test("a change is seen at once", async () => {
  const store = await getStore();
  await search("quokka");
  await store.updateCard(made.card, { title: "Feed the wombat" });
  assert.deepEqual(ids(await search("wombat"), "card"), [made.card]);
  assert.deepEqual(ids(await search("quokka"), "card"), [], "the old title is gone");

  reads.length = 0;
  await store.updateNote(made.note, { content: "They grin widely." });
  assert.deepEqual(ids(await search("grin")), [made.note]);
  assert.deepEqual(reads, ["notes"], "only the table that changed is read again");

  await store.setClaudeSessionName("sess-quokka-1", "Marsupial bedtime");
  const named = await search("marsupial");
  assert.deepEqual(ids(named, "session"), ["sess-quokka-1"]);
  assert.equal(named.hits[0].title.text, "Marsupial bedtime");
});

test("nothing deleted is found: a card, a note, a memory entry, a file", async () => {
  const store = await getStore();
  const col = made.column;
  const gone = await store.createCard({ columnId: col, title: "Xylograph one" });
  const kept = await store.createCard({ columnId: col, title: "Xylograph two" });
  const note = await store.createNote({ projectId: made.project, title: "Xylograph note", content: "x" });
  const mem = await store.addMemory({ projectId: made.project, content: "Xylograph memory", author: "you" });
  const file = await store.upsertDriveFile({ key: "drive/xylograph.txt", parentId: null, name: "xylograph.txt", contentType: "text/plain", size: 1 });
  assert.equal((await search("xylograph")).total, 5);
  await store.deleteCard(gone.id);
  await store.deleteNote(note.id);
  await store.deleteMemory(mem.id);
  await store.deleteDriveNode(file.id);
  const after = await search("xylograph");
  assert.deepEqual(ids(after), [kept.id], "what went to the bin, and the memory entry marked deleted, are not found");
});

test("a read that was already running when the change happened is not kept", async () => {
  const store = await getStore();
  const doomed = await store.createCard({ columnId: made.column, title: "Ephemeral zeppelin" });
  resetSearchCorpus();
  let open!: () => void;
  slow = { kind: "cards", gate: new Promise<void>((r) => { open = r; }) };
  const first = search("zeppelin");                 // reads the cards (the doomed one among them), then waits
  await new Promise((r) => setTimeout(r, 20));
  await store.deleteCard(doomed.id);                // the change arrives while that read is still out
  slow = null;
  const second = search("zeppelin");                // asked after the change, while the old read is still out
  open();
  await first;                                      // (this answer was read before the delete)
  assert.deepEqual(ids(await second), [], "a search made after the change does not join the old read");
  assert.deepEqual(ids(await search("zeppelin")), [], "and the old read's answer was not kept");
});

test("deleting a project takes everything of it out of search; restoring brings it back", async () => {
  const store = await getStore();
  const p = await store.createProject({ name: "Narwhal", slug: "narwhal" });
  const b = await store.createBoard({ projectId: p.id, title: "Narwhal board" });
  const col = await store.createColumn({ boardId: b.id, title: "Todo" });
  await store.createCard({ columnId: col.id, title: "Narwhal card" });
  await store.createNote({ projectId: p.id, title: "Narwhal note", content: "x" });
  const whole = { project: 1, board: 2, card: 1, note: 1 };   // its own board, and the one made here
  assert.deepEqual((await search("narwhal")).counts, whole);
  await store.deleteProject(p.id);
  assert.equal((await search("narwhal")).total, 0);
  const bin = (await store.listTrash()).find((t) => t.entityId === p.id)!;
  await store.restoreTrash(bin.id);
  assert.deepEqual((await search("narwhal")).counts, whole);
});

test("a skill change that is waiting for a person is not searchable; once published it is", async () => {
  const pushed = await skillImport.POST(req("token", "POST", "/api/skills/import", zipOf({ "quokka-care/SKILL.md": md("quokka-care", "Use when the platypus needs care.") })));
  assert.equal(pushed.status, 200);
  const r = (await pushed.json()) as { published: boolean; version: { seq: number } };
  assert.equal(r.published, false, "a token's version waits");
  for (const who of ["reader", "token", "owner"] as const) {
    assert.equal((await search("platypus", "", who)).total, 0, `${who}: the waiting text is not found`);
    assert.deepEqual(ids(await search("looking after", "", who), "skill"), ["quokka-care"], `${who}: the published text still is`);
  }
  const ok = await skillPublish.POST(new Request(`${ORIGIN}/api/skills/quokka-care/publish`, { method: "POST", headers: { [PRINCIPAL_HEADER]: principal("owner")!, "content-type": "application/json" }, body: JSON.stringify({ seq: r.version.seq }) }), { params: Promise.resolve({ name: "quokka-care" }) });
  assert.equal(ok.status, 200);
  assert.deepEqual(ids(await search("platypus"), "skill"), ["quokka-care"]);

  // A skill that has NEVER been published is not in search at all, for anyone.
  const ghost = await skillImport.POST(req("token", "POST", "/api/skills/import", zipOf({ "ghost-skill/SKILL.md": md("ghost-skill", "Use when the ocelot is awake.") })));
  assert.equal(ghost.status, 200);
  for (const who of ["reader", "token", "owner"] as const) {
    assert.equal((await search("ocelot", "", who)).total, 0, who);
    assert.equal((await search("ghost", "", who)).total, 0, who);
  }
  // And a deleted one leaves search at once.
  await deleteSkill("quokka-care", { by: "you", name: "Asha", userId: "u_owner", owner: true });
  assert.equal((await search("platypus")).total, 0);
});

test("a slow source makes the answer partial, not late; the read still serves the next search", { timeout: 8000 }, async () => {
  resetSearchCorpus();
  let open!: () => void;
  slow = { kind: "notes", gate: new Promise<void>((r) => { open = r; }) };
  const started = Date.now();
  const c = await searchCorpus({ deadlineMs: 40 });
  assert.ok(Date.now() - started < 1500, "the answer did not wait for the slow read");
  assert.deepEqual(c.missing, ["note"]);
  assert.ok(c.items.some((i) => i.kind === "card") && !c.items.some((i) => i.kind === "note"));
  slow = null; open();
  await new Promise((r) => setTimeout(r, 20));
  reads.length = 0;
  const next = await searchCorpus({ deadlineMs: 40 });
  assert.deepEqual(next.missing, []);
  assert.ok(next.items.some((i) => i.kind === "note"));
  assert.deepEqual(reads, [], "the slow read's answer was kept: no second read");
});

test("a source that fails makes the answer partial and says nothing of the error", async () => {
  resetSearchCorpus();
  broken = "docs";
  const warned: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => { warned.push(a.join(" ")); };
  try {
    const a = await search("quokka", "&limit=50");
    assert.deepEqual([a.partial, a.missing], [true, ["doc"]]);
    assert.ok(a.total > 5, "everything else is still found");
    assert.ok(!JSON.stringify(a).includes("zzqqxx"));
    await search("quokka");
    assert.equal(warned.filter((w) => w.includes("[search]")).length, 1, "logged once, not per search");
    assert.ok(warned.every((w) => !w.includes("zzqqxx") && !w.includes("select")), "the log names the source, not the store's message");
  } finally { console.warn = realWarn; broken = null; }
  resetSearchCorpus();
  assert.deepEqual((await search("quokka", "&limit=50")).missing, [], "and it recovers");
});

test("more rows than the limit: the newest are searched, and the answer says the kind is not whole", async () => {
  const store = await getStore();
  const p = await store.createProject({ name: "Capped", slug: "capped" });
  const first = await store.addRoadmapItem({ projectId: p.id, title: "Yttrium oldest" });
  const second = await store.addRoadmapItem({ projectId: p.id, title: "Yttrium middle" });
  const third = await store.addRoadmapItem({ projectId: p.id, title: "Yttrium newest" });
  const page = await store.listForSearch("roadmap", 2);
  assert.deepEqual([page.rows.map((r) => r.id), page.capped], [[third.id, second.id], true]);
  assert.equal((await store.listForSearch("roadmap", 50)).capped, false);
  await assert.rejects(() => store.listForSearch("api_keys" as never, 5), /unknown kind/);
  await assert.rejects(() => store.listForSearch("__proto__" as never, 5), /unknown kind/);

  const caps = SEARCH_CAPS as unknown as Record<string, number>;
  const was = caps.roadmap;
  caps.roadmap = 2;                                   // (a test-only squeeze of the real limit)
  try {
    resetSearchCorpus();
    const a = await search("yttrium");
    assert.deepEqual(ids(a).sort(), [second.id, third.id].sort());
    assert.ok(!ids(a).includes(first.id));
    assert.deepEqual([a.partial, a.capped], [true, ["roadmap"]]);
    assert.deepEqual((await search("yttrium", "&kinds=card")).capped, [], "not a concern of a search that did not ask for that kind");
  } finally { caps.roadmap = was; resetSearchCorpus(); }
});

test("the search read leaves heavy columns behind and never returns a deleted memory entry", async () => {
  const store = await getStore();
  const p = await store.createProject({ name: "Heavy", slug: "heavy" });
  await store.saveProjectIndex(p.id, {
    sizeBytes: 1, fileCount: 1, techStack: [{ name: "node" } as never], dirTree: { name: "root", path: "", size: 1, files: 1, children: [] },
    features: [{ name: "f", tag: "t", dirs: [] }], libraries: [], docs: { files: [], undocumentedDirs: [] }, depGraph: { nodes: [], edges: [] } as never,
  });
  assert.ok((await store.getProject(p.id))!.dirTree, "(the project itself has its file tree)");
  const n = await store.createNote({ projectId: p.id, title: "Paged", content: "<p>flat text</p>", format: "doc", doc: { tabs: [{ id: "t1", title: "Tab", pages: [{ id: "pg1", html: "<p>flat text</p>" }] }] } });
  const m = await store.addMemory({ projectId: p.id, content: "to be removed", author: "you" });
  await store.deleteMemory(m.id);
  const notes = await store.listForSearch("notes", 100);
  const got = notes.rows.find((r) => r.id === n.id)!;
  assert.equal(got.doc, null, "the pages are not read");
  assert.equal(got.content, "<p>flat text</p>", "the flat text is");
  assert.ok((await store.findNote(n.id))!.doc, "(the note itself still has its pages)");
  const projects = await store.listForSearch("projects", 100);
  const heavy = projects.rows.find((r) => r.id === p.id)!;
  assert.deepEqual([heavy.dirTree, heavy.depGraph, heavy.features, heavy.techStack], [null, null, [], []], "the file tree and the other index columns are not read");
  assert.equal(heavy.name, "Heavy");
  assert.ok(!(await store.listForSearch("memory", 100)).rows.some((r) => r.id === m.id));
});

test("which changes drop which held text", () => {
  const dropped = (area: string, action: string) => [...sourcesDroppedBy({ area: area as never, action })].sort();
  const rows = ["abbreviations", "boards", "cards", "cheatsheets", "columns", "docs", "drive", "memory", "notes", "projects", "roadmap", "sop"];
  assert.deepEqual(dropped("projects", "update"), ["projects"]);
  assert.deepEqual(dropped("projects", "delete"), rows, "a project takes its boards, cards and notes with it");
  assert.deepEqual(dropped("trash", "restore"), rows, "a restore can bring any of them back");
  assert.deepEqual(dropped("trash", "create"), [], "the delete's own event already dropped its table");
  assert.deepEqual(dropped("boards", "update"), ["boards", "cards", "columns"]);
  assert.deepEqual(dropped("docs", "update"), ["cheatsheets", "docs"]);
  assert.deepEqual(dropped("settings", "create"), ["abbreviations"]);
  assert.deepEqual(dropped("claude", "sync"), [], "a running session syncs every few seconds: that must not empty the held text");
  assert.deepEqual(dropped("claude", "update"), ["marks", "sessions"]);
  assert.deepEqual(dropped("claude", "delete"), ["marks", "sessions"]);
  assert.deepEqual(dropped("devices", "update"), []);
  assert.deepEqual(dropped("devices", "delete"), ["devices"]);
  assert.deepEqual(dropped("skills", "sync"), []);
  assert.deepEqual(dropped("skills", "tell"), ["skills"]);
  for (const area of ["log", "assets", "attachments", "access", "git", "index"]) assert.deepEqual(dropped(area, "update"), [], area);
});

test("a change made elsewhere reaches the held text through the live feed; without one, text is held for two minutes", async () => {
  const docs = await getDocStore();
  await search("quokka");
  await docs.delete(CLAUDE_SESSIONS, "sess-quokka-1");            // straight in the database: this process is not told
  assert.deepEqual(ids(await search("marsupial"), "session"), ["sess-quokka-1"], "still held");
  publish({ area: "claude", action: "delete", projectId: null, entityId: "sess-quokka-1", by: null });   // what another instance relays
  assert.deepEqual(ids(await search("marsupial"), "session"), []);
});

test("held text ages out after two minutes; while a fresh read is slow, the old text still answers", { timeout: 8000 }, async () => {
  assert.equal(HOLD_MS, 120_000);
  await search("quokka");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + HOLD_MS - 5000;
    reads.length = 0;
    await search("quokka");
    assert.deepEqual(reads, [], "younger than two minutes: still trusted");

    Date.now = () => realNow() + HOLD_MS + 1000;
    let open!: () => void;
    slow = { kind: "notes", gate: new Promise<void>((r) => { open = r; }) };
    const c = await searchCorpus({ deadlineMs: 40 });
    const again = new Set<string>(reads);
    assert.ok(again.has("notes") && again.has("cards"), "older: read again");
    assert.deepEqual(c.missing, [], "the slow kind is answered from the text that was held");
    assert.ok(c.items.some((i) => i.kind === "note"));
    slow = null; open();
  } finally { Date.now = realNow; slow = null; }
});

test("after a change, the text held before it is never the fallback for a slow read", { timeout: 8000 }, async () => {
  const store = await getStore();
  const doomed = await store.createCard({ columnId: made.column, title: "Obsolete gramophone" });
  assert.deepEqual(ids(await search("gramophone")), [doomed.id]);
  await store.deleteCard(doomed.id);
  let open!: () => void;
  slow = { kind: "cards", gate: new Promise<void>((r) => { open = r; }) };
  try {
    const c = await searchCorpus({ deadlineMs: 40 });
    assert.deepEqual(c.missing, ["card"], "the cards could not be read in time, and the answer says so");
    assert.ok(!c.items.some((i) => i.id === doomed.id), "it does not fall back to text from before the delete");
  } finally { slow = null; open(); }
});

test("a rebuilt store starts with nothing held", async () => {
  assert.ok((await search("quokka")).total > 0);
  resetStores();
  await getStore();                                   // a new, empty workspace
  assert.equal((await search("quokka")).total, 0, "text read from the old store is not served for the new one");
});
