/**
 * Writing RAW ROWS that were captured under ANOTHER schema — a bin snapshot taken months ago, or a
 * table read out of a different database during a migration. Shared by both SQL adapters, so the
 * two can never disagree about what is safe to replay.
 *
 * >>> WHY this exists: a feature can be removed from the app, but not from a database that is
 * already out there. The app never DROPs anything (a table or column it stopped using is simply
 * ignored — dropping would destroy data on an upgrade and cannot be undone by a downgrade), so
 * three kinds of leftover have to be lived with:
 *
 *   1. an OLD DATABASE still has the retired tables and columns physically;
 *   2. a NEW DATABASE has neither — yet it can still be handed rows that mention them, because
 *      the bin (`trash.snapshot`) is copied across by a migration and survives a backup restore;
 *   3. an old bin ENTRY may be nothing but a retired thing (a deleted mind-map).
 *
 * The rules below make all three harmless: a retired table is skipped, a column the live table
 * does not have is dropped from the INSERT, and an entry with nothing left to restore says so
 * instead of "succeeding" at doing nothing.
 */

type Row = Record<string, unknown>;

/**
 * Tables the schema no longer has → what they were to the person, for the message.
 *
 * >>> RULE: when a feature is removed, its table goes HERE in the same change that takes it out
 * of schema.ts. Explicit, not "whatever the database lacks": an old database still HAS the table,
 * and replaying into it there but not on a fresh install would be two behaviours for one bin entry.
 */
const RETIRED_TABLES: Readonly<Record<string, string>> = {
  flows: "Mind-maps",
};

export const isRetiredTable = (table: string): boolean => Object.hasOwn(RETIRED_TABLES, table);

/** Parents before children (a board's columns before its cards), so foreign keys resolve on the way in. */
const RESTORE_ORDER = [
  "projects", "boards", "board_columns", "cards", "card_moves", "project_docs", "project_notes", "project_sop",
  "project_items", "project_roadmap", "project_memory", "project_log", "project_assets", "drive_nodes", "app_connections",
];

/**
 * The tables of a bin snapshot to replay, in insert order — retired ones left out.
 * A table the order list does not name still restores (after the known ones), so a snapshot
 * table added later is never silently dropped by a forgotten list.
 */
export function restorableTables(snapshot: Record<string, Row[]>): string[] {
  const live = Object.keys(snapshot).filter((t) => !isRetiredTable(t));
  return [...RESTORE_ORDER.filter((t) => live.includes(t)), ...live.filter((t) => !RESTORE_ORDER.includes(t))];
}

/**
 * If EVERYTHING in a snapshot belongs to a removed feature, the name of that feature — else null.
 * Such an entry cannot be restored at all; the caller refuses it by name rather than deleting the
 * bin entry and reporting a restore that put nothing anywhere.
 */
export function retiredFeatureOf(snapshot: Record<string, Row[]>): string | null {
  const tables = Object.keys(snapshot);
  return tables.length > 0 && tables.every(isRetiredTable) ? RETIRED_TABLES[tables[0]] : null;
}

/**
 * The columns of `row` that the live table actually has, in the row's own order.
 *
 * >>> An empty `known` means "could not tell" (the introspection query failed or the table is
 * missing), NOT "the table has no columns" — so the row passes through untouched and the INSERT
 * itself reports whatever is really wrong. Filtering everything away would hide the true error.
 */
export function liveColumns(row: Row, known: ReadonlySet<string>): string[] {
  const cols = Object.keys(row);
  return known.size ? cols.filter((c) => known.has(c)) : cols;
}
