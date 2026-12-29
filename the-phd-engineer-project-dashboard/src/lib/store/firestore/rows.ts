import { MissingRow, StaleDoc } from "../rows";
import "server-only";
import { FieldPath, FieldValue, Timestamp, type CollectionReference, type DocumentData, type DocumentReference, type Firestore, type Query, type QuerySnapshot, type Transaction } from "@google-cloud/firestore";
import { loadConfig } from "../../config";
import { firestore, collectionPrefix, tableCollection } from "./client";
import { KeptRows } from "./kept";
import { applyFindOpts, assertTable, assertWhere, pickColumns, pkOf, rowMatches, type FindOpts, type Row, type RowDriver, type RowOp, type RowWhere } from "../rows";

/**
 * Firestore row driver — one collection per table (`<prefix>_<table>`), one document per row,
 * document id = the row's key, fields = the row's columns.
 *
 * Everything that is peculiar to Firestore is dealt with HERE so rowStore.ts never has to know:
 *
 * >>> BIG VALUES (`_blobs`). A document may not exceed 1 MiB, and a project's file tree or a bin
 * snapshot of a whole project is routinely bigger. So a big column is not stored in the row's
 * document at all: its UTF-8 bytes are cut into parts under `<row>/blobs/<column>.<n>` and the row
 * keeps only `_blobs: { <column>: <part count> }`. The columns in BLOB_COLUMNS are ALWAYS stored
 * that way — which is also what makes `omit` cheap: a project list simply never fetches the parts.
 * `only` is for text that sits inside the row: the query then names the fields it wants.
 * Any other column of a BLOB_TABLES row is moved out on demand when the row would not fit.
 *
 * >>> "HAS NO VALUE". Firestore's `== null` only matches a field that was written as null, never
 * one that is absent. Rows are written with explicit nulls, but a row from before a column existed
 * lacks it — so a null filter is applied in memory, after the other filters ran on the server.
 * Only when a null filter is the ONLY filter (the Drive's root folder) is it sent to the server,
 * because the alternative is reading the whole collection.
 *
 * >>> MISSING INDEXES. Equality filters never need a composite index; "filter + order + limit"
 * does (the project log). The deploy creates those. Until one exists — or while it is building —
 * Firestore refuses the query with FAILED_PRECONDITION; the driver then runs the filters alone
 * and orders in memory, and remembers which index was wanted (`missingRowIndexes()`), so the app
 * keeps working and the self-check can say exactly what to create.
 *
 * >>> KEPT LISTS (`_at`). A list asked for with `keep` stays in memory, and the next call reads only the
 * rows written since (kept.ts). For that, every write to a table of KEPT also sets `_at`, the time
 * Firestore took it in. It is this driver's own field: no row that is read carries it.
 *
 * >>> COMMITS. A write is sent as one atomic batch when it fits (≤ 400 writes, ≤ 8 MB); a larger
 * one is committed in order, piece by piece — see the ordering rule in rowStore.ts.
 */

/** Columns always kept outside the row document. */
const BLOB_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  projects: ["tree_json", "dep_json", "docs_json"],
  trash: ["snapshot"],
};
/** Tables whose rows may carry blobs at all (the ones with free-form text or JSON that can grow). */
const BLOB_TABLES = new Set(["projects", "trash", "project_notes", "project_docs", "cards", "project_memory", "project_sop"]);
/** The tables with kept lists, and the column that says which list a row is in. */
const KEPT: Readonly<Record<string, string>> = { cards: "column_id", project_docs: "project_id" };
const stamped = (table: string, data: DocumentData): DocumentData => (KEPT[table] ? { ...data, _at: FieldValue.serverTimestamp() } : data);
/** A row document is kept comfortably under Firestore's 1 MiB. */
const MAX_ROW_BYTES = 700_000;
const PART_BYTES = 900_000;
const BATCH_WRITES = 400;
const BATCH_BYTES = 8_000_000;
const IN_LIMIT = 30;
/** Firestore's answer when a row is no longer the one that was read. */
const CHANGED = 9;
/** How often a write is tried then. Each refusal means that somebody else's was stored. */
const MAX_TRIES = 10;

