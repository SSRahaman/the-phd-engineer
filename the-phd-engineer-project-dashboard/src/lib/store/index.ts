import "server-only";
import path from "node:path";
import { loadConfig, dataPath, pgSchemaSetting } from "../config";
import type { DataStore, ObjectStore } from "./types";
import type { DocStore } from "./docs";
import { FsObjectStore } from "./fsObjects";
import { closeSharedSqlite, DEFAULT_SQLITE_FILE, sharedSqlite } from "./sqlite/db";
import { closeSharedPg, sharedPg } from "./postgres/pool";
import { withLive } from "./liveWrap";
import { attachLiveRelay, detachLiveRelay } from "../live";

/**
 * The factory that turns config into live stores — the ONE place that knows which
 * backend is running. Everything else depends on the DataStore / DocStore / ObjectStore
 * interfaces.
 *
 * Three seams, three getters:
 *   getStore()        the domain store (projects, boards, cards, SOP, memory, …)
 *   getDocStore()     keyed JSON documents for every cross-device entity (see docs.ts)
 *   getObjectStore()  file bytes
 *
 * >>> The database is Firestore; `memory` is the no-setup stand-in (nothing is saved); `sqlite`
 * is one file on a machine of the owner's own (ADR-018); `postgres` is a PostgreSQL server for
 * that machine when the owner wants one (ADR-018, amended).
 * >>> WHY memoized: init() must run once per process, and a Firestore client owns a
 * connection pool and live listeners — one instance is reused.
 * >>> WHY on globalThis and not in module variables: the request proxy and the route handlers
 * can be compiled into separate module graphs inside ONE process. Module variables would give
 * each graph its own client, its own listeners and its own caches.
 * >>> WHY the Google SDKs are loaded with `import()`: the memory backend (tests, a quick look)
 * must never pay their start-up cost, or fail for want of credentials.
 * >>> RULE (sqlite): the rows and the documents are built on the SAME handle (`sharedSqlite`).
 * Two handles on one file in one process would make each wait on the other's write lock.
 * >>> RULE (postgres): the same — one pool per process (`sharedPg`), so the schema is checked once
 * and the process never holds more connections than one pool's.
 */

interface Held {
  data: DataStore | null;
  dataInit: Promise<DataStore> | null;
  docs: Promise<DocStore> | null;
  objects: Promise<ObjectStore> | null;
}
const g = globalThis as unknown as { __phdStores?: Held };
function held(): Held {
  return (g.__phdStores ??= { data: null, dataInit: null, docs: null, objects: null });
}

/** Where the SQLite file is: as given when absolute (or `:memory:`), else under the data dir. */
export function sqliteFile(): string {
  const file = loadConfig().db.file || DEFAULT_SQLITE_FILE;
  return file === ":memory:" || path.isAbsolute(file) ? file : dataPath(file);
}

/** Where the files are when they are kept in a folder (`fs`). */
export function objectsDir(): string {
  const rel = loadConfig().objects.dir || "objects";
  return path.isAbsolute(rel) ? rel : dataPath(rel);
}

/**
 * Where the PostgreSQL database is. Read HERE, where the connection is opened, and nowhere else:
 * the URL may hold a password, so it is never copied into the config object (config.ts keeps
 * secrets out of it), never logged and never returned to a caller of the app.
 * >>> The one other place that opens a connection is a restore (lib/backup/target.ts).
 */
export function pgTarget(): { url: string; schema: string } {
  return { url: (process.env.PHD_DATABASE_URL || "").trim(), schema: pgSchemaSetting() };
}

async function buildData(): Promise<DataStore> {
  const cfg = loadConfig();
  switch (cfg.db.backend) {
    case "firestore":
      return (await import("./firestore/dataStore")).makeFirestoreStore();
    case "memory": {
      console.warn("[store] PHD_DB_BACKEND=memory — NOTHING IS SAVED. Every project, card and note is gone when this process stops.");
      const [{ RowStore }, { MemoryRows }] = await Promise.all([import("./rowStore"), import("./memoryRows")]);
      return new RowStore(new MemoryRows());
    }
    case "sqlite": {
      const file = sqliteFile();
      const [{ RowStore }, { SqliteRows }] = await Promise.all([import("./rowStore"), import("./sqlite/rows")]);
      return new RowStore(new SqliteRows(() => sharedSqlite(file)));
    }
    case "postgres": {
      const target = pgTarget();
      const [{ RowStore }, { PgRows }] = await Promise.all([import("./rowStore"), import("./postgres/rows")]);
      return new RowStore(new PgRows(() => sharedPg(target)));
    }
    default:
      throw new Error(`unknown db backend: ${cfg.db.backend}`);
  }
}

