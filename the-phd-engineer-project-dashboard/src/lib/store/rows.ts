/**
 * The ROW seam — the few primitives the database has to offer for the whole DataStore to run on it.
 *
 * >>> The database is Firestore on Google Cloud (ADR-007). A dashboard on a machine of the
 * owner's own may run on one SQLite file instead (`sqlite/rows.ts`, ADR-018), which this seam is
 * what made a small job. The seam exists for two reasons:
 * 1. Everything that is PECULIAR to Firestore — a 1 MiB document limit, no "IS NULL" for a field
 *    that was never written, 30 values per `in`, an index a query may be missing, 500-ish writes
 *    per commit — is handled in ONE small driver (`firestore/rows.ts`) instead of leaking into
 *    ~110 domain methods (`rowStore.ts`).
 * 2. The domain logic can be tested without an emulator, against `memoryRows.ts` — the reference
 *    implementation of this contract, and the `memory` backend for trying the app with no setup.
 *
 * >>> A "table" is one Firestore collection (`<prefix>_<table>`) and a "row" one flat document
 * whose fields are snake_case columns. The names are inherited from the dashboard's first life on
 * a local SQL file; they are kept so a workspace from that era imports row-for-row and every bin
 * snapshot ever taken still restores.
 *
 * >>> RULE (what a driver may assume, and what it must do):
 * - A table is a bag of flat rows keyed by a string primary key (`id`; `name` for `counters`).
 * - Values are strings, numbers or null. JSON lives in a column as a STRING — never a native map
 *   or array (a directory tree as a Firestore map would hit its 40,000-index-entries limit).
 * - `find` filters by EQUALITY only. A `null` value means "has no value" — and a row that simply
 *   lacks the column counts (a row written before the column existed must still be found).
 *   An array value means "is any of these" (at most ONE array per query).
 * - `find` returns rows in NO promised order unless `orderBy` is given; rowStore sorts in code.
 * - `write` applies its ops IN ORDER. A small write is all-or-nothing; a very large one may be
 *   committed in several pieces, so callers order ops to be safe if cut short (see rowStore.ts).
 *   An `insert` of a key that exists FAILS (message contains "UNIQUE constraint failed") — it
 *   never overwrites. An `update` of a missing row FAILS with `MissingRow`, also when the row was
 *   there a moment ago and somebody has deleted it since.
 */

export type Row = Record<string, unknown>;
export type RowValue = string | number | null;
export type RowWhere = Record<string, RowValue | readonly (string | number)[]>;

export interface FindOpts {
  /** Server-side order — only worth asking for together with `limit` on a table that grows without bound. */
  orderBy?: [column: string, dir: "asc" | "desc"];
  limit?: number;
  /** Leave these columns out of the result (a project list has no use for every project's file tree). */
  omit?: readonly string[];
  /**
   * Return these columns and no others. Unlike `omit`, Firestore then leaves the rest behind too: a
   * column with free text sits inside the row, and only a list of wanted fields keeps it on the server.
   */
  only?: readonly string[];
  /**
   * The driver may keep these rows in memory between calls and ask the database only for what changed.
   * The answer is as true as without it. For a list that is read often and changes little.
   */
  keep?: true;
}

export type RowOp =
  | { op: "insert"; table: string; row: Row }
  /** `expectedUpdatedAt` null: the row was never stamped (an SOP step from before 27 Dec 2026). */
  | { op: "update"; table: string; id: string; patch: Row; expectedUpdatedAt?: string | null }
  | { op: "delete"; table: string; id: string; expectedUpdatedAt?: string };

/** A stale editor must lose the entire transaction, including any Bin entry. */
export class StaleDoc extends Error {
  constructor() { super("Documentation changed. Refresh the project and compare both copies."); this.name = "StaleDoc"; }
}

/**
 * Is `err` a `StaleDoc`? By name, not `instanceof`: the build holds this file more than
 * once, and the one store of a server comes from whichever copy was asked first. A page asked before an API
 * route made every stale save a bare 500 (#card1431).
 */
export function isStaleDoc(err: unknown): err is StaleDoc {
  return err instanceof Error && err.name === "StaleDoc";
}

/** An `insert` found its key taken. */
export const isTaken = (err: unknown): boolean => /UNIQUE constraint failed/.test(String(err));

/** An `update` found no row. `what` is "table/id" (on Firestore the first one of the write, which can be another). */
export class MissingRow extends Error {
  constructor(what: string) { super(`update of a missing row: ${what}`); this.name = "MissingRow"; }
}
/** By name, for the same reason. */
export function isMissingRow(err: unknown): err is MissingRow {
  return err instanceof Error && err.name === "MissingRow";
}

export interface RowDriver {
  readonly backend: string;
  /** Create whatever the database needs (tables, columns). Safe to call on every boot. */
  init(): Promise<void>;
  close?(): void;
  ping(): Promise<void>;

  get(table: string, id: string): Promise<Row | null>;
  find(table: string, where?: RowWhere, opts?: FindOpts): Promise<Row[]>;
  write(ops: RowOp[]): Promise<void>;

  /** Atomically add 1 to a named counter (created at 1). Returns the new value. */
  bump(counter: string): Promise<number>;
  /** A counter's value, or null when it was never set — also how one-time migrations are flagged. */
  counter(name: string): Promise<number | null>;