/** `since`: only when the row has not changed since that moment. */
type Prim =
  | { kind: "create" | "set"; ref: DocumentReference; data: DocumentData; bytes: number }
  | { kind: "update"; ref: DocumentReference; data: DocumentData; bytes: number; since?: Timestamp }
  | { kind: "delete"; ref: DocumentReference; bytes: number; since?: Timestamp };

/** `at`: when a query last asked for it in vain (`performance.now()`). */
interface MissingIndex { table: string; fields: string[]; url: string | null; at: number }
const gi = globalThis as unknown as { __phdMissingRowIndexes?: Map<string, MissingIndex> };
/**
 * Composite indexes a query wanted and Firestore did not have (yet), all of them or since `since`. Shown by the cloud self-check.
 * >>> RULE: no check clears them. `missingFirestoreIndexes` in docs.ts says why.
 */
export function missingRowIndexes(since = 0): MissingIndex[] { return [...(gi.__phdMissingRowIndexes?.values() ?? [])].filter((m) => m.at >= since); }

const grpcCode = (e: unknown): number | undefined => (e as { code?: number })?.code;

/** Turn a Firestore failure into a sentence someone can act on. Never includes credentials. */
function explain(e: unknown, what: string): Error {
  const code = grpcCode(e);
  const raw = e instanceof Error ? e.message : String(e);
  if (code === 6) return new Error(`UNIQUE constraint failed: ${what} already exists`);
  if (code === 5 && /No document to update/i.test(raw)) return new MissingRow(what);
  if (code === 5 && /database/i.test(raw)) return new Error(`The Firestore database was not found — create it (the deploy script does) or set PHD_FIRESTORE_DATABASE. (${what})`);
  if (code === 5) return new MissingRow(what);
  if (code === 7) {
    // >>> The deploy grants the role on ONE database, through an IAM condition — a project-wide grant reaches every database in the project.
    const { projectId, databaseId } = loadConfig().db;
    const db = databaseId || "(default)";
    return new Error(`Firestore refused access (${what}) — the service account needs the role "Cloud Datastore User" (roles/datastore.user) on database "${db}", granted through an IAM condition${projectId ? ` (resource.name == "projects/${projectId}/databases/${db}")` : ""}; the deploy script grants it that way.`);
  }
  if (/Could not load the default credentials|Unable to detect a Project Id/i.test(raw)) {
    return new Error("No Google Cloud credentials. On Cloud Run they are automatic; on your machine start the emulator (npm run emulators) and set FIRESTORE_EMULATOR_HOST, or run `gcloud auth application-default login`, or use PHD_DB_BACKEND=memory to try the app without a database.");
  }
  return e instanceof Error ? e : new Error(raw);
}

const canBeKey = (k: string): boolean => !!k && !k.includes("/") && k !== "." && k !== ".." && !/^__.*__$/.test(k) && Buffer.byteLength(k) <= 1500;
/**
 * >>> RULE: for writing only. An address can name anything, and nothing is stored under a key that cannot be, so whoever
 * reads it finds nothing, as on the other databases. It was an error of the server (#card1675).
 */