/** Get the live data store, initialized exactly once. Every mutation it performs is published on the live feed. */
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

async function buildDocs(): Promise<DocStore> {
  const cfg = loadConfig();
  if (cfg.db.backend === "firestore") return (await import("./firestore/docs")).makeFirestoreDocStore();
  if (cfg.db.backend === "memory") return new (await import("./docsMemory")).MemoryDocStore();
  if (cfg.db.backend === "sqlite") {
    const file = sqliteFile();
    return new (await import("./sqlite/docs")).SqliteDocStore(() => sharedSqlite(file));
  }
  if (cfg.db.backend === "postgres") {
    const target = pgTarget();
    return new (await import("./postgres/docs")).PgDocStore(() => sharedPg(target));
  }
  throw new Error(`unknown db backend: ${cfg.db.backend}`);
}

/** The document store for cross-device entities (sign-in, tokens, devices, sessions, attachments, settings, live). */
export async function getDocStore(): Promise<DocStore> {
  const h = held();
  h.docs ??= buildDocs().then((docs) => {
    attachLiveRelay(docs); // a no-op unless the backend can push (Firestore) — see lib/live.ts
    return docs;
  }).catch((err) => { h.docs = null; throw err; });
  return h.docs;
}

/**
 * What the self-check reads from a PostgreSQL server: its version and how it flushes a commit.
 * Through the same pool the stores use, so it asks the database the app really writes to.
 */
export async function postgresFacts(): Promise<{ version: string; walSyncMethod: string }> {
  const db = await sharedPg(pgTarget());
  const v = await db.get<{ server_version: string }>("SHOW server_version");
  const w = await db.get<{ wal_sync_method: string }>("SHOW wal_sync_method");
  return { version: v?.server_version ?? "unknown", walSyncMethod: w?.wal_sync_method ?? "unknown" };
}

/** Drop the memoized stores so the NEXT call rebuilds from the current environment. Tests only. */
export function resetStores(): void {
  const h = held();
  detachLiveRelay();
  try { h.data?.close?.(); } catch { /* best effort */ }
  closeSharedSqlite(); // the stores above never own the shared handle; this is what lets the file go
  closeSharedPg();     // the same for the PostgreSQL pool
  g.__phdStores = undefined;
}

async function buildObjects(): Promise<ObjectStore> {
  const cfg = loadConfig();
  switch (cfg.objects.backend) {
    case "fs":
      return new FsObjectStore(objectsDir());
    case "gcs":
      return (await import("./gcsObjects")).makeGcsObjectStore();
    case "s3":
      return (await import("./s3Objects")).makeS3ObjectStore();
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
    change: async (key, next, contentType) => (await real()).change(key, next, contentType),
    get: async (key) => (await real()).get(key),
    getHead: async (key, maxBytes) => (await real()).getHead(key, maxBytes),
    delete: async (key) => (await real()).delete(key),
    list: async (prefix, limit) => (await real()).list(prefix, limit),
    listAfter: async (prefix, after, limit) => (await real()).listAfter(prefix, after, limit),
    stat: async (key) => (await real()).stat(key),
    touch: async (key) => (await real()).touch(key),
    deleteIfOlder: async (key, before) => (await real()).deleteIfOlder(key, before),
    getRange: async (key, start, end) => (await real()).getRange(key, start, end),
    openRead: async (key, range) => (await real()).openRead(key, range),
    putStream: async (key, body, contentType) => (await real()).putStream(key, body, contentType),
    copy: async (from, to) => (await real()).copy(from, to),
    compose: async (parts, to, contentType) => (await real()).compose(parts, to, contentType),
    signedPutUrl: async (key, o) => (await real()).signedPutUrl(key, o),
    signedGetUrl: async (key, o) => (await real()).signedGetUrl(key, o),
    publicAccess: async (key, strangerMs) => (await real()).publicAccess(key, strangerMs),
  };
}
