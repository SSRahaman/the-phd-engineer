import "server-only";
import { Firestore } from "@google-cloud/firestore";
import { loadConfig } from "../../config";

/**
 * The ONE Firestore client of this process.
 *
 * >>> WHY a singleton on globalThis: a Firestore client owns a gRPC channel pool. One per module
 * graph (the request proxy and the route handlers can be compiled separately) would double the
 * connections and, worse, give each graph its own listener state. Everything that talks to
 * Firestore — the DataStore adapter, the DocStore adapter, the cloud self-check — goes through
 * `firestore()`.
 *
 * >>> CREDENTIALS: none in code, none in config. On Cloud Run the client uses the service's own
 * identity (Application Default Credentials); on a laptop `gcloud auth application-default login`;
 * on a host outside Google Cloud the file that Google's variable GOOGLE_APPLICATION_CREDENTIALS names
 * (deploy/CLOUDS.md, section 2); in tests `FIRESTORE_EMULATOR_HOST` (the SDK then needs no
 * credentials at all).
 *
 * >>> `ignoreUndefinedProperties`: rows are built from optional fields; an `undefined` must be
 * dropped (JSON semantics, same as every other backend) instead of throwing mid-write.
 *
 * >>> RESTRICTION: a test never opens the real database. Firestore is the default backend, so a test
 * that forgot `PHD_DB_BACKEND=memory` used to work on the workspace of whoever ran it. On 24 Dec 2026
 * only an expired sign-in stopped one (#card1432). The guard is here and not in the test loader,
 * because every way to the database passes this function, also from a program that a test starts.
 */

interface Held { db: Firestore; key: string }
const g = globalThis as unknown as { __phdFirestore?: Held };

/** `node --test` (its child processes inherit the variable), the same without isolation, or a test file started by hand. */
const inTest = () => Boolean(process.env.NODE_TEST_CONTEXT) || process.execArgv.includes("--test") || /\.test\.[cm]?[jt]s$/.test(process.argv[1] ?? "");

export function firestore(): Firestore {
  const { projectId, databaseId } = loadConfig().db;
  const key = `${projectId ?? ""}|${databaseId ?? ""}|${process.env.FIRESTORE_EMULATOR_HOST ?? ""}`;
  if (g.__phdFirestore?.key === key) return g.__phdFirestore.db;
  if (inTest() && !process.env.FIRESTORE_EMULATOR_HOST && process.env.PHD_TEST_REAL_FIRESTORE !== "1") {
    throw new Error("This test was about to open the real Firestore database. Set PHD_DB_BACKEND=memory before the store is opened, or FIRESTORE_EMULATOR_HOST for the emulator. PHD_TEST_REAL_FIRESTORE=1 says that the real database is meant.");
  }
  const db = new Firestore({
    ...(projectId ? { projectId } : {}),
    ...(databaseId && databaseId !== "(default)" ? { databaseId } : {}),
    ignoreUndefinedProperties: true,
  });
  g.__phdFirestore = { db, key };
  return db;
}

/** Close the client (tests, and `resetStores()` after a config change). The next `firestore()` builds a new one. */
export async function closeFirestore(): Promise<void> {
  const held = g.__phdFirestore;
  g.__phdFirestore = undefined;
  try { await held?.db.terminate(); } catch { /* already closed */ }
}

/**
 * Collection-name prefix — `phd` unless PHD_FIRESTORE_PREFIX says otherwise.
 * Lets two workspaces share one database and gives every test run its own namespace.
 */
export function collectionPrefix(): string {
  const p = (loadConfig().db.prefix || "phd").trim();
  if (!/^[A-Za-z][A-Za-z0-9]{0,30}$/.test(p)) throw new Error(`PHD_FIRESTORE_PREFIX must be letters/digits (got ${JSON.stringify(p)})`);
  return p;
}

/** DataStore tables: one collection per SQL table → `<prefix>_<table>`. */
export const tableCollection = (table: string): string => `${collectionPrefix()}_${table}`;
/** DocStore collections → `<prefix>_x_<name>`; a partition lives at `<prefix>_x_<name>/<partition>/rows`. */
export const docCollection = (name: string): string => `${collectionPrefix()}_x_${name}`;