function assertKey(table: string, key: unknown): string {
  const k = String(key ?? "");
  if (!canBeKey(k)) throw new Error(`"${k.slice(0, 60)}" cannot be used as a ${table} key`);
  return k;
}
const cell = (v: unknown): string | number | null => {
  if (v == null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string") return v;
  return JSON.stringify(v);
};
/** `q` for the rows whose `column` is any of `values`: one query for each 30, because Firestore takes no more in one. */
const anyOf = (q: Query, column: string, values: readonly (string | number)[]): Query[] =>
  Array.from({ length: Math.ceil(values.length / IN_LIMIT) }, (_, i) => q.where(column, "in", values.slice(i * IN_LIMIT, (i + 1) * IN_LIMIT)));
const sizeOf = (data: DocumentData): number =>
  Object.entries(data).reduce((n, [k, v]) => n + Buffer.byteLength(k) + 2 + (typeof v === "string" ? Buffer.byteLength(v) : Buffer.isBuffer(v) ? v.length : 9), 32);

export class FirestoreRows implements RowDriver {
  readonly backend = "firestore";
  private get db(): Firestore { return firestore(); }
  private coll(table: string): CollectionReference { assertTable(table); return this.db.collection(tableCollection(table)); }
  private static partRef(row: DocumentReference, column: string, n: number): DocumentReference { return row.collection("blobs").doc(`${column}.${n}`); }

  async init() { await this.ping(); }
  async ping() {
    try { await this.coll("counters").limit(1).get(); }
    catch (e) { throw explain(e, "connecting"); }
  }

  // ── encoding ────────────────────────────────────────────────────────────────
  /**
   * Split columns into what stays in the row document and what goes to blob parts.
   * `keep` = blob part counts already stored for columns NOT being written now (an update).
   */
  private static split(table: string, key: string, columns: Row, keep: Record<string, number> = {}): { main: DocumentData; blobs: Map<string, Buffer[]> } {
    const main: DocumentData = {};
    const blobs = new Map<string, Buffer[]>();
    const out = (col: string, text: string) => {
      const buf = Buffer.from(text, "utf8");
      const parts: Buffer[] = [];
      for (let i = 0; i < buf.length || parts.length === 0; i += PART_BYTES) parts.push(buf.subarray(i, i + PART_BYTES));
      blobs.set(col, parts);
      delete main[col];
    };
    for (const [col, raw] of Object.entries(columns)) {
      if (raw === undefined || col === "_blobs" || col === "_at") continue;
      const v = cell(raw);
      main[col] = v;
      if (typeof v === "string" && BLOB_COLUMNS[table]?.includes(col)) out(col, v);
    }
    if (BLOB_TABLES.has(table)) {
      // Still too big? Move the largest remaining text out, one column at a time.
      while (sizeOf(main) > MAX_ROW_BYTES) {
        const [col, text] = Object.entries(main).filter(([, v]) => typeof v === "string").sort((a, b) => (b[1] as string).length - (a[1] as string).length)[0] ?? [];
        if (!col || (text as string).length < 2000) break;
        out(col, text as string);
      }
    }
    if (sizeOf(main) > 1_000_000) throw new Error(`${table}/${key} is too large to store (${Math.round(sizeOf(main) / 1024)} KB)`);
    const counts: Record<string, number> = { ...keep };
    for (const col of Object.keys(columns)) delete counts[col];           // a column written now replaces its old parts
    for (const [col, parts] of blobs) counts[col] = parts.length;
    if (Object.keys(counts).length) main._blobs = counts;
    return { main: stamped(table, main), blobs };
  }
  /**
   * Rows from documents, fetching the blob parts of every column that was not asked to be left out.
   * >>> WHY it looks again: the row and its parts are two reads, and somebody can store or delete the row between
   * them. A part is missing then, or the last one is full because the longer value goes on. A reader got a failure
   * for a project that was deleted, or an empty page for a note that grew (#card1411).
   */
  private async decode(docs: Array<{ ref: DocumentReference; data: DocumentData }>, opts?: Pick<FindOpts, "omit" | "only">, tries = 3): Promise<Row[]> {
    const skip = new Set(opts?.omit ?? []);
    const wanted: Array<{ row: number; col: string; refs: DocumentReference[] }> = [];
    const rows = docs.map(({ ref, data }, i) => {
      const { _blobs, _at, ...row } = data as DocumentData & { _blobs?: Record<string, number> };
      void _at;
      for (const [col, count] of Object.entries(_blobs ?? {})) {
        if (!skip.has(col) && (!opts?.only || opts.only.includes(col))) wanted.push({ row: i, col, refs: Array.from({ length: count }, (_, n) => FirestoreRows.partRef(ref, col, n)) });
      }
      return row as Row;
    });
    const refs = wanted.flatMap((w) => w.refs);
    const parts = new Map<string, Buffer>();
    for (let i = 0; i < refs.length; i += 200) {
      for (const snap of await this.db.getAll(...refs.slice(i, i + 200))) if (snap.exists) parts.set(snap.ref.path, snap.get("v") as Buffer);
    }
    const again = new Set<number>();
    for (const w of wanted) {
      if (again.has(w.row)) continue;
      const value = w.refs.map((r) => parts.get(r.path)), missing = value.indexOf(undefined);
      if (tries > 1 && (missing >= 0 || value.at(-1)?.length === PART_BYTES)) {
        again.add(w.row);
        const now = await docs[w.row].ref.get();
        // Deleted: the row stays as it was read, without the value. A write to it finds nothing.
        if (now.exists) rows[w.row] = (await this.decode([{ ref: now.ref, data: now.data()! }], opts, tries - 1))[0];
        continue;
      }
      if (missing >= 0) throw new Error(`a stored value is incomplete (${w.refs[missing].path}) — its row was only partly written`);
      rows[w.row][w.col] = Buffer.concat(value as Buffer[]).toString("utf8");
    }
    return rows;
  }

  // ── reads ───────────────────────────────────────────────────────────────────
  async get(table: string, id: string) {
    if (!canBeKey(String(id ?? ""))) return null;
    try {
      const snap = await this.coll(table).doc(String(id)).get();
      return snap.exists ? (await this.decode([{ ref: snap.ref, data: snap.data()! }]))[0] : null;
    } catch (e) { throw explain(e, `${table}/${id}`); }
  }

  async find(table: string, where?: RowWhere, opts?: FindOpts) {
    const coll = this.coll(table);
    const entries = Object.entries(where ?? {});
    assertWhere(where);
    const list = entries.find((e): e is [string, readonly (string | number)[]] => Array.isArray(e[1]));
    if (list && !list[1].length) return [];
    if (opts?.keep && opts.only && list && entries.length === 1 && list[0] === KEPT[table]) {
      try { return pickColumns(await this.keptRows(table, opts.only).find(list[1].map(String)), opts); }
      // The ordinary query below answers instead. It is billed in full each time, so the log says it.
      catch (e) { console.warn(`[firestore] the kept list of ${table} failed, reading all of it: ${explain(e, table).message}`); }
    }
    const scalars = entries.filter(([, v]) => v !== null && !Array.isArray(v)) as Array<[string, string | number]>;
    const nulls = entries.filter(([, v]) => v === null).map(([k]) => k);
    /*
      >>> `== null` on the server matches an explicit null but NOT a document that lacks the field,
      so it is only sent when it is the WHOLE filter (listing the drive's root must not read the
      entire drive). Beside another filter, nulls are checked in memory on the narrowed rows, where
      a missing field counts as null too.
      RULE: every row is written with every column (null when empty) — RowStore does, and so does
      the SQLite import. A new nullable column that will be filtered on by itself needs a
      backfill (a once-flag step in RowStore.init), or rows written before it will not be found.
    */
    const nullsOnServer = !scalars.length && !list;
    const base = (): Query => {
      let q: Query = coll;
      for (const [col, v] of scalars) q = q.where(col, "==", v);
      if (nullsOnServer) for (const col of nulls) q = q.where(col, "==", null);
      // The filter and the order are checked again on what comes back, so their columns come along.
      if (opts?.only) q = q.select(...new Set([...opts.only, ...entries.map(([k]) => k), ...(opts.orderBy ? [opts.orderBy[0]] : []), "_blobs"]));
      return q;
    };
    try {
      let docs: Array<{ ref: DocumentReference; data: DocumentData }>;
      if (list && list[0] === pkOf(table)) {
        // "These keys" is a direct fetch, not a query.
        const keys = [...new Set(list[1].map(String))].filter(canBeKey);
        docs = [];
        for (let i = 0; i < keys.length; i += 200) {
          for (const s of await this.db.getAll(...keys.slice(i, i + 200).map((k) => coll.doc(k)))) if (s.exists) docs.push({ ref: s.ref, data: s.data()! });
        }
      } else if (list) {
        docs = (await Promise.all(anyOf(base(), list[0], [...new Set(list[1])]).map((q) => q.get()))).flatMap((s) => s.docs.map((d) => ({ ref: d.ref, data: d.data() })));
      } else {
        docs = await this.runOrdered(table, base, scalars.map(([c]) => c), nullsOnServer || !nulls.length ? opts : undefined);
      }
      // The reference semantics decide; the server only narrowed the candidates.
      const kept = docs.filter((d) => rowMatches(d.data, where));
      const limited = opts?.orderBy || opts?.limit != null
        ? FirestoreRows.orderDocs(kept, opts)
        : kept;
      return pickColumns(await this.decode(limited, opts), opts);
    } catch (e) { throw explain(e, table); }
  }
  private readonly keptLists = new Map<string, KeptRows>();
  /** The kept rows of a table, one set for each choice of columns. */
  private keptRows(table: string, only: readonly string[]): KeptRows {
    const key = `${table}:${only.join()}`, column = KEPT[table];
    const columns = [...new Set([...only, "id", column, "_blobs"])];
    const inGroups = (groups: string[]) => anyOf(this.coll(table), column, groups);
    // A read-only transaction is what makes several queries see one moment. It locks nothing.
    const atOneMoment = <T>(ask: (tx: Transaction) => Promise<T>) => this.db.runTransaction(ask, { readOnly: true });
    const answer = async (snaps: QuerySnapshot[]) => ({
      rows: await this.decode(snaps.flatMap((s) => s.docs).map((d) => ({ ref: d.ref, data: d.data() })), { only }),
      at: snaps[0].readTime.toMillis(),
    });
    if (!this.keptLists.has(key)) this.keptLists.set(key, new KeptRows(column, {
      load: async (groups) => {
        const queries = inGroups(groups).map((q) => q.select(...columns));
        // One query sees one moment by itself, and the client goes on with it after a network error.
        return answer(queries.length === 1 ? [await queries[0].get()] : await atOneMoment((tx) => Promise.all(queries.map((q) => tx.get(q)))));
      },
      look: async ({ since, groups, missing }) => {
        const [snaps, counts] = await atOneMoment((tx) => Promise.all([
          Promise.all([this.coll(table).where("_at", ">", Timestamp.fromMillis(since)), ...inGroups(missing)].map((q) => tx.get(q.select(...columns)))),
          Promise.all(inGroups(groups).map((q) => tx.get(q.count()))),
        ]));
        return { ...(await answer(snaps)), count: counts.reduce((n, c) => n + c.data().count, 0) };
      },
    }));
    return this.keptLists.get(key)!;
  }
  /** Order + limit BEFORE any blob part is fetched (a limit of 100 must not load 5,000 rows' parts). */
  private static orderDocs<T extends { data: DocumentData }>(docs: T[], opts: FindOpts | undefined): T[] {
    const rows = docs.map((d) => ({ ...d.data, __doc: d })) as Array<Row & { __doc: T }>;
    return (applyFindOpts(rows, { orderBy: opts?.orderBy, limit: opts?.limit }) as Array<Row & { __doc: T }>).map((r) => r.__doc);
  }
  /** Run `base()` with the order/limit pushed down when possible; fall back when the index is missing. */
  private async runOrdered(table: string, base: () => Query, equalityCols: string[], opts: FindOpts | undefined): Promise<Array<{ ref: DocumentReference; data: DocumentData }>> {
    const plain = async () => (await base().get()).docs.map((d) => ({ ref: d.ref, data: d.data() }));
    if (!opts?.orderBy && opts?.limit == null) return plain();
    let q = base();
    if (opts.orderBy) q = q.orderBy(opts.orderBy[0], opts.orderBy[1]);
    if (opts.limit != null) q = q.limit(Math.max(0, Math.floor(opts.limit)));
    try { return (await q.get()).docs.map((d) => ({ ref: d.ref, data: d.data() })); }
    catch (e) {
      if (grpcCode(e) !== 9) throw e;               // only "index missing / still building" may fall back
      const fields = [...equalityCols, ...(opts.orderBy ? [`${opts.orderBy[0]} ${opts.orderBy[1]}`] : [])];
      const key = `${table}:${fields.join(",")}`;
      const seen = (gi.__phdMissingRowIndexes ??= new Map());
      const url = /https:\/\/console\.firebase\.google\.com\S+/.exec(e instanceof Error ? e.message : "")?.[0] ?? null;
      // Put in anew each time: the one that nobody asked for in the longest time makes room, and the newest is always there.
      const known = seen.delete(key);
      seen.set(key, { table, fields, url, at: performance.now() });
      if (seen.size > 100) seen.delete(seen.keys().next().value as string);
      if (!known) console.warn(`[firestore] no composite index for ${tableCollection(table)} (${fields.join(", ")}) — ordering in memory until it exists.`);
      return plain();
    }
  }

  // ── writes ──────────────────────────────────────────────────────────────────
  async write(ops: RowOp[]) {
    if (!ops.length) return;
    const asRead = ops.some((o) => o.op !== "insert" && o.expectedUpdatedAt !== undefined);
    let prims: Prim[];
    try {
      // A refused commit has stored nothing, so a write that fits in one is packed again.
      // >>> RULE: not when a part of it is stored already, as of a large project or folder that is deleted. A second round would
      // store the entry of the Bin again, and the deletion ended half way with an error: a new logo was enough for that. The
      // caller is told that something changed, and reads again what is left (`cut` in rowStore.ts).
      for (let tries = 1; ; tries++) {
        let begun = false;
        prims = await this.pack(ops);
        try { await this.commit(prims, () => { begun = true; }); break; }
        catch (e) { if (grpcCode(e) !== CHANGED || tries === MAX_TRIES || (begun && asRead)) throw e; }
      }
    } catch (e) {
      const code = grpcCode(e), first = ops[0];
      if (asRead && (code === CHANGED || code === 5)) throw new StaleDoc();
      const what = `${first.table}/${first.op === "insert" ? String(first.row[pkOf(first.table)]) : first.id}`;
      if (code === CHANGED) throw new Error(`${what} was not saved: it was changed by someone else each time it was about to be stored. Try again.`);
      throw explain(e, what);
    }
    for (const op of ops) if (op.op === "delete" && op.table === "projects") await this.dropLate(op.id, prims);
  }
  /**
   * The parts of an index that was stored after the deletion of its project (`prims`) had read the row. The deletion
   * does not know them, and nobody would look for them again (#card1566). It costs one read for each deleted project.
   * >>> RULE: a part that the deletion names is not touched here. The project may be restored by now, with that part.
   */
  private async dropLate(project: string, prims: readonly Prim[]): Promise<void> {
    const known = new Set(prims.map((p) => p.ref.path));
    try {
      const { docs } = await this.coll("projects").doc(project).collection("blobs").select().get();
      await this.commit(docs.filter((d) => !known.has(d.ref.path)).map((d) => ({ kind: "delete", ref: d.ref, bytes: 64 })));
    } catch (e) {
      // The project is deleted. An error here would say that it is not.
      console.warn(`[firestore] looking for parts left by the deleted project ${project} failed: ${explain(e, "projects").message}`);
    }
  }
  /**
   * The writes that `ops` come down to, with the rows as they are now.
   *
   * >>> RULE: a row that is packed again as a whole is stored only if nobody has changed it since it was read
   * (`since`), and `write` starts again when somebody has. Storing an index of 3 MB takes long enough for a
   * person to save a text, and the row from the older copy undid it without a word (#card1411).
   * An ordinary update carries no condition: it sends the fields it names and no others.
   */
  private async pack(all: RowOp[]): Promise<Prim[]> {
    // Nothing is stored under a key that cannot be, so there is nothing to delete either, as on the other databases (#card1720).
    const ops = all.filter((op) => op.op !== "delete" || canBeKey(op.id));
    // What is already stored as blobs matters for an update or a delete of a row that may have any, and a condition
    // is held against the row as it is.
    const touched = new Map<string, DocumentReference>();
    for (const op of ops) {
      if (op.op !== "insert" && (BLOB_TABLES.has(op.table) || op.expectedUpdatedAt !== undefined)) { const ref = this.coll(op.table).doc(assertKey(op.table, op.id)); touched.set(ref.path, ref); }
    }
    const stored = new Map<string, DocumentData | null>();
    const stamps = new Map<string, Timestamp>();
    const refs = [...touched.values()];
    for (let i = 0; i < refs.length; i += 200) {
      for (const s of await this.db.getAll(...refs.slice(i, i + 200))) {
        stored.set(s.ref.path, s.exists ? s.data()! : null);
        if (s.updateTime) stamps.set(s.ref.path, s.updateTime);
      }
    }
    const prims: Prim[] = [];
    const setParts = (row: DocumentReference, blobs: Map<string, Buffer[]>) => {
      for (const [col, parts] of blobs) parts.forEach((v, n) => prims.push({ kind: "set", ref: FirestoreRows.partRef(row, col, n), data: { v }, bytes: v.length + 64 }));
    };
    const dropParts = (row: DocumentReference, had: Record<string, number>, now: Record<string, number>) => {
      for (const [col, count] of Object.entries(had)) {
        for (let n = now[col] ?? 0; n < count; n++) prims.push({ kind: "delete", ref: FirestoreRows.partRef(row, col, n), bytes: 64 });
      }
    };
    for (const op of ops) {
      if (op.op === "insert") {
        const key = assertKey(op.table, op.row[pkOf(op.table)]);
        const ref = this.coll(op.table).doc(key);
        const { main, blobs } = FirestoreRows.split(op.table, key, op.row);
        setParts(ref, blobs);                                        // parts first: a row is visible only once whole
        prims.push({ kind: "create", ref, data: main, bytes: sizeOf(main) });
        continue;
      }
      const ref = this.coll(op.table).doc(assertKey(op.table, op.id));
      const cur = stored.get(ref.path), read = stamps.get(ref.path);
      if (op.expectedUpdatedAt !== undefined && (!read || (cur?.updated_at ?? null) !== op.expectedUpdatedAt)) throw new StaleDoc();
      const since = op.expectedUpdatedAt === undefined ? undefined : read;
      const had = (cur?._blobs ?? {}) as Record<string, number>;
      if (op.op === "delete") {
        prims.push({ kind: "delete", ref, bytes: 64, since });
        dropParts(ref, had, {});
        continue;
      }
      const patch = Object.fromEntries(Object.entries(op.patch).filter(([, v]) => v !== undefined).map(([k, v]) => [k, cell(v)]));
      const simple = !BLOB_TABLES.has(op.table)
        || (cur != null && !Object.keys(patch).some((c) => c in had || BLOB_COLUMNS[op.table]?.includes(c)) && sizeOf(patch) < 100_000);
      if (simple) {
        // A larger save may have moved one of these fields to parts since the row was read. The count has to go,
        // or every reader would go on getting the parts (#card1411). To take away what is not there does nothing.
        const inParts = BLOB_TABLES.has(op.table) ? Object.fromEntries(Object.keys(patch).map((c) => [`_blobs.${c}`, FieldValue.delete()])) : {};
        prims.push({ kind: "update", ref, data: { ...stamped(op.table, patch), ...inParts }, bytes: sizeOf(patch), since });
        continue;
      }
      if (!cur) throw Object.assign(new Error("missing"), { code: 5 });
      // Re-pack the whole row: the patch brings or changes a big value. A column in parts that it does not name
      // keeps them (split() carries the counts over via `had`), and an older text left beside them does not come back.
      const inRow = Object.fromEntries(Object.entries(cur).filter(([c]) => !(c in had)));
      const { main, blobs } = FirestoreRows.split(op.table, op.id, { ...inRow, ...patch }, had);
      // `set` takes no condition, and an `update` keeps every field it does not name. So what left the row is named.
      const gone = Object.fromEntries(Object.keys(cur).filter((c) => !(c in main)).map((c) => [c, FieldValue.delete()]));
      setParts(ref, blobs);
      prims.push({ kind: "update", ref, data: { ...main, ...gone }, bytes: sizeOf(main), since: read });
      dropParts(ref, had, (main._blobs ?? {}) as Record<string, number>);
    }
    return prims;
  }
  /** `stored` is called after each part that is stored. */
  private async commit(prims: Prim[], stored?: () => void) {
    let batch = this.db.batch(), count = 0, bytes = 0;
    const flush = async () => { if (count) { await batch.commit(); stored?.(); batch = this.db.batch(); count = 0; bytes = 0; } };
    for (const p of prims) {
      if (count >= BATCH_WRITES || (count && bytes + p.bytes > BATCH_BYTES)) await flush();
      if (p.kind === "delete" && p.since) batch.delete(p.ref, { lastUpdateTime: p.since });
      else if (p.kind === "update" && p.since) batch.update(p.ref, p.data, { lastUpdateTime: p.since });
      else if (p.kind === "create") batch.create(p.ref, p.data);
      else if (p.kind === "set") batch.set(p.ref, p.data);
      else if (p.kind === "update") batch.update(p.ref, p.data);
      else batch.delete(p.ref);
      count++; bytes += p.bytes;
    }
    await flush();
  }

  // ── counters ────────────────────────────────────────────────────────────────
  async bump(counter: string) {
    const ref = this.coll("counters").doc(assertKey("counters", counter));
    try {
      return await this.db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const n = (snap.exists ? Number(snap.get("n") ?? 0) : 0) + 1;
        tx.set(ref, { name: counter, n });
        return n;
      });
    } catch (e) { throw explain(e, `counters/${counter}`); }
  }
  async counter(name: string) {
    try {
      const snap = await this.coll("counters").doc(assertKey("counters", name)).get();
      return snap.exists ? Number(snap.get("n") ?? 0) : null;
    } catch (e) { throw explain(e, `counters/${name}`); }
  }

  // ── whole tables ────────────────────────────────────────────────────────────
  async tables() {
    const prefix = `${collectionPrefix()}_`;
    // `<prefix>_x_…` collections belong to the document store, not to a table.
    return (await this.db.listCollections()).map((c) => c.id).filter((n) => n.startsWith(prefix) && !n.startsWith(`${prefix}x_`)).map((n) => n.slice(prefix.length)).sort();
  }
  async readAll(table: string, offset: number, limit: number) {
    const snap = await this.coll(table).orderBy(FieldPath.documentId()).offset(offset).limit(limit).get();
    return this.decode(snap.docs.map((d) => ({ ref: d.ref, data: d.data() })));
  }
  async readAfter(table: string, after: string | null, limit: number, opts?: Pick<FindOpts, "omit">) {
    try {
      let q = this.coll(table).orderBy(FieldPath.documentId());
      if (after !== null) q = q.startAfter(assertKey(table, after));
      const snap = await q.limit(Math.max(1, Math.floor(limit))).get();
      const rows = pickColumns(await this.decode(snap.docs.map((d) => ({ ref: d.ref, data: d.data() })), opts), opts);
      // The document id IS the key; a row whose key column went missing still has to be a cursor.
      const pk = pkOf(table);
      return rows.map((r, i) => (r[pk] == null || r[pk] === "" ? { ...r, [pk]: snap.docs[i].id } : r));
    } catch (e) { throw explain(e, table); }
  }
  async writeAll(table: string, rows: Row[]) {
    const prims: Prim[] = [];
    for (const row of rows) {
      const key = row[pkOf(table)];
      if (key == null || key === "") continue;
      const ref = this.coll(table).doc(assertKey(table, key));
      const { main, blobs } = FirestoreRows.split(table, String(key), row);
      for (const [col, parts] of blobs) parts.forEach((v, n) => prims.push({ kind: "set", ref: FirestoreRows.partRef(ref, col, n), data: { v }, bytes: v.length + 64 }));
      prims.push({ kind: "set", ref, data: main, bytes: sizeOf(main) });
    }
    try { await this.commit(prims); } catch (e) { throw explain(e, table); }
  }
  async count(table: string, where?: RowWhere) {
    assertWhere(where);
    const entries = Object.entries(where ?? {}), list = entries.find((e): e is [string, readonly (string | number)[]] => Array.isArray(e[1]));
    let q: Query = this.coll(table);
    for (const [col, v] of entries) if (!Array.isArray(v)) q = q.where(col, "==", v);
    const queries = list ? anyOf(q, list[0], [...new Set(list[1])]) : [q];
    try { return (await Promise.all(queries.map((x) => x.count().get()))).reduce((n, c) => n + c.data().count, 0); }
    catch (e) { throw explain(e, table); }
  }
}
