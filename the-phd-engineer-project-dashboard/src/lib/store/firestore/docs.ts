import "server-only";
import type { DocStore } from "../docs";

/** The Firestore DocStore adapter. */
export function makeFirestoreDocStore(): DocStore {
  throw new Error("the Firestore document store is not available in this build");
}
