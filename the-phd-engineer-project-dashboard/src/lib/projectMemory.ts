import "server-only";
import { newestFirst, type TextScope } from "./appScope";
import type { DataStore, MemoryEntry } from "./store/types";

/**
 * The memory notes that hold in one place: inside one app of a Frappe bench, the app's own notes and
 * the ones that belong to the whole bench.
 *
 * >>> WHY both: an app's notes are stored apart from the bench's. Reading only the app's hid every
 * decision that covers the bench from a session that works inside an app.
 *
 * >>> RULE: anything that tells Claude what earlier sessions recorded reads the notes here.
 * `store.listMemory` returns one scope only, which is right for the Memory tab, where a person edits
 * that scope. `projectSop.ts` does the same for SOP steps.
 *
 * A project that is one app has no notes for that app "only": all of them are the project's.
 */
export async function memoryInForce(store: DataStore, { id, app, joined }: TextScope): Promise<{ own: MemoryEntry[]; shared: MemoryEntry[] }> {
  const [shared, own] = await Promise.all([store.listMemory(id), app ? store.listMemory(id, app) : []]);
  return joined ? { own: [], shared: [...shared, ...own].sort(newestFirst) } : { own, shared };
}

/** This many places are kept for the bench, or an app with many notes of its own would hide them all. */
const KEPT_FOR_BENCH = 4;

/**
 * All notes in the order a reader with little room should take them, the newest first. The app's newest one
 * leads, or nothing would say it has any. The bench's kept ones follow, then the app's others.
 */
export function notesInOrder({ own, shared }: { own: MemoryEntry[]; shared: MemoryEntry[] }): MemoryEntry[] {
  const o = [...own].sort(newestFirst), s = [...shared].sort(newestFirst);
  return [...o.slice(0, 1), ...s.slice(0, KEPT_FOR_BENCH), ...o.slice(1), ...s.slice(KEPT_FOR_BENCH)];
}

/** The notes that fit in `lines`, the app's apart from the bench's. */
export function newestNotes(memory: { own: MemoryEntry[]; shared: MemoryEntry[] }, lines: number): { own: MemoryEntry[]; shared: MemoryEntry[] } {
  const first = notesInOrder(memory).slice(0, lines);
  return { own: first.filter((m) => memory.own.includes(m)), shared: first.filter((m) => memory.shared.includes(m)) };
}
