import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Devices, Claude Code session sync and the Files list — through the functions the routes call.

  >>> WHY: these are the promises of "work on any machine": a transcript arrives exactly once
  however the upload is retried; a session lands on the right project on a machine that was never
  set up by hand; an image pasted into Claude Code shows up under that project's files; and
  nothing a card still shows is deleted by a clean-up.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-sync-"));
if (process.env.FIRESTORE_EMULATOR_HOST) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `sync${Date.now().toString(36)}`;
  delete process.env.PHD_FIRESTORE_DATABASE;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-sync";
delete process.env.PHD_GCS_BUCKET;

const { getStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { registerDevice, linkDevicePath, resolveProject, removeDevice, getDevice, cleanPath } = await import("../src/lib/devices");
const { applySync, listTurns, lastTurns, rawTranscript, forgetSession, saveClaudeFiles, listClaudeFiles } = await import("../src/lib/claude/sync");
const { getSession, listSessions } = await import("../src/lib/claude/sessions");
const { listFiles, deleteFiles, cleanAttachments, runHousekeeping } = await import("../src/lib/files");
const { saveAttachment, attachmentUrl, saveFileSettings, getFileSettings } = await import("../src/lib/attachments");
const { mintToken } = await import("../src/lib/auth/tokens");
const { principalForToken } = await import("../src/lib/auth/authenticate");
const { localPrincipal } = await import("../src/lib/auth/principal");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const line = (o: unknown) => JSON.stringify(o) + "\n";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const SESSION = "0a1b2c3d-1111-2222-3333-444455556666";
const DEVICE = "dev-laptop-01";

let projectId = "";

test("devices: register, link a folder, resolve a working directory to its project", async () => {
  const store = await getStore();
  const project = await store.createProject({ name: "Shop", slug: "shop" });
  await store.updateProject(project.id, { repoUrl: "git@github.com:acme/shop.git" });
  const other = await store.createProject({ name: "Docs", slug: "docs", rootPath: "/srv/docs" });
  projectId = project.id;

  assert.ok("error" in (await registerDevice({ id: "x", name: "bad" }, localPrincipal())), "an id that short is refused");
  const d = await registerDevice({ id: DEVICE, name: "Work laptop", hostname: "wl.local", platform: "darwin", agentVersion: "1.0.0" }, localPrincipal());
  assert.ok(!("error" in d) && d.name === "Work laptop");
  await linkDevicePath(DEVICE, project.id, "/Users/me/code/shop/");
  assert.deepEqual((await getDevice(DEVICE))?.paths, { [project.id]: "/Users/me/code/shop/" });

  assert.equal(cleanPath("relative/path"), null, "only absolute paths are kept");
  assert.equal(cleanPath("C:\\work\\shop\\"), "C:\\work\\shop");

  const byLink = await resolveProject({ cwd: "/Users/me/code/shop/src/api", deviceId: DEVICE });
  assert.deepEqual([byLink?.project.id, byLink?.via], [project.id, "link"]);
  assert.equal(await resolveProject({ cwd: "/Users/me/code/shopping", deviceId: DEVICE }), null, "a sibling folder with the same prefix is not inside it");
  const byRemote = await resolveProject({ cwd: "/somewhere/else", deviceId: "dev-desktop-02", remoteUrl: "https://github.com/Acme/Shop.git" });
  assert.deepEqual([byRemote?.project.id, byRemote?.via], [project.id, "remote"], "a machine that never linked resolves by the git remote");
  const byPath = await resolveProject({ cwd: "/srv/docs/guide" });
  assert.deepEqual([byPath?.project.id, byPath?.via], [other.id, "path"]);
});

test("a folder that is linked to another project leaves the one before, on Devices and for its sessions (#card1662)", async () => {
  const store = await getStore(), id = "dev-linked-again";
  await registerDevice({ id, name: "Studio" }, localPrincipal());
  const [first, second, third] = [await store.createProject({ name: "First", slug: "first" }), await store.createProject({ name: "Second", slug: "second" }), await store.createProject({ name: "Third", slug: "third" })];
  await linkDevicePath(id, first.id, "/work/atlas");
  await linkDevicePath(id, third.id, "/work/atlas/packages/web");
  await linkDevicePath(id, second.id, "/work/Atlas/");
  assert.deepEqual((await getDevice(id))?.paths, { [third.id]: "/work/atlas/packages/web", [second.id]: "/work/Atlas/" }, "a folder inside it keeps its own project");
  assert.equal((await resolveProject({ cwd: "/work/atlas/src", deviceId: id }))?.project.id, second.id);
  await linkDevicePath(id, second.id, null);
  assert.deepEqual((await getDevice(id))?.paths, { [third.id]: "/work/atlas/packages/web" });
});

test("a computer says whether background sync is on, and one that does not say so stays unknown (#card1407)", async () => {
  const id = "dev-background-01";
  const says = async (backgroundSync?: unknown) => {
    const d = await registerDevice({ id, name: "Background", backgroundSync }, localPrincipal());
    assert.ok(!("error" in d));
    assert.equal((await getDevice(id))?.backgroundSync, d.backgroundSync);
    return d.backgroundSync;
  };
  assert.equal(await says(true), true);
  assert.equal(await says(false), false);
  assert.equal(await says(), null, "phd 0.3.5 and older send no such field: what a newer one said before is not true any more");
  assert.equal(await says("yes"), null);
  assert.equal(await removeDevice(id), true);
});

test("a device token is bound to its device, and removing the device revokes it", async () => {
  const { raw } = await mintToken({ kind: "device", name: "phd on desktop", userId: null, scopes: ["write"] });
  const who = (await principalForToken(raw))!;
  const d = await registerDevice({ id: "dev-desktop-02", name: "Desktop" }, who);
  assert.ok(!("error" in d));
  assert.equal((await principalForToken(raw))?.deviceId, "dev-desktop-02");
  assert.equal(await removeDevice("dev-desktop-02"), true);
  assert.equal(await principalForToken(raw), null);
});

const part1 =
  line({ type: "user", uuid: "u1", cwd: "/Users/me/code/shop", gitBranch: "main", timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: [{ type: "text", text: "Why is the header misaligned?" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] } }) +
  line({ type: "assistant", uuid: "a1", timestamp: "2026-12-01T10:00:04Z", message: { role: "assistant", model: "claude-x", content: [{ type: "text", text: "The flex container wraps." }, { type: "tool_use", name: "Edit", input: {} }] } });
const part2 =
  line({ type: "user", uuid: "u2", timestamp: "2026-12-01T10:05:00Z", message: { role: "user", content: "Now add a test — naïve café ☕" } }) +
  line({ type: "assistant", uuid: "a2", timestamp: "2026-12-01T10:05:09Z", message: { role: "assistant", content: [{ type: "text", text: "Added." }] } });

test("sync: pieces arrive once, in order; a wrong offset is answered with where to continue", async () => {
  const bad = await applySync({ deviceId: DEVICE, sessionId: SESSION, offset: 0, chunk: '{"half":' }, localPrincipal());
  assert.deepEqual([bad.ok, bad.ok ? 0 : bad.status], [false, 400], "half a line is refused");
  assert.equal((await applySync({ deviceId: "dev-unknown-99", sessionId: SESSION, offset: 0, chunk: part1 }, localPrincipal())).ok, false);

  const r1 = await applySync({ deviceId: DEVICE, sessionId: SESSION, cwd: "/Users/me/code/shop", offset: 0, chunk: part1 }, localPrincipal());
  assert.ok(r1.ok);
  assert.equal(r1.byteCount, Buffer.byteLength(part1));
  assert.equal(r1.turnCount, 2);
  assert.equal(r1.projectId, projectId, "resolved from the folder this device linked");

  const again = await applySync({ deviceId: DEVICE, sessionId: SESSION, offset: 0, chunk: part1 }, localPrincipal());
  assert.deepEqual(again, { ok: false, status: 409, expectedOffset: Buffer.byteLength(part1) }, "a retry of a stored piece is told where the copy ends");
  const gap = await applySync({ deviceId: DEVICE, sessionId: SESSION, offset: 999_999, chunk: part2 }, localPrincipal());
  assert.deepEqual(gap, { ok: false, status: 409, expectedOffset: Buffer.byteLength(part1) });

  const r2 = await applySync({ deviceId: DEVICE, sessionId: SESSION, offset: Buffer.byteLength(part1), chunk: part2 }, localPrincipal());
  assert.ok(r2.ok);
  assert.equal(r2.byteCount, Buffer.byteLength(part1 + part2), "offsets are BYTES — the multi-byte characters count as they are stored");
  assert.equal(r2.turnCount, 4);

  const s = (await getSession(SESSION))!;
  assert.equal(s.title, "Why is the header misaligned?");
  assert.equal(s.model, "claude-x");
  assert.equal(s.gitBranch, "main");
  assert.equal(s.deviceName, "Work laptop");
  assert.equal(s.parts, 2);
  assert.equal(s.lineCount, 4);
  assert.equal(s.lastActivityAt, "2026-12-01T10:05:09.000Z");
  assert.equal(s.status, "idle", "active is derived from the last upload being recent AND activity; an old transcript is idle");
  assert.equal(await rawTranscript(SESSION), part1 + part2, "the archive is byte-for-byte what was sent");

  const turns = await listTurns(SESSION);
  assert.deepEqual(turns.map((t) => [t.seq, t.role]), [[0, "user"], [1, "assistant"], [2, "user"], [3, "assistant"]]);
  assert.deepEqual(turns[1].tools, ["Edit"]);
  assert.equal(turns[2].text, "Now add a test — naïve café ☕");
  assert.deepEqual((await listTurns(SESSION, 1)).map((t) => t.seq), [2, 3]);
  assert.deepEqual((await lastTurns(SESSION, 2)).map((t) => t.seq), [2, 3]);
  assert.equal((await listSessions({ projectId })).length, 1);

  const ended = await applySync({ deviceId: DEVICE, sessionId: SESSION, offset: r2.byteCount, chunk: "", event: "end" }, localPrincipal());
  assert.ok(ended.ok && ended.added === 0);
  assert.equal((await getSession(SESSION))?.status, "ended");
});

test("an image pasted into Claude Code is filed under the session's project — once", async () => {
  const turns = await listTurns(SESSION);
  assert.equal(turns[0].attachments.length, 1);
  const url = turns[0].attachments[0];
  assert.match(url, /^\/api\/uploads\/c[0-9a-f]{30}\.png$/);
  const stored = await getObjectStore().get(`rich/${url.split("/").pop()}`);
  assert.deepEqual(stored, Buffer.from(PNG, "base64"));

  const files = await listFiles({ project: projectId, kind: "attachment" });
  assert.equal(files.files.length, 1);
  const f = files.files[0];
  assert.deepEqual([f.source, f.sessionId, f.sessionTitle, f.projectId, f.uploadedBy], ["claude", SESSION, "Why is the header misaligned?", projectId, "Work laptop"]);

  // The same image in another session is the same file.
  const other = "ffffffff-1111-2222-3333-444455556666";
  await applySync({ deviceId: DEVICE, sessionId: other, cwd: "/Users/me/code/shop", offset: 0, chunk: part1 }, localPrincipal());
  assert.equal((await listFiles({ kind: "attachment" })).files.length, 1);
  assert.equal(await forgetSession(other), true);
  assert.equal(await getSession(other), null);
  assert.deepEqual(await listTurns(other), []);
  assert.equal(await rawTranscript(other), null);
});

test("files: used ones are protected, unused ones are cleaned, assets go to the bin", async () => {
  const store = await getStore();
  const board = await store.createBoard({ projectId, title: "Shop board" });
  const col = await store.createColumn({ boardId: board.id, title: "Backlog" });
  const png = Buffer.from(PNG, "base64");
  const used = await saveAttachment({ bytes: png, ext: "png", name: "header.png", uploadedBy: "you", source: "paste" });
  const loose = await saveAttachment({ bytes: Buffer.concat([png, Buffer.from([1])]), ext: "png", name: "scratch.png", projectId, uploadedBy: "you", source: "drop" });
  const card = await store.createCard({ columnId: col.id, title: "Header wraps", body: `<p>See</p><img src="${attachmentUrl(used.id)}">` });

  const all = await listFiles({ kind: "attachment" });
  const row = all.files.find((f) => f.id === used.id)!;
  assert.deepEqual(row.usedIn.map((u) => [u.type, u.id]), [["card", card.id]]);
  assert.equal(row.projectId, projectId, "an upload with no project is filed where its content lives");
  assert.equal(all.totals.count, 3);
  // Only the scratch file. The image pasted into Claude Code is shown by that session's turns,
  // and the session is still stored — it used to count as unused, and housekeeping deleted it.
  assert.equal(all.totals.unused, 1, "the scratch file is shown by no saved content");
  assert.deepEqual(all.files.find((f) => f.source === "claude")!.usedIn.map((u) => u.id), [SESSION], "a stored session still shows its pasted image");
  assert.equal((await listFiles({ kind: "attachment", unused: true })).files.length, 1);
  assert.equal((await listFiles({ q: "scratch" })).files.length, 1);
  assert.equal((await listFiles({ project: "_none", kind: "attachment" })).files.length, 0);

  const del = await deleteFiles([{ kind: "attachment", id: used.id }, { kind: "attachment", id: "../../etc/passwd" }, { kind: "nope", id: "x" }], false);
  assert.equal(del.deleted, 0);
  assert.match(del.skipped.find((s) => s.id === used.id)!.reason, /still shown in/);
  assert.ok(await getObjectStore().get(`rich/${used.id}`), "the bytes are untouched");

  const notYet = await cleanAttachments({ olderThanDays: 30 });
  assert.equal(notYet.deleted, 0, "nothing is old enough");
  const cleaned = await cleanAttachments({ olderThanDays: 0 });
  assert.equal(cleaned.deleted, 1, "the scratch file only: the session image is still shown");
  assert.equal(await getObjectStore().get(`rich/${loose.id}`), null);
  assert.ok(await getObjectStore().get(`rich/${used.id}`), "what a card shows survives a clean-up");

  const forced = await deleteFiles([{ kind: "attachment", id: used.id }], true);
  assert.equal(forced.deleted, 1);
  assert.equal(await getObjectStore().get(`rich/${used.id}`), null);

  await getObjectStore().put(`assets/${projectId}/logo.png`, png, "image/png");
  const asset = await store.upsertAsset({ projectId, folder: "", name: "logo.png", key: `assets/${projectId}/logo.png`, contentType: "image/png", size: png.length });
  assert.equal((await listFiles({ project: projectId, kind: "asset" })).files[0].url.split("?")[0], `/api/assets/${asset.id}`);
  assert.equal((await deleteFiles([{ kind: "asset", id: asset.id }], false)).deleted, 1);
  assert.equal((await store.listTrash()).some((t) => t.kind === "asset" && t.entityId === asset.id), true, "an asset is restorable from the bin");
});

test("files left under rich/ without a record are picked up; retention settings round-trip; housekeeping runs", async () => {
  await getObjectStore().put("rich/oldUploadFromBefore01.png", Buffer.from(PNG, "base64"), "image/png");
  const report = await runHousekeeping();
  assert.equal(report.attachments.deleted, 0, "it was only just created, so it is inside the retention window");
  assert.equal((await listFiles({ kind: "attachment" })).files.some((f) => f.id === "oldUploadFromBefore01.png"), true);

  assert.deepEqual(await getFileSettings(), { attachmentRetentionDays: 30, binRetentionDays: 30 });
  assert.deepEqual(await saveFileSettings({ attachmentRetentionDays: 7, binRetentionDays: "x" }), { attachmentRetentionDays: 7, binRetentionDays: 30 });
  assert.deepEqual(await saveFileSettings({ attachmentRetentionDays: -4 }), { attachmentRetentionDays: 7, binRetentionDays: 30 }, "a nonsense value changes nothing");
});

test("a device's .claude files replace the previous report", async () => {
  assert.equal(await saveClaudeFiles(DEVICE, [
    { kind: "memory", project: "shop", name: "MEMORY.md", rel: "memory/MEMORY.md", content: "# notes" },
    { kind: "skill", project: null, name: "the-phd-engineer", rel: "skills/the-phd-engineer/SKILL.md", description: "The SOP", content: "must not be stored" },
    { kind: "weird", rel: "x" }, "junk",
  ]), 2);
  const files = await listClaudeFiles(DEVICE);
  assert.deepEqual(files.map((f) => [f.kind, f.name, f.content]), [["memory", "MEMORY.md", "# notes"], ["skill", "the-phd-engineer", null]]);
  assert.equal(await saveClaudeFiles(DEVICE, [{ kind: "memory", name: "b.md", rel: "memory/b.md", content: "b" }]), 1);
  assert.deepEqual((await listClaudeFiles(DEVICE)).map((f) => f.name), ["b.md"]);
});

test("one line longer than a chunk is accepted when it is sent alone — a large paste must not block a session", async () => {
  const big = "bbbbbbbb-1111-2222-3333-444455556666";
  const first = line({ type: "user", uuid: "b1", timestamp: "2026-01-02T10:00:00.000Z", sessionId: big, cwd: "/Users/me/code/shop", message: { role: "user", content: "Look at this log" } });
  const huge = line({ type: "user", uuid: "b2", parentUuid: "b1", timestamp: "2026-01-02T10:00:05.000Z", sessionId: big, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "x".repeat(4_300_000) }] } });
  const tail = line({ type: "assistant", uuid: "b3", parentUuid: "b2", timestamp: "2026-01-02T10:00:09.000Z", sessionId: big, message: { role: "assistant", content: [{ type: "text", text: "The log shows a timeout." }] } });

  // Two lines that together pass the limit are refused: the device must split at the line end.
  const both = await applySync({ deviceId: DEVICE, sessionId: big, cwd: "/Users/me/code/shop", offset: 0, chunk: first + huge }, localPrincipal());
  assert.equal(both.ok, false);
  assert.match((both as { error: string }).error, /sent alone/);

  const a = await applySync({ deviceId: DEVICE, sessionId: big, cwd: "/Users/me/code/shop", offset: 0, chunk: first }, localPrincipal());
  assert.equal(a.ok, true);
  const b = await applySync({ deviceId: DEVICE, sessionId: big, offset: Buffer.byteLength(first), chunk: huge }, localPrincipal());
  assert.equal(b.ok, true, JSON.stringify(b).slice(0, 200));
  const c = await applySync({ deviceId: DEVICE, sessionId: big, offset: Buffer.byteLength(first + huge), chunk: tail }, localPrincipal());
  assert.equal(c.ok, true);
  assert.equal((c as { byteCount: number }).byteCount, Buffer.byteLength(first + huge + tail));
  assert.equal(await rawTranscript(big), first + huge + tail, "the stored copy is byte-for-byte what the device has");
  assert.equal((await lastTurns(big, 5)).at(-1)?.text, "The log shows a timeout.");
  assert.equal(await forgetSession(big), true);
});

test(".claude files with long paths that share a beginning are all kept", async () => {
  const deep = "memory/" + "a-very-long-folder-name/".repeat(12);
  assert.equal(await saveClaudeFiles(DEVICE, [
    { kind: "memory", project: "shop", name: "one.md", rel: `${deep}one.md`, content: "1" },
    { kind: "memory", project: "shop", name: "two.md", rel: `${deep}two.md`, content: "2" },
  ]), 2);
  assert.deepEqual((await listClaudeFiles(DEVICE)).map((f) => f.name).sort(), ["one.md", "two.md"]);
});
