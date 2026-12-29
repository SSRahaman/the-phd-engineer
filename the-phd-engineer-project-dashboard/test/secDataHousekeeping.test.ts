import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Housekeeping must never delete an image that something still shows.

  >>> WHY: "used" was decided by reading only a few kinds of content (card bodies, project-level
  notes/docs/memory/SOP, the newest 300 log lines), and every failed listing counted as empty. So
  the daily clean-up deleted — for good, attachments have no bin — images in Drive docs, product
  docs, the prompt template, card feedback, a Frappe app's own SOP, the bin, older log lines and
  Claude Code sessions; and one transient read error made a whole project's images "unused".
  Every attachment below is older than the retention window, so only "is it shown?" protects it.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-secdata-hk-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-secdata-hk";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;
// The Files listing starts the daily housekeeping in the background; this file runs it itself. A run
// still going after the last test made the data folder again once it was removed (an empty folder
// left in the temp folder on every run).
(globalThis as unknown as { __phdHousekeptDay?: string }).__phdHousekeptDay = new Date().toISOString().slice(0, 10);

const { getStore, getDocStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { ATTACHMENTS, CLAUDE_SESSIONS, PROMPT_DRAFTS, claudeParts } = await import("../src/lib/store/collections");
const { signPrincipal, PRINCIPAL_HEADER, localPrincipal } = await import("../src/lib/auth/principal");
const { saveAttachment, attachmentUrl, getAttachment } = await import("../src/lib/attachments");
const { registerDevice } = await import("../src/lib/devices");
const { applySync, forgetSession } = await import("../src/lib/claude/sync");
const { saveDoc } = await import("../src/lib/resources");
const { saveTemplate } = await import("../src/lib/promptTemplate");
const requestRoute = await import("../src/app/api/projects/[id]/template/draft/route");
const { saveFeatureDocs } = await import("../src/lib/featuresView");
const { listFiles, cleanAttachments, deleteFiles, runHousekeeping, usageIndex, UsageUnknown } = await import("../src/lib/files");
const driveDoc = await import("../src/app/api/drive/doc/route");
const filesRoute = await import("../src/app/api/files/route");
import type { Row } from "../src/lib/store/rows";

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const OLD = "2025-01-01T00:00:00.000Z";
const WRITER = signPrincipal({ kind: "token", userId: "u_owner", name: "owner", email: null, role: "owner", scopes: ["read", "write"], tokenId: "tok_owner", deviceId: null });
let seq = 0;
/** A distinct old image (nanoid id), and the markdown that shows it. */
async function image(name: string) {
  const a = await saveAttachment({ bytes: Buffer.from(`GIF89a-${name}-${seq++}`), ext: "gif", name, uploadedBy: "you", source: "paste", createdAt: OLD });
  return { id: a.id, md: `![${name}](${attachmentUrl(a.id)})`, html: `<img src="${attachmentUrl(a.id)}">` };
}
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const pasted = (sessionId: string, png: string) => JSON.stringify({ type: "user", uuid: `u-${sessionId}`, timestamp: OLD, cwd: "/home/me/shop", message: { role: "user", content: [{ type: "text", text: "see this" }, { type: "image", source: { type: "base64", media_type: "image/png", data: png } }] } }) + "\n";
/** A different 1×1 PNG per call (a trailing byte after IEND), so each session pastes its own image. */
const pngVariant = (n: number) => Buffer.concat([Buffer.from(PNG, "base64"), Buffer.from([n])]).toString("base64");

const shown: Record<string, string> = {};
let unused = "";

test("setup: an old image in every place content can show one", async () => {
  const store = await getStore();
  const project = await store.createProject({ name: "Shop", slug: "shop" });
  const other = await store.createProject({ name: "Billing", slug: "billing" });
  const pid = project.id;
  const board = await store.createBoard({ projectId: pid, title: "Board" });
  const todo = await store.createColumn({ boardId: board.id, title: "To do" });
  const uat = await store.createColumn({ boardId: board.id, title: "UAT" });
  const card = await store.createCard({ columnId: todo.id, title: "Login" });

  let i = await image("drive");
  const doc = await driveDoc.POST(new Request("http://x/api/drive/doc", { method: "POST", headers: { [PRINCIPAL_HEADER]: WRITER, "content-type": "application/json" }, body: JSON.stringify({ name: "runbook", content: `# Runbook\n\n${i.md}\n` }) }));
  assert.equal(doc.status, 201);
  shown.drive = i.id;

  i = await image("resource"); await saveDoc("gcp:cloud-run", `Use it for web apps.\n\n${i.md}`); shown.resource = i.id;
  i = await image("template"); await saveTemplate(pid, { before: `Read this first:\n\n${i.md}` }); shown.template = i.id;
  i = await image("app-template"); await saveTemplate(pid, { after: `Done means:\n\n${i.md}` }, "billing_app"); shown.appTemplate = i.id;
  i = await image("request");
  const ann = signPrincipal({ ...localPrincipal(), kind: "user", userId: "u_ann" });
  const kept = await requestRoute.PUT(new Request(`http://x/api/projects/${pid}/template/draft`, { method: "PUT", headers: { [PRINCIPAL_HEADER]: ann, "x-phd-draft-owner": "u_ann", "content-type": "application/json" }, body: JSON.stringify({ text: `Like this: ${i.md}`, revision: null }) }), { params: Promise.resolve({ id: pid }) });
  assert.equal(kept.status, 200);
  shown.request = i.id;
  i = await image("features"); await saveFeatureDocs(pid, { api: { purpose: `The API ${i.md}` } }); shown.features = i.id;
  i = await image("feedback"); await store.addCardFeedback({ cardId: card.id, note: `Still broken: ${i.html}`, by: "you" }); shown.feedback = i.id;
  i = await image("move-note"); await store.moveCard(card.id, uat.id, 0, { note: `Ready: ${i.md}`, by: "you" }); shown.moveNote = i.id;
  i = await image("roadmap"); await store.addRoadmapItem({ projectId: pid, title: "Checkout v2", detail: i.md }); shown.roadmap = i.id;
  i = await image("cheatsheet"); await store.setCheatsheet({ projectId: pid, library: "react", content: i.md }); shown.cheatsheet = i.id;
  i = await image("connection"); await store.addAppConnection({ projectId: pid, appRef: "shop_app", connectedId: other.id, note: `Calls billing: ${i.md}` }); shown.connection = i.id;
  i = await image("app-sop"); await store.addSopStep({ projectId: pid, text: `Compare with ${i.md}`, appRef: "billing_app" }); shown.appSop = i.id;
  i = await image("app-memory"); await store.addMemory({ projectId: pid, content: `Layout: ${i.md}`, author: "ai", appRef: "billing_app" }); shown.appMemory = i.id;
  i = await image("app-note"); await store.createNote({ projectId: pid, title: "App note", content: i.md, appRef: "billing_app" }); shown.appNote = i.id;
  i = await image("removed-memory");
  const m = await store.addMemory({ projectId: pid, content: `Was: ${i.md}`, author: "ai" });
  await store.deleteMemory(m.id); shown.removedMemory = i.id;
  i = await image("bin");
  const note = await store.createNote({ projectId: pid, title: "Deleted note", content: i.md });
  await store.deleteNote(note.id); shown.bin = i.id;
  i = await image("old-log");
  await store.addLog({ projectId: pid, actor: "ai", action: `Screenshot of the fix: ${i.md}` });
  for (let n = 0; n < 310; n++) await store.addLog({ projectId: pid, actor: "ai", action: `step ${n}` });
  shown.oldLog = i.id;
  i = await image("shortcut"); await store.createAbbreviation({ key: "logo", value: i.md }); shown.shortcut = i.id;
  i = await image("group"); await store.createGroup({ name: "Platform", description: i.md }); shown.group = i.id;

  // Claude Code: an image pasted into a session that is still stored, synced today from an old transcript.
  await registerDevice({ id: "dev-hk-0001", name: "laptop" }, localPrincipal());
  const S = "77777777-2222-3333-4444-555555555555";
  assert.ok((await applySync({ deviceId: "dev-hk-0001", sessionId: S, offset: 0, chunk: pasted(S, pngVariant(1)), projectId: pid }, localPrincipal())).ok);
  shown.session = [...(await usageIndex()).places].find(([, u]) => u.some((x) => x.id === S))![0];

  // The same screenshot pasted into two sessions is one file; forgetting the first must not take it from the second.
  const A = "88888888-2222-3333-4444-555555555555", B = "99999999-2222-3333-4444-555555555555";
  assert.ok((await applySync({ deviceId: "dev-hk-0001", sessionId: A, offset: 0, chunk: pasted(A, pngVariant(2)) }, localPrincipal())).ok);
  assert.ok((await applySync({ deviceId: "dev-hk-0001", sessionId: B, offset: 0, chunk: pasted(B, pngVariant(2)) }, localPrincipal())).ok);
  assert.equal(await forgetSession(A), true);
  shown.sharedPaste = [...(await usageIndex()).places].find(([, u]) => u.some((x) => x.id === B))![0];

  // A session synced before sessions kept their image list: its turns are read (and the list is then kept).
  const L = "66666666-2222-3333-4444-555555555555";
  assert.ok((await applySync({ deviceId: "dev-hk-0001", sessionId: L, offset: 0, chunk: pasted(L, pngVariant(3)) }, localPrincipal())).ok);
  const docs = await getDocStore();
  const row = (await docs.get<Record<string, unknown>>(CLAUDE_SESSIONS, L))!;
  delete row.attachmentIds; delete row.attachmentIdsAt;
  await docs.set(CLAUDE_SESSIONS, L, row);
  shown.legacySession = [...(await usageIndex()).places].find(([, u]) => u.some((x) => x.id === L))![0];
  assert.deepEqual((await docs.get<{ attachmentIds: string[] }>(CLAUDE_SESSIONS, L))?.attachmentIds, [shown.legacySession], "kept, so its turns are read once");

  unused = (await image("nobody")).id;
});

test("the Files page and housekeeping agree: only the image nothing shows is unused", async () => {
  const list = await listFiles({ kind: "attachment" });
  const byId = new Map(list.files.map((f) => [f.id, f]));
  for (const [where, id] of Object.entries(shown)) assert.ok(byId.get(id)!.usedIn.length > 0, `the image in ${where} is listed as used`);
  assert.deepEqual((await listFiles({ kind: "attachment", unused: true })).files.map((f) => f.id), [unused]);

  const report = await runHousekeeping();
  assert.equal(report.attachments.deleted, 1, JSON.stringify(report));
  assert.equal(report.attachments.error, undefined);
  for (const [where, id] of Object.entries(shown)) assert.ok(await getAttachment(id), `housekeeping deleted the image still shown in ${where}`);
  assert.equal(await getAttachment(unused), null);
});

test("an image of a session being uploaded right now is not deleted between the scan and the delete", async () => {
  const sid = "12121212-2222-3333-4444-555555555555";
  const a = await saveAttachment({ bytes: Buffer.from("GIF89a-in-flight"), ext: "gif", name: "Pasted into Claude Code", uploadedBy: "laptop", source: "claude", sessionId: sid, createdAt: OLD });
  // The first piece is claimed before its images are filed; the session row is written last.
  await (await getDocStore()).create(claudeParts(sid), "000000000000000", { part: 0, offset: 0, bytes: 1, key: `claude/sessions/${sid}/000000.jsonl`, deviceId: "dev-hk-0001", at: new Date().toISOString() });
  assert.equal((await cleanAttachments({ olderThanDays: 0 })).deleted, 0);
  assert.ok(await getAttachment(a.id));
  await (await getDocStore()).deleteWhere(claudeParts(sid));
  assert.equal((await cleanAttachments({ olderThanDays: 0 })).deleted, 1, "once that session is gone, the image is unused");
});

test("a row deleted mid-scan does not make the scan skip the rows after it", async () => {
  const store = await getStore();
  const pid = (await store.listProjects())[0].id;
  const i = await image("deep-log");
  // 1,500 log rows with known ids; the image is in a row just past the first page of 1,000.
  const rows: Row[] = Array.from({ length: 1500 }, (_, n) => ({ id: `log-${String(n).padStart(5, "0")}`, project_id: pid, actor: "ai", action: n === 1002 ? i.md : `line ${n}`, session_id: null, created_at: OLD }));
  // (The scan walks tables with `rawReadAfter`, a key cursor; the hook is on that read.)
  const raw = (globalThis as unknown as { __phdStores: { data: { rawWrite(t: string, r: Row[]): Promise<void>; rawReadAfter(t: string, a: string | null, l: number): Promise<Row[]>; d: { write(ops: unknown[]): Promise<void> } } } }).__phdStores.data;
  await raw.rawWrite("project_log", rows);
  const read = raw.rawReadAfter.bind(raw);
  let first = true;
  raw.rawReadAfter = async (t, o, l) => {
    const page = await read(t, o, l);
    if (t === "project_log" && first) {
      first = false;
      // Someone deletes five rows the scan has already passed.
      await raw.d.write([0, 1, 2, 3, 4].map((n) => ({ op: "delete", table: "project_log", id: `log-${String(n).padStart(5, "0")}` })));
    }
    return page;
  };
  try {
    assert.equal((await cleanAttachments({ olderThanDays: 0 })).deleted, 0);
    assert.ok(await getAttachment(i.id), "the image in log row 1002 was found although the pages slid");
  } finally {
    delete (raw as Partial<typeof raw>).rawReadAfter;
  }
});

test("if any part of the workspace cannot be read, nothing is deleted", async () => {
  const victim = (await image("unused-but-unverifiable")).id;
  const raw = (globalThis as unknown as { __phdStores: { data: { rawReadAfter(t: string, a: string | null, l: number): Promise<Row[]> } } }).__phdStores.data;
  const read = raw.rawReadAfter.bind(raw);
  raw.rawReadAfter = async (t, o, l) => { if (t === "project_log") throw new Error("deadline exceeded"); return read(t, o, l); };
  try {
    const report = await runHousekeeping();
    assert.equal(report.attachments.deleted, 0);
    assert.match(report.attachments.error ?? "", /project log table failed \(deadline exceeded\)\. Nothing was deleted/);
    await assert.rejects(cleanAttachments({ olderThanDays: 0 }), UsageUnknown);
    await assert.rejects(deleteFiles([{ kind: "attachment", id: victim }], false), UsageUnknown);
    const page = await filesRoute.GET(new Request("http://x/api/files?kind=attachment", { headers: { [PRINCIPAL_HEADER]: WRITER } }));
    assert.equal(page.status, 503);
    assert.match((await page.json()).error, /Could not check where files are still shown/);
    for (const id of [victim, ...Object.values(shown)]) assert.ok(await getAttachment(id), `${id} survived`);
  } finally {
    delete (raw as Partial<typeof raw>).rawReadAfter;
  }

  // The same for the object store: an unreadable listing is not an empty one.
  const objects = await (globalThis as unknown as { __phdStores: { objects: Promise<{ list(p: string, l?: number): Promise<unknown[]> }> } }).__phdStores.objects;
  const list = objects.list.bind(objects);
  objects.list = async (p: string, l?: number) => { if (p === "gcp-docs/") throw new Error("503 from storage"); return list(p, l) as Promise<never[]>; };
  try {
    await assert.rejects(cleanAttachments({ olderThanDays: 0 }), /stored gcp-docs failed \(503 from storage\)/);
    assert.ok(await getAttachment(shown.resource));
    assert.ok(await getAttachment(victim));
  } finally {
    objects.list = list;
  }

  // And for the requests that nobody has sent yet (#card1571).
  const docs = await getDocStore(), query = docs.query;
  docs.query = async function (coll, q) { if (coll === PROMPT_DRAFTS) throw new Error("deadline exceeded"); return query.call(this, coll, q) as never; };
  try {
    await assert.rejects(cleanAttachments({ olderThanDays: 0 }), /the unsent requests failed \(deadline exceeded\)/);
    assert.ok(await getAttachment(shown.request));
  } finally {
    docs.query = query;
  }
  assert.equal((await cleanAttachments({ olderThanDays: 0 })).deleted, 1, "with everything readable again, only the unused one goes");
  assert.equal(await getObjectStore().get(`rich/${victim}`), null);
});

test("the same files with another database: the daily clean-up deletes none, and in a workspace that starts there none for the full time again (#card1998)", async () => {
  const ids = [(await image("first")).id, (await image("second")).id];
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (ids.includes(path.basename(file))) utimesSync(path.join(dir, file), new Date(OLD), new Date(OLD));
  }
  const left = async () => (await getObjectStore().list("rich/", 100)).filter((o) => ids.includes(o.key.slice("rich/".length)) && o.updatedAt === OLD).length;
  assert.equal(await left(), 2);
  resetStores();      // what a deploy that names another database does: the bucket stays, and nothing in it is known
  assert.equal((await (await getStore()).listProjects()).length, 0);
  assert.equal((await runHousekeeping()).attachments.deleted, 0, "no project: that is what the wrong database looks like");
  assert.equal(await left(), 2);
  const docs = await getDocStore(), found = await docs.get<{ createdAt: string; foundAt: string }>(ATTACHMENTS, ids[0]);
  assert.equal(found?.createdAt, OLD, "the page still says when the picture came");
  assert.ok(Date.now() - Date.parse(found.foundAt) < 60_000);
  const foundDaysAgo = (days: number) => Promise.all(ids.map((id) => docs.patch(ATTACHMENTS, id, { foundAt: new Date(Date.now() - days * 86_400_000).toISOString() })));
  await foundDaysAgo(31);
  assert.equal((await runHousekeeping()).attachments.deleted, 0, "also when nobody looks for a month");
  assert.equal(await left(), 2);
  // Somebody believes that everything is gone, and starts again on the first day.
  await foundDaysAgo(0);
  await (await getStore()).createProject({ name: "Shop", slug: "shop" });
  assert.equal((await runHousekeeping()).attachments.deleted, 0, "found today, so there are thirty days to notice");
  assert.equal(await left(), 2);
  await docs.patch(ATTACHMENTS, ids[0], { foundAt: new Date(Date.now() - 31 * 86_400_000).toISOString() });
  assert.equal((await runHousekeeping()).attachments.deleted, 1);
  assert.equal(await left(), 1);
  // A person who presses the button means every file that the page has counted.
  await cleanAttachments({ olderThanDays: 0 });
  assert.equal(await left(), 0);
});
