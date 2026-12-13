/**
 * Writing RAW ROWS that were captured under an OLDER shape of the data — a bin snapshot taken
 * months ago, or a workspace imported from the dashboard's local-file era.
 *
 * >>> WHY this exists: a feature can be removed from the app, but not from the rows people
 * already have. The bin (`trash.snapshot`) freezes rows exactly as they were on the day of the
 * delete, and an imported workspace brings its whole history with it — so both can mention
 * things the dashboard no longer has. Three rules make that harmless:
 *
 *   1. a retired TABLE is skipped on replay;
 *   2. a retired COLUMN is dropped from the row (Firestore would happily store it — and then a
 *      dead field would live on every restored project forever);
 *   3. a bin entry that is NOTHING BUT a retired thing (a deleted mind-map) says so, instead of
 *      "succeeding" at restoring nothing.
 */

type Row = Record<string, unknown>;

/**
 * Tables the dashboard no longer has → what they were to the person, for the message.
 * >>> RULE: when a feature is removed, its table goes HERE in the same change.
 */
const RETIRED_TABLES: Readonly<Record<string, string>> = {
  flows: "Mind-maps",
};

/** Columns that were removed from a table that still exists. */
const RETIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  projects: ["dep_flow_id", "structure_json"],
};

export const isRetiredTable = (table: string): boolean => Object.hasOwn(RETIRED_TABLES, table);

/** Parent-before-child order for replaying a snapshot; anything not listed goes last. */
const RESTORE_ORDER = [
  "projects", "boards", "board_columns", "cards", "card_moves", "project_docs", "project_notes", "project_sop",
  "project_items", "project_roadmap", "project_memory", "project_log", "project_folders", "project_assets",
  "project_icons", "project_cheatsheets", "drive_nodes", "app_connections",
];

/** The tables of a snapshot that can be replayed, parents first. Retired tables are left out. */
export function restorableTables(snapshot: Record<string, Row[]>): string[] {
  const live = Object.keys(snapshot).filter((t) => !isRetiredTable(t));
  return [...RESTORE_ORDER.filter((t) => live.includes(t)), ...live.filter((t) => !RESTORE_ORDER.includes(t))];
}

/** What a snapshot was, when it holds ONLY retired tables — null when there is something to restore. */
export function retiredFeatureOf(snapshot: Record<string, Row[]>): string | null {
  const tables = Object.keys(snapshot);
  return tables.length > 0 && tables.every(isRetiredTable) ? RETIRED_TABLES[tables[0]] : null;
}

/** The row, minus any column its table has retired. The same object when there is nothing to drop. */
export function withoutRetiredColumns(table: string, row: Row): Row {
  const gone = RETIRED_COLUMNS[table];
  if (!gone || !gone.some((c) => c in row)) return row;
  return Object.fromEntries(Object.entries(row).filter(([k]) => !gone.includes(k)));
}
