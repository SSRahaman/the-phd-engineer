import "server-only";
import type { DataStore } from "../types";

/** The Firestore DataStore adapter. */
export function makeFirestoreStore(): DataStore {
  throw new Error("the Firestore data store is not available in this build");
}
