import { createBackup, listBackups, restoreBackup, restoreExternal, deleteBackup, backupRoot } from "@/lib/backup";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard, readJson } from "@/lib/api";

/** List snapshots (newest first) + where they're kept. */
export async function GET() {
  return json({ backups: await listBackups(), backupDir: backupRoot() });
}

/**
 * { action: "create", note? } | { action: "restore", name } | { action: "delete", name }.
 * Restore overwrites the live workspace — it snapshots the current state first.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ action?: string; name?: string; note?: string; path?: string }>(req);
  const actor = req.headers.get("authorization") ? "ai" : "you";

  if (b.action === "create") {
    const info = await createBackup(b.note);
    recordActivity({ actor, action: `Backed up the workspace (${info.name})`, kind: "settings" });
    return json({ ok: true, backup: info, backups: await listBackups() }, 201);
  }
  if (b.action === "restore") {
    if (!b.name) return fail("name is required");
    const res = await restoreBackup(b.name);
    if (res.ok) recordActivity({ actor, action: `Restored the workspace from ${b.name}`, kind: "settings" });
    return json({ ...res, backups: await listBackups() }, res.ok ? 200 : 400);
  }
  if (b.action === "restore-external") {
    if (!b.path?.trim()) return fail("path is required");
    const res = await restoreExternal(b.path);
    if (res.ok) recordActivity({ actor, action: `Restored the workspace from ${b.path}`, kind: "settings" });
    return json({ ...res, backups: await listBackups() }, res.ok ? 200 : 400);
  }
  if (b.action === "delete") {
    if (!b.name) return fail("name is required");
    const res = await deleteBackup(b.name);
    return json({ ...res, backups: await listBackups() }, res.ok ? 200 : 400);
  }
  return fail("unknown action — use create | restore | restore-external | delete");
}
