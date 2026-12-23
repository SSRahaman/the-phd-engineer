import { TTL_COLLECTIONS, CLAUDE_SESSIONS, SESSIONS } from "../collections";

/**
 * Everything Firestore must be TOLD about, in one place — the composite indexes, the TTL
 * policies and the fields that must not be indexed. In the format the Firebase CLI reads
 * (`firestore.indexes.json`), so the same object can be applied three ways:
 *
 *   · `deploy/deploy.sh` applies it with gcloud (that is the one-command deploy);
 *   · `firebase deploy --only firestore:indexes` applies `deploy/firestore.indexes.json` as is;
 *   · the in-app cloud check shows it, next to what a live query found missing.
 *
 * `deploy/firestore.indexes.json` is this object for the default prefix, written out.
 * test/deploy.test.ts fails when the two differ — regenerate with `npm run indexes`.
 *
 * >>> WHY so few composite indexes: an equality filter — on one field or on several — is served
 * by the single-field indexes Firestore builds by itself. Only "filter on one field, ORDER by
 * another" needs a composite. Every such query in the app is listed below, with where it lives.
 * Add a query of that shape and you add its index here in the same change.
 *
 * >>> The app does not BREAK without them: both adapters fall back to filtering in memory and
 * record what they wanted (`missingRowIndexes`, `missingFirestoreIndexes`). It is just slower,
 * and it reads more documents than it needs to — which is what Firestore bills for.
 *
 * PURE: no SDK import, so the deploy test and the generator run without credentials.
 */

type Order = "ASCENDING" | "DESCENDING";
export interface CompositeIndex {
  collectionGroup: string;
  queryScope: "COLLECTION";
  fields: Array<{ fieldPath: string; order: Order }>;
}
export interface FieldOverride {
  collectionGroup: string;
  fieldPath: string;
  /** true = Firestore deletes the document some time after the timestamp in this field has passed */
  ttl?: boolean;
  /** an empty list = this field is not indexed at all */
  indexes: [];
}
export interface FirestoreIndexes { indexes: CompositeIndex[]; fieldOverrides: FieldOverride[] }

const asc = (fieldPath: string) => ({ fieldPath, order: "ASCENDING" as const });
const desc = (fieldPath: string) => ({ fieldPath, order: "DESCENDING" as const });

export function firestoreIndexes(prefix = "phd"): FirestoreIndexes {
  const table = (name: string) => `${prefix}_${name}`;
  const doc = (name: string) => `${prefix}_x_${name}`;

  const indexes: CompositeIndex[] = [
    // rowStore.listLog — a project's working log, newest first
    { collectionGroup: table("project_log"), queryScope: "COLLECTION", fields: [asc("project_id"), desc("created_at")] },
    // claude/sessions.listSessions — sessions of a project / of a device / of both, most recently active first
    { collectionGroup: doc(CLAUDE_SESSIONS), queryScope: "COLLECTION", fields: [asc("projectId"), desc("lastActivityAt")] },
    { collectionGroup: doc(CLAUDE_SESSIONS), queryScope: "COLLECTION", fields: [asc("deviceId"), desc("lastActivityAt")] },
    { collectionGroup: doc(CLAUDE_SESSIONS), queryScope: "COLLECTION", fields: [asc("deviceId"), asc("projectId"), desc("lastActivityAt")] },
    // auth/sessions.listSessions — a person's live sign-in sessions, latest expiry first (Access → Sessions).
    // Without it every load reads ALL of the person's sessions, and someone with the password decides how many there are.
    { collectionGroup: doc(SESSIONS), queryScope: "COLLECTION", fields: [asc("userId"), desc("expiresAt")] },
  ];

  const fieldOverrides: FieldOverride[] = [
    /*
      TTL: sessions, tokens, one-time codes, throttling counters, the audit trail and the live
      feed all carry `expireAt`. Firestore then removes them on its own (within about a day of
      the time passing) — nothing in the app has to run for the database to stay small.
      The field is also un-indexed: nothing queries by it, and an index on an ever-increasing
      timestamp is the classic write hot-spot.
      >>> `_at` on cards and pages (rows.ts, KEPT) IS such an index, on purpose: the kept lists query by it.
      The limit it brings is 500 writes a second to one collection. `updated_at` on the same rows has the same limit.
    */
    ...TTL_COLLECTIONS.map((name): FieldOverride => ({ collectionGroup: doc(name), fieldPath: "expireAt", ttl: true, indexes: [] })),
    // The parts of a large value (a project's file tree, a bin snapshot): up to 900 KB of bytes each. Never queried.
    { collectionGroup: "blobs", fieldPath: "v", indexes: [] },
    // The packed remainder of a partitioned document (a Claude turn's text and tool calls). Never queried.
    { collectionGroup: "rows", fieldPath: "_j", indexes: [] },
  ];

  return { indexes, fieldOverrides };
}

/** One line per thing, for a log or a status page. */
export function describeIndex(i: CompositeIndex): string {
  return `${i.collectionGroup} (${i.fields.map((f) => `${f.fieldPath} ${f.order === "ASCENDING" ? "asc" : "desc"}`).join(", ")})`;
}
