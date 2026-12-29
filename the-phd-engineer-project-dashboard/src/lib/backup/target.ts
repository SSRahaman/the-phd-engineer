import "server-only";
import { rmSync } from "node:fs";
import { access, copyFile, link, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { loadConfig } from "../config";
import { getObjectStore, objectsDir, pgTarget, sqliteFile } from "../store";
import { SETTINGS } from "../store/collections";
import type { DocStore } from "../store/docs";
import { FsObjectStore } from "../store/fsObjects";
import { connectPg, dashboardName, ensureSchema, jsonProblem, schemaName, type PgDb, type Sql } from "../store/postgres/pool";
import { PgDocStore } from "../store/postgres/docs";
import { PgRows } from "../store/postgres/rows";
import type { RowDriver } from "../store/rows";
import { openSqlite, type SqliteDb } from "../store/sqlite/db";
import { SqliteDocStore } from "../store/sqlite/docs";
import { SqliteRows } from "../store/sqlite/rows";
import type { ObjectListing, ObjectStore } from "../store/types";
import { pages } from "./export";
import { FOLDER_PLAN } from "./plan";

/*
  The places a restore writes to (#card1353): a SQLite file or a PostgreSQL schema, and a folder or a bucket.

  >>> RULE: the new data is built BESIDE the old, and the old stays in its place and in use until `replace`.
  That is one step: a rename of the file, or one transaction. A restore that ends before it, for whatever
  reason, has changed nothing of the old data. test/backupRestoreKill.test.ts stops it at each point.
  >>> RULE: nothing that was there is deleted. The old data is kept under `replaced-<time>`, the name by
  which deploy/macmini/bin/phd-store-restore.sh finds it too: `phdctl restore` goes back to it (test/macRestore.test.ts).
  >>> WHY the files follow after the database, and not before: a few renames take a moment in which the two do
  not fit together. The database says which restore it came from (`RESTORED`), so the next run of the command
  sees that files are still waiting under `restoring-<time>`, and puts them in their place.
*/

export type FileCounts = Record<string, { count: number; bytes: number }>;
export interface DataCounts { rows: Record<string, number>; docs: Record<string, number> }

/** The document in `settings` in which a restored database says where it came from. */
export const RESTORED = "restored";
export interface Restored {
  mark: string;
  at: string;
  backup: { began: string; dashboard: string };
  /** Kept, so that the run which finishes a stopped restore can say what comes next. */
  signIn: SignIn;
}
export interface SignIn {
  /** The backup has no owner, as one of a dashboard without sign-in. Somebody becomes it at /setup, as in a new workspace. */
  noOwner: boolean;
  /** The owner whose password becomes the setup code, because no owner has a way in that works here. */
  setupCodeFor: { id: string; email: string; name: string } | null;
  /** Everybody else who cannot sign in yet, by e-mail. */
  noWayIn: string[];
  /** Git sign-ins without a token, by their name. */
  noToken: string[];
  /** More people than one, or guests, have access. It is that of the day of the backup. */
  others: boolean;
  /** Something lies in the Bin. What is past its days there goes for good in the first night. Absent in what an older restore wrote. */
  inBin?: boolean;
}

export interface NewDatabase {
  rows: RowDriver;
  docs: DocStore;
  /** Asked from the database, not counted while writing. */
  counts(): Promise<DataCounts>;
  /** Puts it in the place of the old one, in one step. Resolves where the old one is now, null when there was none. */
  replace(mark: string): Promise<string | null>;
  discard(): Promise<void>;
}
export interface DatabasePlace {
  name: string;
  /** Keeps every other restore into this database away until the answer is called. Throws when one is running. */
  only(): Promise<() => Promise<void>>;
  /** Why this line of a backup cannot be stored here, or null. Absent where every text can. */
  refuses?(json: string): string | null;
  /** What is there now, null when nothing ever was. Throws when a dashboard is using it. */
  look(): Promise<(DataCounts & { restored: Restored | null }) | null>;
  build(): Promise<NewDatabase>;
  /** Its files are in their place only now, so the restore counts from now on: for a day after it no visit deletes anything. */
  restoredNow(from: Restored): Promise<void>;
}

export interface FilesPlace {
  name: string;
  /** Does the disk take these two names for one? Absent where every name is kept apart. */
  sameName?(a: string, b: string): Promise<boolean>;
  counts(): Promise<FileCounts>;
  /** Clears what an unfinished restore left, and takes files that nobody sees before `finish`. */
  start(mark: string): Promise<{ put(key: string, body: AsyncIterable<Uint8Array>): Promise<number>; ready(): Promise<void>; discard(): Promise<void> }>;
  waiting(mark: string): Promise<boolean>;
  /** Puts the files of a restored database in their place. It can be stopped and called again. Resolves where the old ones are now. */
  finish(mark: string): Promise<string | null>;
}

const REPLACED = "replaced-", RESTORING = "restoring-";
const code = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code;
const absent = (e: unknown) => { if (code(e) === "ENOENT") return null; throw e; };

/** Where this dashboard keeps its data, from its environment. Throws a sentence when a restore cannot go there. */
export function places(): { database: DatabasePlace; files: FilesPlace } {
  const { db, objects } = loadConfig();
  if (db.backend === "firestore") {
    throw new Error("A backup is not loaded into Google Cloud. Say where the new dashboard keeps its data: PHD_DB_BACKEND=sqlite or PHD_DB_BACKEND=postgres, with the same settings that the dashboard starts with.");
  }
  if (db.backend === "memory") throw new Error("PHD_DB_BACKEND=memory keeps nothing after this command ends. Set it to sqlite or postgres.");
  if (db.backend === "sqlite" && sqliteFile() === ":memory:") throw new Error("PHD_SQLITE_FILE=:memory: keeps nothing after this command ends. Name a file.");
  return {
    database: db.backend === "sqlite" ? sqlitePlace(sqliteFile()) : postgresPlace(pgTarget()),
    files: objects.backend === "fs" ? folderPlace(objectsDir()) : bucketPlace(getObjectStore(), `the bucket ${objects.bucket}`),
  };
}

const IN_USE = "The dashboard is using this database now. Stop the dashboard, then run the command again. Nothing was changed.";
/** >>> WHY it matters: two restores build their new data in one place, so the dashboard could get a mix of both. */
const ANOTHER = "Another restore into this dashboard is running. Wait until it has ended. This one has changed nothing.";
/** A clock on which nothing has expired: the counts must be those of the backup. The dashboard clears old entries when it starts. */
const NOTHING_EXPIRES = { now: () => 0 };

async function dataCounts(rows: RowDriver, collections: { coll: string; n: number }[]): Promise<DataCounts> {
  const found: DataCounts = { rows: {}, docs: {} };
  for (const table of await rows.tables()) found.rows[table] = await rows.count(table);
  for (const { coll, n } of collections) { const name = coll.split("/")[0]; found.docs[name] = (found.docs[name] ?? 0) + Number(n); }
  return found;
}
const COLLECTIONS = (docs: string) => `SELECT coll, count(*) AS n FROM ${docs} GROUP BY coll`;

/* ── SQLite ── */

function sqlitePlace(file: string): DatabasePlace {
  const fresh = `${file}.restoring`;
  const clear = async () => { for (const end of ["", "-wal", "-shm", "-journal"]) await rm(fresh + end, { force: true }); };
  const drivers = (db: SqliteDb) => ({ rows: new SqliteRows(() => Promise.resolve(db)), docs: new SqliteDocStore(() => Promise.resolve(db), NOTHING_EXPIRES) });
  const counts = (db: SqliteDb) => dataCounts(drivers(db).rows, db.all(COLLECTIONS("docs")));
  /**
   * Everything into the one file, with nothing beside it. >>> SQLite does this only for the last one who has the
   * file open, so it is also how a dashboard that still runs is noticed.
   */
  const alone = (db: SqliteDb) => {
    db.exec("PRAGMA busy_timeout = 1500");
    try {
      if (db.all<{ journal_mode: string }>("PRAGMA journal_mode = DELETE")[0]?.journal_mode === "delete") return;
    } catch (e) { if (!/locked|busy/i.test((e as Error).message)) throw e; }
    throw new Error(IN_USE);
  };
  /** SQLite's numbers for a damaged file (11) and for one that is no database (26). It is what a backup is there for, so say how to go on. */
  const unreadable = (e: Error & { errcode?: number }) => {
    throw [11, 26].includes((e.errcode ?? 0) & 255) ? new Error(`The database of this dashboard cannot be read: ${e.message}. Move ${file} and the files beside it whose names begin like that into another folder, then run the command again. Nothing was changed.`) : e;
  };
  const read: DatabasePlace["look"] = async () => {
    if (!(await stat(file).catch(absent))) return null;
    const db = await openSqlite(file);
    try {
      const found = { ...(await counts(db)), restored: await drivers(db).docs.get<Restored>(SETTINGS, RESTORED) };
      alone(db);
      return found;
    } finally { db.close(); }
  };
  const look = () => read().catch(unreadable);
  return {
    name: `SQLite, ${file}`,
    /** SQLite's own lock, on an empty file. The system lets go of it when the process ends, however it ends. */
    async only() {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const { DatabaseSync } = (await import("node:sqlite" as string)) as { DatabaseSync: new (file: string) => { exec(sql: string): void; close(): void } };
      const name = `${file}.restore-lock`, lock = new DatabaseSync(name);
      try { lock.exec("BEGIN EXCLUSIVE"); }
      catch (e) { lock.close(); throw /locked/.test((e as Error).message) ? new Error(ANOTHER) : e; }
      // At once, not in a later turn: after a Ctrl+C in the Mac's setup the next line of output already ends the process.
      return async () => { try { rmSync(name, { force: true }); } finally { lock.close(); } };
    },
    look,
    async build() {
      await clear();
      const db = await openSqlite(fresh);
      return {
        ...drivers(db),
        counts: () => counts(db),
        async replace(mark) {
          alone(db);
          db.close();
          const there = await look();
          const kept = path.join(path.dirname(file), REPLACED + mark, path.basename(file));
          if (there) {
            await mkdir(path.dirname(kept), { recursive: true, mode: 0o700 });
            // A second name for the old file, not a move: until the rename below, the dashboard has its old data.
            await link(file, kept).catch((e) => (["EPERM", "ENOTSUP", "EOPNOTSUPP"].includes(code(e) ?? "") ? copyFile(file, kept) : Promise.reject(e)));
          }
          await rename(fresh, file);
          // >>> Nothing after the rename may throw: it is done. This asks the disk to remember it over a power cut.
          await open(path.dirname(file), "r").then((folder) => folder.sync().finally(() => folder.close())).catch(() => {});
          return there ? kept : null;
        },
        async discard() { db.close(); await clear(); },
      };
    },
    async restoredNow(from) {
      const db = await openSqlite(file);
      try { await drivers(db).docs.set(SETTINGS, RESTORED, { ...from, at: new Date().toISOString() }); alone(db); } finally { db.close(); }
    },
  };
}

/* ── PostgreSQL ── */

function postgresPlace({ url, schema }: { url: string; schema: string }): DatabasePlace {
  const fresh = `${schema.slice(0, 31)}_restoring`;
  const drivers = (db: PgDb) => ({ rows: new PgRows(() => Promise.resolve(db)), docs: new PgDocStore(() => Promise.resolve(db), NOTHING_EXPIRES) });
  const counts = async (db: PgDb) => dataCounts(drivers(db).rows, await db.all<{ coll: string; n: number }>(COLLECTIONS(db.docs)));
  const connect = (to: string) => connectPg(url, to, "phd-restore");
  const isThere = async (q: Sql) => (await q.get("SELECT 1 AS n FROM pg_namespace WHERE nspname = $1", schema)) !== undefined;
  const alone = async (db: PgDb) => {
    // An older version calls itself only "phd-engineer", without its schema. It could be this one, so it counts.
    const other = await db.get<{ n: number }>("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name IN ($1, 'phd-engineer')", dashboardName(schema));
    if (other?.n) throw new Error(IN_USE);
  };
  return {
    name: `PostgreSQL, schema ${schema}`,
    /** The server's lock, held by the one connection that this pool keeps open. It goes with the connection. */
    async only() {
      const db = await connect(schema);
      const got = await db.get<{ mine: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS mine", `phd-restore:${schema}`).catch(async (e) => { await db.close(); throw e; });
      if (!got?.mine) { await db.close(); throw new Error(ANOTHER); }
      return () => db.close();
    },
    refuses: (json) => jsonProblem(json, "line"),
    async look() {
      const db = await connect(schema);
      try {
        // Asked before the tables are made: a backup that is refused must not leave any.
        if (!(await isThere(db))) return null;
        await alone(db);
        await ensureSchema(db);
        return { ...(await counts(db)), restored: await drivers(db).docs.get<Restored>(SETTINGS, RESTORED) };
      } finally { await db.close(); }
    },
    async build() {
      const db = await connect(fresh);
      try {
        await db.run(`DROP SCHEMA IF EXISTS ${schemaName(fresh)} CASCADE`);
        await ensureSchema(db);
      } catch (e) { await db.close().catch(() => {}); throw e; }
      return {
        ...drivers(db),
        counts: () => counts(db),
        async replace(mark) {
          const kept = `${schema.slice(0, 15)}_${(REPLACED + mark).replace(/-/g, "_").toLowerCase()}`;
          await alone(db);
          const there = await db.tx(async (q) => {
            // The lock that a dashboard takes when it starts (`ensureSchema`).
            await q.get("SELECT pg_advisory_xact_lock(hashtext($1))", `phd-schema:${schema}`);
            const old = await isThere(q);
            if (old) await q.run(`ALTER SCHEMA ${schemaName(schema)} RENAME TO ${schemaName(kept)}`);
            await q.run(`ALTER SCHEMA ${schemaName(fresh)} RENAME TO ${schemaName(schema)}`);
            return old;
          });
          await db.close();
          return there ? `the schema ${kept} of the same database` : null;
        },
        async discard() { await db.run(`DROP SCHEMA IF EXISTS ${schemaName(fresh)} CASCADE`).finally(() => db.close()); },
      };
    },
    async restoredNow(from) {
      const db = await connect(schema);
      try { await drivers(db).docs.set(SETTINGS, RESTORED, { ...from, at: new Date().toISOString() }); } finally { await db.close(); }
    },
  };
}

/* ── the files ── */

const FOLDERS = Object.keys(FOLDER_PLAN), TOPS = [...new Set(FOLDERS.map((f) => f.split("/")[0]))];

async function* everything(objects: ObjectStore, folder: string): AsyncGenerator<ObjectListing> {
  for await (const page of pages<ObjectListing>(1000, (o) => o.key, (after, limit) => objects.listAfter(folder, after, limit))) yield* page;
}
export async function fileCounts(objects: ObjectStore): Promise<FileCounts> {
  const found: FileCounts = {};
  for (const folder of FOLDERS) for await (const { size } of everything(objects, folder)) {
    const f = (found[folder] ??= { count: 0, bytes: 0 });
    f.count++; f.bytes += size;
  }
  return found;
}
const put = async (objects: ObjectStore, key: string, body: AsyncIterable<Uint8Array>, type?: string) => (await objects.putStream(key, Readable.from(body, { objectMode: false }), type)).size;

function folderPlace(dir: string): FilesPlace {
  const there = (p: string) => access(p).then(() => true, () => false);
  return {
    name: `the folder ${dir}`,
    counts: () => fileCounts(new FsObjectStore(dir)),
    /** Asked from the disk itself: a Mac's disk can be set either way, and only it knows its rules. */
    async sameName(a, b) {
      let on = dir;
      while (!(await there(on))) on = path.dirname(on);
      const probe = await mkdtemp(path.join(on, ".phd-names-"));
      try {
        await writeFile(path.join(probe, path.posix.basename(a)), "");
        return await there(path.join(probe, path.posix.basename(b)));
      } finally { await rm(probe, { recursive: true, force: true }); }
    },
    async start(mark) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const fresh = path.join(dir, RESTORING + mark);
      const clear = async () => { for (const name of await readdir(dir)) if (name.startsWith(RESTORING)) await rm(path.join(dir, name), { recursive: true, force: true }); };
      await clear();
      // One for each folder of the app, also when the backup has nothing for it: what is still here has not been put in its place.
      for (const top of TOPS) await mkdir(path.join(fresh, top), { recursive: true });
      const objects = new FsObjectStore(fresh);
      return { put: (key, body) => put(objects, key, body), ready: async () => {}, discard: clear };
    },
    waiting: (mark) => there(path.join(dir, RESTORING + mark)),
    async finish(mark) {
      const fresh = path.join(dir, RESTORING + mark), kept = path.join(dir, REPLACED + mark);
      for (const top of await readdir(fresh)) {
        // An empty folder is not worth keeping. One with something in it refuses to go, and is moved.
        await rmdir(path.join(dir, top)).catch(async (e) => {
          if (code(e) === "ENOENT") return;
          await mkdir(kept, { recursive: true, mode: 0o700 });
          await rename(path.join(dir, top), path.join(kept, top));
        });
        await rename(path.join(fresh, top), path.join(dir, top));
      }
      await rmdir(fresh);
      return (await there(kept)) ? kept : null;
    },
  };
}

/**
 * >>> WHY not the same way as a folder: a bucket cannot rename. A name that is free gets its file at once, which the
 * old database never asks for. Only a name that is taken waits under `restoring-<time>/`.
 */
function bucketPlace(objects: ObjectStore, name: string): FilesPlace {
  const BEGUN = "begun", CLEARED = "cleared";   // two empty marks. A file has a folder of the app in front of its name
  const all = async (folder: string) => { const keys: string[] = []; for await (const { key } of everything(objects, folder)) keys.push(key); return keys; };
  return {
    name,
    counts: () => fileCounts(objects),
    async start(mark) {
      const waits = `${RESTORING}${mark}/`, keeps = `${REPLACED}${mark}/`;
      for (const key of await all(RESTORING)) await objects.delete(key);
      const old = new Set<string>(), added: string[] = [];
      for (const folder of FOLDERS) for (const key of await all(folder)) old.add(key);
      await objects.put(waits + BEGUN, "");
      return {
        async put(key, body) {
          const { typeForName } = await import("../contentType");
          const at = old.has(key) ? waits + key : key;
          if (at === key) added.push(key);
          return put(objects, at, body, typeForName(key));
        },
        async ready() { for (const key of old) await objects.copy(key, keeps + key); },
        async discard() {
          for (const key of added) await objects.delete(key);
          for (const folder of [waits, keeps]) for (const key of await all(folder)) await objects.delete(key);
        },
      };
    },
    waiting: async (mark) => (await objects.stat(`${RESTORING}${mark}/${BEGUN}`)) !== null,
    async finish(mark) {
      const waits = `${RESTORING}${mark}/`, keeps = `${REPLACED}${mark}/`;
      const waiting = (await all(waits)).filter((key) => key !== waits + BEGUN && key !== waits + CLEARED);
      const kept = await all(keeps);
      // Old files that the backup does not have go first. After the mark, an old name can hold a new file already.
      if (!(await objects.stat(waits + CLEARED))) {
        const taken = new Set(waiting.map((key) => key.slice(waits.length)));
        for (const key of kept) if (!taken.has(key.slice(keeps.length))) await objects.delete(key.slice(keeps.length));
        await objects.put(waits + CLEARED, "");
      }
      for (const key of waiting) { await objects.copy(key, key.slice(waits.length)); await objects.delete(key); }
      // >>> RULE: BEGUN first. Without CLEARED beside it, the next run would take the new files for old ones and delete them.
      for (const last of [BEGUN, CLEARED]) await objects.delete(waits + last);
      return kept.length ? `${keeps} in ${name}` : null;
    },
  };
}
