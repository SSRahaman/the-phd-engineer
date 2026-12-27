import type { RowDriver } from "../src/lib/store/rows";

/**
 * The driver under the store in use, once `getStore()` has answered. A test that lets something happen in the middle of
 * a write replaces the method here.
 * >>> WHY not on `MemoryRows.prototype`: `npm run test:sqlite` runs the same tests on SQLite, and nothing calls it there (#card1570).
 */
export const rowsInUse = (): RowDriver => (globalThis as unknown as { __phdStores: { data: { d: RowDriver } } }).__phdStores.data.d;
