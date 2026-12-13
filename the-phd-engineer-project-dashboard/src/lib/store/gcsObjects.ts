import "server-only";
import type { ObjectStore } from "./types";

/** The Cloud Storage ObjectStore adapter. */
export function makeGcsObjectStore(): ObjectStore {
  throw new Error("the Cloud Storage object store is not available in this build");
}
