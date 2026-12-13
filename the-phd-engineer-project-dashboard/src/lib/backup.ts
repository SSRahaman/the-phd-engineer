import "server-only";
import { cp, mkdir, readdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import { resetStores } from "./store";
import { dirSize } from "./storage";


/**
 * Local backup & restore — a self-contained, restorable snapshot of the whole
 * workspace (adapted from kflow's backup design: one folder per backup + a
 * manifest, newest-first listing, validated restore).
 *
 *   <backupDir>/phd-backup-<timestamp>/
 *     ├── data/           (the entire data dir: SQLite file + every object)
 *     └── manifest.json   (when, sizes, backend — what a restore is getting)
 *
 * >>> WHY copy the whole data dir: with SQLite + local files the data dir IS the
 * workspace, so a directory copy is a complete, restorable snapshot — no dump
 * tool required. The DB handle is CLOSED (WAL checkpointed) first, so the copy is
 * consistent rather than a half-written page.
 *
 * >>> RESTRICTION: a restore OVERWRITES the live workspace, so it always takes a
 * safety snapshot of the current state first — an undo for a mistaken restore.
 */

const PREFIX = "phd-backup-";
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);

export interface BackupInfo { name: string; path: string; createdAt: string; sizeBytes: number; note?: string; complete?: boolean; warning?: string }

const absDataDir = (): string => {
  const cfg = loadConfig();
  return path.isAbsolute(cfg.dataDir) ? cfg.dataDir : path.join(process.cwd(), cfg.dataDir);
};
/** Backups live NEXT TO the data dir (so they travel with it onto an SSD). */
export const backupRoot = (): string => path.join(path.dirname(absDataDir()), "phd-backups");

/** Snapshot the workspace. Returns the created backup. */
export async function createBackup(note?: string): Promise<BackupInfo> {
  const from = absDataDir();
  const name = PREFIX + stamp();
  const folder = path.join(backupRoot(), name);
  await mkdir(folder, { recursive: true });

  resetStores();                                   // checkpoint WAL + release the lock → consistent copy
  await cp(from, path.join(folder, "data"), { recursive: true });

  const cfg = loadConfig();
  const sizeBytes = await dirSize(path.join(folder, "data"));
  // >>> Design by Contract: a folder backup is COMPLETE only when everything
  // lives in the folder — SQLite (a file) + FS objects. A server DB (mariadb/
  // postgres) or a remote object store is NOT captured here, so we flag it rather
  // than hand back a false "lossless" copy the user would trust.
  const complete = cfg.db.backend === "sqlite" && cfg.objects.backend === "fs";
  const warning = complete ? undefined
    : `This backup captured your files, but ${cfg.db.backend !== "sqlite" ? `the database is on ${cfg.db.backend}` : `objects are on ${cfg.objects.backend}`} — back that up separately.`;
  const manifest = {
    createdAt: new Date().toISOString(),
    dataDir: from,
    dbBackend: cfg.db.backend,
    objectBackend: cfg.objects.backend,
    complete, warning: warning ?? null,
    sizeBytes,
    note: note || null,
    app: "the-phd-engineer-project-dashboard",
  };
  await writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { name, path: folder, createdAt: manifest.createdAt, sizeBytes, note: note || undefined, complete, warning };
}

export async function listBackups(): Promise<BackupInfo[]> {
  const root = backupRoot();
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const out = await Promise.all(entries
      .filter((e) => e.isDirectory() && e.name.startsWith(PREFIX))
      .map(async (e) => {
        const folder = path.join(root, e.name);
        let createdAt = "", sizeBytes = 0, note: string | undefined, complete: boolean | undefined, warning: string | undefined;
        try {
          const m = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8"));
          createdAt = m.createdAt; sizeBytes = m.sizeBytes ?? 0; note = m.note ?? undefined;
          complete = m.complete ?? true; warning = m.warning ?? undefined;
        } catch { createdAt = (await stat(folder)).mtime.toISOString(); }
        return { name: e.name, path: folder, createdAt, sizeBytes, note, complete, warning };
      }));
    return out.sort((a, b) => b.name.localeCompare(a.name)); // newest first
  } catch { return []; }
}

/**
 * Core restore: overwrite the live workspace with `srcDataDir`, taking a SAFETY
 * snapshot first so a mistaken restore is undoable. Shared by same-machine and
 * external restores.
 */
