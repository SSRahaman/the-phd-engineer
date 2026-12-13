import "server-only";
import { rm, mkdir } from "node:fs/promises";
import path from "node:path";
import { loadConfig, saveConfig } from "./config";
import { resetStores } from "./store";
import { createBackup } from "./backup";

/**
 * Reset the application to a just-installed state — the "start fresh" button.
 * (Inspired by kflow's reset.ts.)
 *
 * >>> RESTRICTION (irreversible): this deletes the ENTIRE workspace (the SQLite
 * file + every uploaded object). So, like kflow, it BACKS UP FIRST when asked and
 * ABORTS if that backup fails — nothing is deleted unless a safety copy exists.
 * The UI additionally requires a typed confirmation. Afterwards `setupComplete`
 * is false, so the setup wizard runs again.
 */

const absDataDir = (): string => {
  const cfg = loadConfig();
  return path.isAbsolute(cfg.dataDir) ? cfg.dataDir : path.join(process.cwd(), cfg.dataDir);
};

export async function resetApplication(opts: { backupFirst?: boolean }): Promise<{ ok: boolean; message: string; backup?: string }> {
  let backup: string | undefined;
  if (opts.backupFirst) {
    try { backup = (await createBackup("safety snapshot before reset")).name; }
    catch (e) { return { ok: false, message: `Backup failed (${(e as Error).message}). Nothing was deleted.` }; }
  }

  const dir = absDataDir();
  try {
    resetStores();                 // release the SQLite lock before wiping
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
  } catch (e) {
    return { ok: false, message: `Reset failed: ${(e as Error).message}` };
  }

  // Back to portable defaults + re-run the wizard. Keep the app name/port.
  const cfg = loadConfig();
  saveConfig({ ...cfg, db: { backend: "sqlite", path: "phd.db" }, objects: { backend: "fs", dir: "objects" }, security: {}, setupComplete: false });
  resetStores();
  return { ok: true, message: backup ? `Everything was cleared. A backup was saved as ${backup}.` : "Everything was cleared — set up fresh.", backup };
}
