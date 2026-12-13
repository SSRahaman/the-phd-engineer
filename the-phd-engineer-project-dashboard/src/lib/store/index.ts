import "server-only";
import path from "node:path";
import { loadConfig, dataPath } from "../config";
import type { DataStore, ObjectStore } from "./types";
import { SqliteStore } from "./sqlite";
import { SqlStore } from "./sqlStore";
import { FsObjectStore } from "./fsObjects";

/**
 * The factory that turns config into live stores — the ONE place that knows which
 * backend is running. Everything else depends on the DataStore / ObjectStore
 * interfaces, so adding Postgres/MySQL/MariaDB/MongoDB or MinIO/GCS is a new
 * `case` here plus one adapter file — never a change to a caller.
 *
 * >>> WHY memoized: init() (create tables) must run once per process, and the
 * SQLite handle is a live file lock — we reuse a single instance.
 */

let dataStore: DataStore | null = null;
let initP: Promise<void> | null = null;
let objectStore: ObjectStore | null = null;

function build(): DataStore {
  const cfg = loadConfig();
  switch (cfg.db.backend) {
    case "sqlite": {
      const rel = cfg.db.path || "phd.db";
      const file = path.isAbsolute(rel) ? rel : dataPath(rel);
      return new SqliteStore(file);
    }
    // Real SQL servers — one async adapter, dialect-parameterized (see sqlStore.ts).
    case "mariadb":
    case "mysql":
    case "postgres":
      return new SqlStore(cfg.db);
    // >>> RULE: Mongo (a document store, not SQL) needs its own adapter — still
    // pending. Fail loud rather than pretend it works.
    case "mongodb":
      throw new Error(`db backend "mongodb" is not implemented yet — use sqlite / mariadb / postgres.`);
    default:
      throw new Error(`unknown db backend: ${cfg.db.backend}`);
  }
}

/** Get the live data store, initialized (tables created) exactly once. */
export async function getStore(): Promise<DataStore> {
  if (!dataStore) dataStore = build();
  if (!initP) initP = dataStore.init();
  await initP;
  return dataStore;
}

/**
 * Drop the memoized stores (closing the DB handle first) so the NEXT call
 * rebuilds from the current config. Used after the setup wizard changes the data
 * location or restores a backup — the alternative would be restarting the app.
 */
export function resetStores(): void {
  try { dataStore?.close?.(); } catch { /* best effort */ }
  dataStore = null;
  initP = null;
  objectStore = null;
}

export function getObjectStore(): ObjectStore {
  if (objectStore) return objectStore;
  const cfg = loadConfig();
  switch (cfg.objects.backend) {
    case "fs": {
      const rel = cfg.objects.dir || "objects";
      const dir = path.isAbsolute(rel) ? rel : dataPath(rel);
      objectStore = new FsObjectStore(dir);
      return objectStore;
    }
    case "minio":
    case "gcs":
      throw new Error(`object backend "${cfg.objects.backend}" is not implemented yet — use "fs" (the portable default) until the setup wizard ships its adapter.`);
    default:
      throw new Error(`unknown object backend: ${cfg.objects.backend}`);
  }
}