async function restoreFromDir(srcDataDir: string, label: string): Promise<{ ok: boolean; message: string; safetyBackup?: string }> {
  const target = absDataDir();
  let safety: string | undefined;
  try { safety = (await createBackup(`safety snapshot before restoring ${label}`)).name; }
  catch { /* first-run / empty workspace — nothing to protect */ }
  try {
    resetStores();
    await rm(target, { recursive: true, force: true });
    await cp(srcDataDir, target, { recursive: true });
    resetStores();
    return { ok: true, message: `Restored ${label}.`, safetyBackup: safety };
  } catch (e) {
    resetStores();
    return { ok: false, message: `Restore failed: ${(e as Error).message}${safety ? ` (your data is still in ${safety})` : ""}` };
  }
}

/*
  >>> A folder restore only brings data back when THIS install reads its data from that folder.
  Restoring a SQLite snapshot into an install pointed at MariaDB copies `phd.db` into place, where
  nothing ever opens it — and the old code answered "Restored." over an empty workspace. Refuse,
  and say which order the steps go in.
*/
async function refuseIncompatible(folder: string): Promise<{ ok: false; message: string } | null> {
  let manifestBackend: string | null = null;
  try { manifestBackend = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")).dbBackend ?? null; }
  catch { /* no manifest — an older or hand-made folder; assume the portable default */ }
  const compat = restoreCompatibility(manifestBackend);
  return compat.ok ? null : { ok: false, message: compat.reason! };
}

/** Restore one of THIS machine's backups (by name). */
export async function restoreBackup(name: string): Promise<{ ok: boolean; message: string; safetyBackup?: string }> {
  if (!new RegExp(`^${PREFIX}[\\w.-]+$`).test(name)) return { ok: false, message: "Invalid backup name." };
  const folder = path.join(backupRoot(), name);
  const src = path.join(folder, "data");
  try { await stat(src); } catch { return { ok: false, message: "That backup has no data folder." }; }
  const refused = await refuseIncompatible(folder);
  if (refused) return refused;
  return restoreFromDir(src, name);
}

/**
 * Restore from a backup folder anywhere on disk (an external SSD, a copy carried
 * from another machine). `dir` may be a phd-backup folder (containing `data/`) OR
 * a data dir itself (containing `phd.db`).
 */
export async function restoreExternal(dir: string): Promise<{ ok: boolean; message: string; safetyBackup?: string }> {
  const p = path.resolve(dir.trim());
  let src: string | null = null;
  if (existsSync(path.join(p, "data", "phd.db"))) src = path.join(p, "data");
  else if (existsSync(path.join(p, "data")) && existsSync(path.join(p, "manifest.json"))) src = path.join(p, "data");
  else if (existsSync(path.join(p, "phd.db"))) src = p; // pointed straight at a data dir
  if (!src) return { ok: false, message: "No PhD-Engineer workspace found there — pick a backup folder (with a data/ subfolder) or a data folder (with phd.db)." };
  const refused = await refuseIncompatible(p);
  if (refused) return refused;
  return restoreFromDir(src, path.basename(p) || "external backup");
}

export async function deleteBackup(name: string): Promise<{ ok: boolean; message: string }> {
  if (!new RegExp(`^${PREFIX}[\\w.-]+$`).test(name)) return { ok: false, message: "Invalid backup name." };
  await rm(path.join(backupRoot(), name), { recursive: true, force: true });
  return { ok: true, message: "Backup deleted." };
}

/**
 * Would restoring this backup into the CURRENT setup actually work?
 *
 * >>> A folder backup restores FILES. If the app now reads a database server, the restored
 * `phd.db` is never opened and the workspace stays empty — while the restore says "Restored." This
 * is the check that stops that sentence being printed.
 */
export function restoreCompatibility(manifestDbBackend: string | null | undefined): { ok: boolean; reason?: string } {
  const cur = loadConfig().db.backend;
  const from = manifestDbBackend || "sqlite";
  if (from === cur) return { ok: true };
  return {
    ok: false,
    reason: `That snapshot holds a ${from} workspace, but this install reads its data from ${cur}. Restoring the folder would not bring the data back — the ${from} database would sit there unread. Switch this install to ${from} first (Settings → Storage), restore, then migrate to ${cur}.`,
  };
}
