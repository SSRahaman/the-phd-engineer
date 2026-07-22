import "server-only";
import path from "node:path";
import { loadConfig, dataPath } from "../config";
import type { DataStore, ObjectStore } from "./types";
import { SqliteStore } from "./sqlite";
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
    // >>> RULE: these are declared in config + the setup wizard, but the adapters
    // ship in a later pass. Fail loud rather than pretend a backend works.
    case "postgres":
    case "mysql":
    case "mariadb":
    case "mongodb":
      throw new Error(`db backend "${cfg.db.backend}" is not implemented yet — use "sqlite" (the portable default) until the setup wizard ships its adapter.`);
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
