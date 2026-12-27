import { binSuite } from "./binSuite";
import { standInForFirestore } from "./firestoreStandIn";

/* Deleting for good, on the Firestore drivers over the stand-in for the Firestore client. */

process.env.PHD_DB_BACKEND = "firestore";
const db = standInForFirestore();
await binSuite(async (f) => {
  const before = db.reads;
  await f();
  return db.reads - before;
});
