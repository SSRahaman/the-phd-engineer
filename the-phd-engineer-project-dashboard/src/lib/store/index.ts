import "server-only";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadConfig, dataPath } from "../config";
import type { DataStore, ObjectStore } from "./types";
import type { DocStore } from "./docs";
import { SqliteStore } from "./sqlite";
import { SqlStore } from "./sqlStore";
import { FsObjectStore } from "./fsObjects";
import { SqlDocStore, SQLITE_DOCS_DDL, sqliteDocDriver } from "./docsSql";
import { withLive } from "./liveWrap";
import { attachLiveRelay, detachLiveRelay } from "../live";

/**
 * The factory that turns config into live stores — the ONE place that knows which
 * backend is running. Everything else depends on the DataStore / DocStore / ObjectStore
 * interfaces, so a new backend is a new `case` here plus one adapter file — never a
 * change to a caller.
 *
 * Three seams, three getters:
 *   getStore()        the domain store (projects, boards, cards, SOP, memory, …)
 *   getDocStore()     keyed JSON documents for every cross-device entity (see docs.ts)
 *   getObjectStore()  file bytes
 *
 * >>> WHY memoized: init() (create tables) must run once per process, and the
 * SQLite handle is a live file lock — we reuse a single instance.
 * >>> WHY on globalThis and not in module variables: the request proxy and the route handlers
 * can be compiled into separate module graphs inside ONE process. Module variables would give
 * each graph its own SQLite handle, its own Firestore listeners and its own caches.
 * >>> WHY the cloud adapters are loaded with `import()`: a local install must never pay the
 * start-up cost of the Google SDKs (or fail because they are missing credentials).
 */

interface Held {
  data: DataStore | null;
  dataInit: Promise<DataStore> | null;
  docs: Promise<DocStore> | null;
  docsClose: (() => void | Promise<void>) | null;
  objects: Promise<ObjectStore> | null;
}
const g = globalThis as unknown as { __phdStores?: Held };
function held(): Held {
  return (g.__phdStores ??= { data: null, dataInit: null, docs: null, docsClose: null, objects: null });
}

function sqliteFile(): string {
  const rel = loadConfig().db.path || "phd.db";
  return path.isAbsolute(rel) ? rel : dataPath(rel);
}

async function buildData(): Promise<DataStore> {
  const cfg = loadConfig();
  switch (cfg.db.backend) {
    case "sqlite":
      return new SqliteStore(sqliteFile());
    // Real SQL servers — one async adapter, dialect-parameterized (see sqlStore.ts).
    case "mariadb":
    case "mysql":
    case "postgres":
      return new SqlStore(cfg.db);
    case "firestore":
      return (await import("./firestore/dataStore")).makeFirestoreStore();
    // >>> RULE: fail loud rather than pretend a backend works.
    case "mongodb":
      throw new Error(`db backend "mongodb" is not implemented — use sqlite (local) or firestore (hosted).`);
    default:
      throw new Error(`unknown db backend: ${cfg.db.backend}`);
  }
}

/** Get the live data store, initialized (tables created) exactly once. Every mutation it performs is published on the live feed. */
export async function getStore(): Promise<DataStore> {
  const h = held();
  h.dataInit ??= (async () => {
    const raw = await buildData();
    h.data = raw;
    await raw.init();
    return withLive(raw);
  })().catch((err) => { h.dataInit = null; h.data = null; throw err; });
  return h.dataInit;
}

async function buildDocs(h: Held): Promise<DocStore> {
  const cfg = loadConfig();
  if (cfg.db.backend === "firestore") {
    return (await import("./firestore/docs")).makeFirestoreDocStore();
  }
  if (cfg.db.backend === "sqlite") {
    /*
      >>> A SECOND connection to the same database file, not the DataStore's handle. The docs
      table is an independent seam — sharing a handle would tie two adapters' transaction state
      together for no gain. WAL mode lets both connections read and write the one file safely;
      `busy_timeout` makes a rare writer collision wait instead of failing.
    */
    const db = new DatabaseSync(sqliteFile());
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    db.exec(SQLITE_DOCS_DDL);
    h.docsClose = () => { try { db.close(); } catch { /* already closed */ } };
    return new SqlDocStore(sqliteDocDriver(db));
  }
  throw new Error(`db backend "${cfg.db.backend}" has no document store — use sqlite (local) or firestore (hosted).`);
}

/** The document store for cross-device entities (sign-in, tokens, devices, sessions, attachments, settings, live). */
export async function getDocStore(): Promise<DocStore> {
  const h = held();
  h.docs ??= buildDocs(h).then((docs) => {
    attachLiveRelay(docs); // a no-op unless the backend can push (Firestore) — see lib/live.ts
    return docs;
  }).catch((err) => { h.docs = null; throw err; });
  return h.docs;
}

/**
 * Drop the memoized stores (closing the DB handles first) so the NEXT call
 * rebuilds from the current config. Used after the setup wizard changes the data
 * location or restores a backup — the alternative would be restarting the app.
 */
export function resetStores(): void {
  const h = held();
  detachLiveRelay();
  try { h.data?.close?.(); } catch { /* best effort */ }
  try { void h.docsClose?.(); } catch { /* best effort */ }
  g.__phdStores = undefined;
}

async function buildObjects(): Promise<ObjectStore> {
  const cfg = loadConfig();
  switch (cfg.objects.backend) {
    case "fs": {
      const rel = cfg.objects.dir || "objects";
      return new FsObjectStore(path.isAbsolute(rel) ? rel : dataPath(rel));
    }
    case "gcs":
      return (await import("./gcsObjects")).makeGcsObjectStore();
    case "minio":
      throw new Error(`object backend "minio" is not implemented — use fs (local) or gcs (hosted).`);
    default:
      throw new Error(`unknown object backend: ${cfg.objects.backend}`);
  }
}

/**
 * The object store. A synchronous handle whose methods resolve the real adapter on first use —
 * callers keep the `getObjectStore().get(key)` shape they always had, while the Cloud Storage SDK
 * is only loaded (asynchronously) when that backend is configured.
 */
export function getObjectStore(): ObjectStore {
  const h = held();
  const real = () => (h.objects ??= buildObjects().catch((err) => { h.objects = null; throw err; }));
  return {
    backend: loadConfig().objects.backend,
    put: async (key, data, contentType) => (await real()).put(key, data, contentType),
    get: async (key) => (await real()).get(key),
    delete: async (key) => (await real()).delete(key),
    list: async (prefix, limit) => (await real()).list(prefix, limit),
  };
}
