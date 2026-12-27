import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The Files usage scan, round two: it must finish, run once at a time, never run for nothing,
  read a bounded amount, and say where a file is shown in words that fit the place.

  >>> WHY (security review, round two):
  - D6 — sessions were paged by their start time, which the device writes; 200 sessions sharing
    one start time made every page the same page, and the Files page and the daily clean-up failed
    for good. Tables were paged by offset (Firestore bills every skipped row).
  - D7 — every GET /api/files and every DELETE (even one naming a file that is not there) ran its
    own whole-workspace scan, and each Drive text file was downloaded whole.
  - D9 — a Drive file, a product doc, a setting, a session or the bin was labelled as a project
    "Doc" (or "Log") although it belongs to no project.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-secdata2-files-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-secdata2-files";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;

const { getStore, getDocStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { CLAUDE_SESSIONS } = await import("../src/lib/store/collections");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { saveAttachment, attachmentUrl, getAttachment } = await import("../src/lib/attachments");
const { saveDoc } = await import("../src/lib/resources");
const { cleanAttachments, deleteFiles, usageIndex, forgetUsage, MAX_TEXT_BYTES } = await import("../src/lib/files");
const filesRoute = await import("../src/app/api/files/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const WRITER = signPrincipal({ kind: "token", userId: "u_owner", name: "owner", email: null, role: "owner", scopes: ["read", "write"], tokenId: "tok_owner", deviceId: null });
// The once-a-day clean-up a GET may start would add a scan of its own; these tests count scans.
(globalThis as unknown as { __phdHousekeptDay?: string }).__phdHousekeptDay = new Date().toISOString().slice(0, 10);

let seq = 0;
async function image(name: string) {
  const a = await saveAttachment({ bytes: Buffer.from(`GIF89a-${name}-${seq++}`), ext: "gif", name, uploadedBy: "you", source: "paste" });
  return { id: a.id, md: `![${name}](${attachmentUrl(a.id)})` };
}

/** Count whole-workspace scans: each one starts by listing the tables. */
async function countScans(): Promise<{ readonly n: number; stop(): void }> {
  await getStore();
  const data = (globalThis as unknown as { __phdStores: { data: { rawTables(): Promise<string[]> } } }).__phdStores.data;
  const list = data.rawTables.bind(data);
  const box = { n: 0, stop: () => { delete (data as Partial<typeof data>).rawTables; } };
  data.rawTables = async () => { box.n++; return list(); };
  return box;
}

const SAME_START = "2026-01-01T00:00:00.000Z";
const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let lastSessionImage = "";

test("D6: sessions that share a start time are all read — the scan pages by document id", async () => {
  const docs = await getDocStore();
  const i = await image("deep-session");
  lastSessionImage = i.id;
  // 250 sessions, one start time; the image is in the session whose id sorts LAST (past every page of 200).
  for (let n = 0; n < 250; n++) {
    await docs.set(CLAUDE_SESSIONS, sid(n), {
      title: n === 249 ? "Fix the checkout" : `session ${n}`, startedAt: SAME_START, lastActivityAt: SAME_START, projectId: null, turnCount: 1,
      attachmentIds: n === 249 ? [i.id] : [], attachmentIdsAt: 1, deviceId: "dev-x", devices: ["dev-x"], userId: null,
    });
  }
  const { places } = await usageIndex();
  assert.deepEqual(places.get(i.id), [{ type: "session", id: sid(249), label: "Claude Code session: Fix the checkout", projectId: null }]);

  const page = await filesRoute.GET(new Request("http://x/api/files?kind=attachment", { headers: { [PRINCIPAL_HEADER]: WRITER } }));
  assert.equal(page.status, 200, "the Files page opens although 250 sessions share one start time");
  const row = ((await page.json()) as { files: Array<{ id: string; usedIn: unknown[] }> }).files.find((f) => f.id === i.id);
  assert.equal(row?.usedIn.length, 1);
});

test("D7: twenty-five Files pages opened at once cost two scans, and nobody gets one that started before they asked", async () => {
  const scans = await countScans();
  try {
    const first = usageIndex();
    const others = await Promise.all(Array.from({ length: 24 }, () => usageIndex()));
    assert.equal(scans.n, 2, "the running scan, then ONE more for everyone who asked while it ran");
    assert.ok(others.every((u) => u === others[0]));
    assert.notEqual(others[0], await first);

    const pages = await Promise.all(Array.from({ length: 25 }, () => filesRoute.GET(new Request("http://x/api/files?kind=attachment", { headers: { [PRINCIPAL_HEADER]: WRITER } }))));
    assert.ok(pages.every((r) => r.status === 200));
    // Two more in memory. On a busy PostgreSQL the pages wait for one of 10 connections, and the later ones ask when the first scan is over.
    assert.ok(scans.n - 2 <= 5, `25 concurrent GET /api/files — a few more scans, not 25 (${scans.n - 2})`);
  } finally {
    scans.stop();
  }
});

test("D7: a DELETE naming a file that is not there, and a clean-up with nothing old enough, read nothing", async () => {
  forgetUsage();
  const scans = await countScans();
  try {
    const r = await deleteFiles([{ kind: "attachment", id: "nothere0001.png" }, { kind: "attachment", id: "nothere0002.gif" }], false);
    assert.deepEqual(r, { deleted: 0, skipped: [{ kind: "attachment", id: "nothere0001.png", reason: "already gone" }, { kind: "attachment", id: "nothere0002.gif", reason: "already gone" }] });
    for (let n = 0; n < 5; n++) {
      const res = await filesRoute.DELETE(new Request("http://x/api/files", { method: "DELETE", headers: { [PRINCIPAL_HEADER]: WRITER, "content-type": "application/json" }, body: JSON.stringify({ ids: [{ kind: "attachment", id: `nothere${n}xyz.png` }] }) }));
      assert.equal(res.status, 200);
    }
    // Every attachment here was made today; nothing is older than a 30-day retention.
    assert.deepEqual(await cleanAttachments({ olderThanDays: 30 }), { deleted: 0, bytes: 0 });
    assert.equal(scans.n, 0, "no whole-workspace scan for files that do not exist or are too new to remove");

    // A real, unused file still goes through the scan (and is deleted).
    const gone = await image("really-unused");
    assert.equal((await deleteFiles([{ kind: "attachment", id: gone.id }], false)).deleted, 1);
    assert.equal(scans.n, 1);
    assert.equal(await getAttachment(gone.id), null);
  } finally {
    scans.stop();
  }
});

test("a clean-up that names no age deletes nothing when unused files are kept for ever (#card1664)", async () => {
  const { POST } = await import("../src/app/api/files/clean/route"), { saveFileSettings } = await import("../src/lib/attachments");
  const clean = async (body: object) => (await POST(new Request("http://x/api/files/clean", { method: "POST", headers: { [PRINCIPAL_HEADER]: WRITER, "content-type": "application/json" }, body: JSON.stringify(body) }))).json();
  const unused = await image("kept-for-ever");
  await saveFileSettings({ attachmentRetentionDays: 0 });
  assert.deepEqual(await clean({}), { deleted: 0, bytes: 0, olderThanDays: 0 });
  assert.ok(await getAttachment(unused.id));
  assert.ok((await clean({ olderThanDays: 0 })).deleted >= 1, "a person who asks for all of them says 0");
  assert.equal(await getAttachment(unused.id), null);
  await saveFileSettings({ attachmentRetentionDays: 30 });
});

test(`D7: a Drive text file is read up to ${MAX_TEXT_BYTES} bytes — a reference past that does not count`, async () => {
  assert.equal(MAX_TEXT_BYTES, 2 * 1024 * 1024);
  const store = await getStore();
  const early = await image("early"), late = await image("late"), small = await image("small");
  const big = (md: string, at: number) => { const b = Buffer.alloc(3 * 1024 * 1024, 0x20); b.write(md, at); return b; };
  const files: Array<{ name: string; body: Buffer }> = [
    { name: "big-head.md", body: big(early.md, 10) },
    { name: "big-tail.md", body: big(late.md, MAX_TEXT_BYTES + 4096) },
    { name: "notes.md", body: Buffer.from(`# Notes\n\n${small.md}\n`) },
  ];
  const keys = new Map<string, string>();
  for (const f of files) {
    const node = await store.upsertDriveFile({ key: `drive/${f.name}`, parentId: null, name: f.name, contentType: "text/markdown", size: f.body.length, addedBy: "you" });
    await getObjectStore().put(node.objectKey!, f.body, "text/markdown");
    keys.set(f.name, node.objectKey!);
  }

  const objects = await (globalThis as unknown as { __phdStores: { objects: Promise<{ get(k: string): Promise<Buffer | null>; getHead(k: string, n: number): Promise<Buffer | null> }> } }).__phdStores.objects;
  const get = objects.get.bind(objects), getHead = objects.getHead.bind(objects);
  const whole: string[] = [], heads: Array<[string, number]> = [];
  objects.get = async (k) => { whole.push(k); return get(k); };
  objects.getHead = async (k, n) => { heads.push([k, n]); return getHead(k, n); };
  try {
    const { places } = await usageIndex();
    assert.deepEqual(places.get(early.id)?.map((u) => [u.type, u.label, u.projectId]), [["drive", "Drive: big-head.md", null]]);
    assert.equal(places.get(late.id), undefined, "past the first 2 MB is not read — the documented restriction");
    assert.deepEqual(places.get(small.id)?.map((u) => u.type), ["drive"]);
    assert.ok(!whole.includes(keys.get("big-head.md")!) && !whole.includes(keys.get("big-tail.md")!), "a big file is never downloaded whole");
    assert.deepEqual(heads.filter(([k]) => k === keys.get("big-head.md") || k === keys.get("big-tail.md")).map(([, n]) => n), [MAX_TEXT_BYTES, MAX_TEXT_BYTES]);
  } finally {
    delete (objects as Partial<typeof objects>).get;
    delete (objects as Partial<typeof objects>).getHead;
  }
});

test("D9: places outside a project are labelled as what they are, not as a project doc", async () => {
  const store = await getStore();
  const project = await store.createProject({ name: "Shop", slug: "shop-d9" });
  const pid = project.id;
  const want: Array<{ id: string; type: string; label: RegExp; projectId: string | null }> = [];

  let i = await image("roadmap"); await store.addRoadmapItem({ projectId: pid, title: "Checkout v2", detail: i.md });
  want.push({ id: i.id, type: "roadmap", label: /^Roadmap: Checkout v2$/, projectId: pid });
  i = await image("bin");
  const note = await store.createNote({ projectId: pid, title: "Deleted note", content: i.md });
  await store.deleteNote(note.id);
  want.push({ id: i.id, type: "bin", label: /^Bin: /, projectId: pid });
  i = await image("group"); await store.createGroup({ name: "Platform", description: i.md });
  want.push({ id: i.id, type: "setting", label: /^Project group: Platform$/, projectId: null });
  i = await image("shortcut"); await store.createAbbreviation({ key: "logo", value: i.md });
  want.push({ id: i.id, type: "setting", label: /^Shortcut \$logo$/, projectId: null });
  i = await image("product"); await saveDoc("gcp:cloud-run", `Use it for web apps.\n\n${i.md}`);
  want.push({ id: i.id, type: "product", label: /^Product doc: gcp:cloud-run$/, projectId: null });

  const { places } = await usageIndex();
  for (const w of want) {
    const at = places.get(w.id) ?? [];
    assert.equal(at.length, 1, `${w.type}: ${JSON.stringify(at)}`);
    assert.equal(at[0].type, w.type);
    assert.match(at[0].label, w.label);
    assert.equal(at[0].projectId, w.projectId);
  }
  // the Drive and a session, checked above
  assert.equal(places.get(lastSessionImage)?.[0].type, "session");
});

/* ── Round three ──────────────────────────────────────────────────────────────────────────
  >>> WHY (round-two verification): a DELETE naming a file that IS there and still used ran a
  fresh whole-workspace scan every time (the list of files is one GET away); and a Drive file
  whose recorded size was small was downloaded whole, although that size is written before its
  bytes and two uploads under one name can leave a small size beside a large object.
*/
test("R3 D7: DELETEs naming a file that is still used cost one scan, not one each — and still delete nothing", async () => {
  const store = await getStore();
  const used = await image("still-used");
  const project = await store.createProject({ name: "Uses it", slug: "uses-it-r3" });
  await store.updateProject(project.id, { description: used.md } as never);
  forgetUsage();
  const scans = await countScans();
  try {
    for (let n = 0; n < 5; n++) {
      const res = await filesRoute.DELETE(new Request("http://x/api/files", { method: "DELETE", headers: { [PRINCIPAL_HEADER]: WRITER, "content-type": "application/json" }, body: JSON.stringify({ ids: [{ kind: "attachment", id: used.id }] }) }));
      assert.equal(res.status, 200);
      const body = (await res.json()) as { deleted: number; skipped: Array<{ reason: string }> };
      assert.equal(body.deleted, 0);
      assert.match(body.skipped[0].reason, /^still shown in /);
    }
    assert.equal(scans.n, 1, "the remembered answer already shows it in use");
    assert.ok(await getAttachment(used.id));
    // An unused file named with it still gets the fresh scan that deleting needs.
    const unused = await image("unused-beside-used");
    assert.equal((await deleteFiles([{ kind: "attachment", id: used.id }, { kind: "attachment", id: unused.id }], false)).deleted, 1);
    assert.equal(scans.n, 2);
    assert.equal(await getAttachment(unused.id), null);
  } finally {
    scans.stop();
  }
});

test("R3 D7: a Drive file is never read whole, whatever size its row records", async () => {
  const store = await getStore();
  const late = await image("late-in-mislabelled");
  const body = Buffer.alloc(3 * 1024 * 1024, 0x20);
  body.write(late.md, MAX_TEXT_BYTES + 4096);
  // The row says 10 bytes, as one from before 27 Dec 2026 can: two uploads under one name left the size of the one. The object is 3 MB.
  const node = await store.upsertDriveFile({ key: "drive/mislabelled.md", parentId: null, name: "mislabelled.md", contentType: "text/markdown", size: 10, addedBy: "you" });
  await getObjectStore().put(node.objectKey!, body, "text/markdown");
  const objects = await (globalThis as unknown as { __phdStores: { objects: Promise<{ get(k: string): Promise<Buffer | null> }> } }).__phdStores.objects;
  const get = objects.get.bind(objects);
  const whole: string[] = [];
  objects.get = async (k) => { whole.push(k); return get(k); };
  try {
    const { places } = await usageIndex();
    assert.ok(!whole.includes(node.objectKey!), "read with getHead, never downloaded whole");
    assert.equal(places.get(late.id), undefined, "past the first 2 MB, as documented");
  } finally {
    delete (objects as Partial<typeof objects>).get;
  }
});
