import { storageStatus, relocateData, probeDatabase } from "@/lib/storage";
import { migrateDatabase } from "@/lib/migrate";
import type { DbConfig } from "@/lib/config";
import { resetApplication } from "@/lib/reset";
import { loadConfig, saveConfig } from "@/lib/config";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard, readJson } from "@/lib/api";

/** Where the workspace lives, its size, and the volumes it could move to. */
export async function GET() {
  return json(await storageStatus());
}

/**
 * Storage actions:
 *  - { action: "use-local" }      → one-click local setup (portable defaults, marks setup done)
 *  - { action: "relocate", dir }  → move the workspace (e.g. onto an SSD)
 *  - { action: "test-db", backend, host, port } → probe a database server
 *  - { action: "migrate-db", db, confirm: "MIGRATE" } → MOVE every row to another database backend
 *
 * >>> migrate-db is the ONLY way to change database backend without losing the workspace: a
 * folder backup restores files, and a server database is not a file in that folder.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ action?: string; dir?: string; backend?: string; host?: string; port?: number; backupFirst?: boolean; confirm?: string; db?: Partial<DbConfig>; allowNonEmpty?: boolean }>(req);
  const actor = req.headers.get("authorization") ? "ai" : "you";

  if (b.action === "reset") {
    // >>> RESTRICTION: irreversible — require the exact typed confirmation phrase.
    if (b.confirm !== "RESET") return fail('type RESET to confirm (send { confirm: "RESET" })');
    const res = await resetApplication({ backupFirst: b.backupFirst !== false });
    if (res.ok) recordActivity({ actor, action: "Reset the application to a fresh state", kind: "settings" });
    return json({ ...res, status: await storageStatus() }, res.ok ? 200 : 400);
  }

  if (b.action === "use-local") {
    // The zero-config path a layman clicks: SQLite + local files, right here.
    const cfg = loadConfig();
    saveConfig({ ...cfg, db: { ...cfg.db, backend: "sqlite", path: cfg.db.path || "phd.db" }, objects: { ...cfg.objects, backend: "fs", dir: cfg.objects.dir || "objects" }, setupComplete: true });
    recordActivity({ actor, action: "Set up storage on this computer", kind: "settings" });
    return json({ ok: true, message: "Ready — your workspace is stored on this computer.", status: await storageStatus() });
  }

  if (b.action === "relocate") {
    if (!b.dir?.trim()) return fail("choose a folder to move to");
    const res = await relocateData(b.dir.trim());
    if (res.ok) recordActivity({ actor, action: `Moved the workspace to ${res.dataDir}`, kind: "settings" });
    return json({ ...res, status: await storageStatus() }, res.ok ? 200 : 400);
  }

  if (b.action === "migrate-db") {
    if (!b.db?.backend) return fail("db (the target database config) is required");
    const res = await migrateDatabase(b.db as DbConfig, { confirm: b.confirm, allowNonEmpty: b.allowNonEmpty === true });
    if (res.ok) recordActivity({ actor, action: `Migrated the workspace from ${res.from} to ${res.to} (${res.totalRows} rows)`, kind: "settings" });
    return json({ ...res, status: await storageStatus() }, res.ok ? 200 : 400);
  }

  if (b.action === "test-db") {
    if (!b.backend) return fail("backend is required");
    return json(await probeDatabase({ backend: b.backend, host: b.host || "127.0.0.1", port: b.port }));
  }

  return fail("unknown action — use use-local | relocate | test-db | migrate-db | reset");
}
