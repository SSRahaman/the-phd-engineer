import "server-only";
import { cp, rm, stat, readdir, mkdir, access } from "node:fs/promises";
import { existsSync, statfsSync } from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";
import { loadConfig, saveConfig } from "./config";
import { resetStores } from "./store";

/**
 * Storage setup — where the workspace lives, and moving it (e.g. onto an SSD).
 *
 * >>> WHY this exists: the product promise is PORTABILITY — one data dir holding
 * the SQLite file + every uploaded object, so the whole workspace can sit on an
 * external SSD, be backed up, and be carried between machines. Relocation must be
 * safe: close the DB handle (SQLite holds a lock + WAL), COPY to the target,
 * verify, only then flip the config and delete the source.
 */

export interface Volume { name: string; path: string; freeBytes: number; totalBytes: number; external: boolean }
export interface StorageStatus {
  dataDir: string;
  dbBackend: string;
  objectBackend: string;
  sizeBytes: number;
  free: { freeBytes: number; totalBytes: number } | null;
  volumes: Volume[];
  setupComplete: boolean;
}

const absDataDir = (): string => {
  const cfg = loadConfig();
  return path.isAbsolute(cfg.dataDir) ? cfg.dataDir : path.join(process.cwd(), cfg.dataDir);
};

/** Recursive byte size of a directory (missing dir → 0). */
export async function dirSize(dir: string): Promise<number> {
  let total = 0;
  try {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) total += await dirSize(p);
      else if (e.isFile()) total += (await stat(p)).size;
    }
  } catch { /* unreadable → count as 0 */ }
  return total;
}

function space(p: string): { freeBytes: number; totalBytes: number } | null {
  try { const s = statfsSync(p); return { freeBytes: s.bsize * s.bavail, totalBytes: s.bsize * s.blocks }; }
  catch { return null; }
}

/** Mounted volumes the user could relocate onto (macOS /Volumes, else the home disk). */
export async function listVolumes(): Promise<Volume[]> {
  const out: Volume[] = [];
  const home = process.env.HOME || process.cwd();
  const homeSpace = space(home);
  if (homeSpace) out.push({ name: "This computer", path: home, ...homeSpace, external: false });
  try {
    for (const name of await readdir("/Volumes")) {
      const p = path.join("/Volumes", name);
      try {
        await access(p);
        const s = space(p);
        // Skip the boot volume alias — it's the same disk as "This computer".
        if (s && !/^Macintosh HD$/i.test(name)) out.push({ name, path: p, ...s, external: true });
      } catch { /* unmounted */ }
    }
  } catch { /* not macOS */ }
  return out;
}

export async function storageStatus(): Promise<StorageStatus> {
  const cfg = loadConfig();
  const dir = absDataDir();
  return {
    dataDir: dir,
    dbBackend: cfg.db.backend,
    objectBackend: cfg.objects.backend,
    sizeBytes: await dirSize(dir),
    free: space(dir),
    volumes: await listVolumes(),
    setupComplete: cfg.setupComplete,
  };
}

/**
 * Move the workspace to `targetDir` (its parent must exist and be writable).
 * Copy-verify-switch-delete: if anything fails before the switch, the original
 * is untouched — the app keeps working from where it was.
 */
export async function relocateData(targetDir: string): Promise<{ ok: boolean; dataDir: string; message: string }> {
  const from = absDataDir();
  const to = path.resolve(targetDir);
  if (to === from) return { ok: true, dataDir: from, message: "Already stored there." };
  if (to.startsWith(from + path.sep)) return { ok: false, dataDir: from, message: "Can't move a folder inside itself." };

  try {
    await mkdir(path.dirname(to), { recursive: true });
    if (existsSync(to) && (await readdir(to)).length > 0) {
      return { ok: false, dataDir: from, message: "That folder already has files in it — pick an empty or new folder." };
    }
    resetStores();                                   // release the SQLite lock + WAL first
    await cp(from, to, { recursive: true });         // copy (source stays intact until verified)
    const copied = await dirSize(to);
    if (copied === 0 && (await dirSize(from)) > 0) {
      await rm(to, { recursive: true, force: true });
      return { ok: false, dataDir: from, message: "The copy came out empty — nothing was changed." };
    }
    const cfg = loadConfig();
    saveConfig({ ...cfg, dataDir: to });             // switch only after a verified copy
    resetStores();
    await rm(from, { recursive: true, force: true }).catch(() => {});
    return { ok: true, dataDir: to, message: `Moved your workspace to ${to}.` };
  } catch (e) {
    resetStores();
    return { ok: false, dataDir: from, message: (e as Error).message };
  }
}

/**
 * Probe a database server WITHOUT a driver dependency.
 * MySQL/MariaDB greet on connect with a handshake packet carrying the server
 * version, so we can prove it's really that server (not just an open port).
 * Postgres/Mongo speak first only after a client message, so there we can honestly
 * report reachability only — and we say so.
 */
export async function probeDatabase(input: { backend: string; host: string; port?: number }): Promise<{ ok: boolean; detail: string; version?: string; proof: "handshake" | "reachable" }> {
  const port = input.port || ({ mysql: 3306, mariadb: 3306, postgres: 5432, mongodb: 27017 } as Record<string, number>)[input.backend] || 0;
  const host = input.host || "127.0.0.1";
  if (!port) return { ok: false, detail: "Unknown port for that database.", proof: "reachable" };

  return new Promise((resolve) => {
    const sock = createConnection({ host, port });
    let settled = false;
    const done = (r: { ok: boolean; detail: string; version?: string; proof: "handshake" | "reachable" }) => {
      if (settled) return; settled = true; sock.destroy(); resolve(r);
    };
    sock.setTimeout(5000);
    sock.on("timeout", () => done({ ok: false, detail: `No response from ${host}:${port} (timed out).`, proof: "reachable" }));
    sock.on("error", (e) => done({ ok: false, detail: `Couldn't reach ${host}:${port} — ${(e as Error).message}`, proof: "reachable" }));
    sock.on("connect", () => {
      if (input.backend !== "mysql" && input.backend !== "mariadb") {
        done({ ok: true, detail: `${host}:${port} is reachable (port open — full check needs the driver).`, proof: "reachable" });
      }
    });
    // MySQL/MariaDB handshake: [3B len][1B seq][1B protocol][version\0…]
    sock.on("data", (buf) => {
      if (input.backend !== "mysql" && input.backend !== "mariadb") return;
      const end = buf.indexOf(0, 5);
      const version = end > 5 ? buf.subarray(5, end).toString("utf8") : "";
      if (version) done({ ok: true, detail: `Connected — server reports version ${version}.`, version, proof: "handshake" });
      else done({ ok: false, detail: "Connected, but it didn't look like a MySQL/MariaDB server.", proof: "reachable" });
    });
  });
}