  /*
    Whole-table access — for importing a workspace and for backups only.
    `writeAll` UPSERTS, so an interrupted import can simply be run again.
  */
  tables(): Promise<string[]>;
  readAll(table: string, offset: number, limit: number): Promise<Row[]>;
  /**
   * Up to `limit` rows whose key sorts after `after` (null = from the first), in key order — a
   * walk over a whole table where each page starts after the last key of the one before.
   * >>> WHY besides `readAll`: Firestore bills every row an offset skips, so reading a table of N
   * rows by offset costs ~N²/(2·page) reads, and a row deleted mid-walk slides the next page past
   * one it never returns. The key cursor costs N reads and cannot skip a row that was there all
   * along. Every row returned carries its key column.
   * `omit` leaves columns out as in `find`: Firestore keeps a big one in parts of its own, and bills each.
   */
  readAfter(table: string, after: string | null, limit: number, opts?: Pick<FindOpts, "omit">): Promise<Row[]>;
  writeAll(table: string, rows: Row[]): Promise<void>;

  /**
   * How many rows `find` gives for this filter, without reading them: Firestore bills one read for each 1,000 it counts.
   * >>> RULE: a null counts there only where the row was written with the null (`find` looks at the rows and sees a missing
   * column too). So ask for one only on a column that every row of the table has had from the start.
   */
  count(table: string, where?: RowWhere): Promise<number>;
}

/** The primary-key column of a table. */
export const pkOf = (table: string): string => (table === "counters" ? "name" : "id");

/** Table names are internal constants, but a driver interpolates them — so they are checked anyway. */
export function assertTable(table: string): void {
  if (!/^[a-z_][a-z0-9_]{0,63}$/i.test(table)) throw new Error(`refusing an unrecognised table name: ${table}`);
}

/** A filter holds one list at most: Firestore takes no more in one query. */
export function assertWhere(where: RowWhere | undefined): void {
  if (where && Object.values(where).filter(Array.isArray).length > 1) throw new Error("find: at most one list filter per query");
}

/** Does `row` satisfy `where`? The reference semantics every driver must match. */
export function rowMatches(row: Row, where: RowWhere | undefined): boolean {
  if (!where) return true;
  for (const [col, want] of Object.entries(where)) {
    const have = row[col] ?? null;
    if (Array.isArray(want)) { if (!want.includes(have as never)) return false; }
    else if (have !== want) return false;
  }
  return true;
}

/**
 * Order two column values: null first, then numbers, then strings by code point (Firestore's own
 * string order, and what the lists were sorted by before) — one definition for every driver.
 */
export function compareCells(a: unknown, b: unknown): number {
  const rank = (v: unknown) => (v == null ? 0 : typeof v === "number" ? 1 : 2);
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return 0;
  if (ra === 1) return (a as number) - (b as number);
  const x = String(a), y = String(b);
  if (x === y) return 0;
  // Code-point order, not UTF-16 unit order — the two differ for emoji and other astral characters.
  const ax = Array.from(x), ay = Array.from(y);
  for (let i = 0; i < Math.min(ax.length, ay.length); i++) {
    if (ax[i] !== ay[i]) return ax[i].codePointAt(0)! - ay[i].codePointAt(0)!;
  }
  return ax.length - ay.length;
}

/** Sort rows by several columns; a trailing `id` comparison keeps the result deterministic. */
export function sortRows<T extends Row>(rows: T[], ...keys: Array<[column: string, dir: "asc" | "desc"]>): T[] {
  return [...rows].sort((a, b) => {
    for (const [col, dir] of keys) {
      const c = compareCells(a[col], b[col]);
      if (c !== 0) return dir === "asc" ? c : -c;
    }
    return compareCells(a.id, b.id);
  });
}

/** Apply a FindOpts order/limit/omit in memory — what a driver falls back to, and the reference. */
export function applyFindOpts(rows: Row[], opts: FindOpts | undefined): Row[] {
  let out = rows;
  if (opts?.orderBy) out = sortRows(out, opts.orderBy);
  if (opts?.limit != null) out = out.slice(0, Math.max(0, opts.limit));
  return pickColumns(out, opts);
}

/** The columns a FindOpts asks for. Every driver ends a read with this. */
export function pickColumns(rows: Row[], opts: Pick<FindOpts, "omit" | "only"> | undefined): Row[] {
  if (!opts?.omit?.length && !opts?.only) return rows;
  const drop = new Set(opts.omit), keep = opts.only && new Set(opts.only);
  return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.has(k) && (!keep || keep.has(k)))));
}

/**
 * Every table of the workspace, parents before children — the order an import or a backup
 * restore must write them in, and the one list a whole-workspace export walks.
 * >>> `project_items` is here only so a workspace imported from before tasks & issues were folded
 * into the board still carries its rows across; nothing reads it after that one-time move.
 */
export const TABLES = [
  "counters", "projects", "project_groups", "project_group_members", "boards", "board_columns", "cards", "card_moves",
  "project_items", "project_log", "project_sop", "project_memory", "project_roadmap", "project_docs", "project_notes",
  "project_cheatsheets", "project_folders", "project_assets", "project_icons", "app_connections", "claude_session_names",
  "drive_nodes", "abbreviations", "api_keys", "forge_credentials", "trash",
] as const;
