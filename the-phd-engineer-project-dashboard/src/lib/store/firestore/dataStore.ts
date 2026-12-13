import "server-only";
import { RowStore } from "../rowStore";
import { FirestoreRows } from "./rows";
import type { DataStore } from "../types";

/** The DataStore on Firestore: every domain rule (rowStore.ts) over the Firestore row driver. */
export function makeFirestoreStore(): DataStore {
  return new RowStore(new FirestoreRows());
}
