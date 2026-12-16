import { pkOf, type Row } from "./rows";

/**
 * What a SQL row/document driver needs besides SQL: the names it may put INTO a statement, the
 * keys it may accept, the shape a row is stored in, and which columns deserve an index.
 *
 * >>> WHY a shared file: the self-hosting drivers (`sqlite/` today; a PostgreSQL one is designed in
 * docs/designs/local-data.md) must agree on all four, or a backup taken on one could not be
 * restored on the other.
 *
 * >>> RESTRICTION: no imports besides the row contract, and no side effects.
 */

/**
 * A column or field name that is safe to write into a JSON path.
 * >>> WHY validate and not escape: a name is never a statement parameter (SQLite takes the JSON
 * path as text), so it is the one place a hostile string could change the statement. The app only
 * ever passes its own constants; this refuses everything that does not look like one.
 */
export function jsonName(name: string): string {
  if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) {
    throw new Error(`refusing an unrecognised column name: ${JSON.stringify(String(name).slice(0, 80))}`);
  }
  return name;
}

/**
 * The SQL expression for one column of a stored row.
 * >>> RULE: an index is only used when a query spells the expression EXACTLY as the index does,
 * so every statement and every index gets it from here.
 */
export const colExpr = (column: string): string => `json_extract(data,'$.${jsonName(column)}')`;

/**
 * The key rule of the Firestore driver (`firestore/rows.ts`, `assertKey`), word for word.
 * >>> WHY the same rule on a database that would accept any text: a workspace must be able to
 * move between a Mac and Google Cloud. A key that only one of them accepts would make that move
 * fail halfway, on the one row that has it.
 * >>> RULE: keep the two in step. If one changes, change the other in the same commit.
 */
export function assertRowKey(table: string, key: unknown): string {
  const k = String(key ?? "");
  if (!k || k.includes("/") || k === "." || k === ".." || /^__.*__$/.test(k) || Buffer.byteLength(k) > 1500) {
    throw new Error(`"${k.slice(0, 60)}" cannot be used as a ${table} key`);
  }
  return k;
}

/**
 * A row as it is stored: strings, numbers and nulls only.
 * `undefined` is dropped, a boolean becomes 1 or 0, anything else becomes its JSON text — the same
 * three rules the memory driver and the Firestore driver apply, so a row reads back identically.
 */
export function rowForStorage(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined) continue;
    if (v === null || typeof v === "string") out[k] = v;
    else if (typeof v === "number") out[k] = Number.isFinite(v) ? v : null;
    else if (typeof v === "boolean") out[k] = v ? 1 : 0;
    else out[k] = JSON.stringify(v);
  }
  return out;
}

/** The message callers match when a key already exists (`rows.ts`: it must contain these words). */
export const uniqueFailed = (table: string): Error => new Error(`UNIQUE constraint failed: ${table}.${pkOf(table)}`);
export const missingRow = (table: string, id: string): Error => new Error(`update of a missing row: ${table}/${id}`);

/**
 * The columns the domain store filters on (read off every `find` in `rowStore.ts`).
 * >>> WHY listed and not "index everything": each index is written on every insert. These are the
 * lookups that run on every page: the cards of a lane, the history of a card, everything that
 * belongs to a project.
 * >>> RULE: a new `find` on a table that grows gets its column added here. A missing entry is
 * never wrong, only slow, and `CREATE INDEX IF NOT EXISTS` adds it on the next start.
 */
export const ROW_INDEXES: Readonly<Record<string, readonly string[]>> = {
  projects: ["ref", "group_id"],
  project_group_members: ["group_id", "project_id"],
  boards: ["project_id"],
  board_columns: ["board_id"],
  cards: ["column_id", "ref"],
  card_moves: ["card_id"],
  project_log: ["project_id"],
  project_sop: ["project_id"],
  project_memory: ["project_id"],
  project_roadmap: ["project_id"],
  project_docs: ["project_id"],
  project_notes: ["project_id"],
  project_cheatsheets: ["project_id"],
  project_folders: ["project_id"],
  project_assets: ["project_id", "object_key"],
  project_icons: ["project_id"],
  app_connections: ["project_id", "connected_id"],
  claude_session_names: ["session_id"],
  drive_nodes: ["parent_id", "object_key"],
  abbreviations: ["key"],
  api_keys: ["key_hash"],
  trash: ["project_id"],
};
