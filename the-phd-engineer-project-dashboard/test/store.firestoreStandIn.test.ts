import { FirestoreRows } from "../src/lib/store/firestore/rows";
import { storeSuite } from "./storeSuite";
import { standInForFirestore } from "./firestoreStandIn";

/*
  The data store on the FIRESTORE driver, over a stand-in for the Firestore client. It runs
  everywhere; store.firestore.test.ts runs the same suite on the emulator (firestoreStandIn.ts says
  why there are both).
*/

storeSuite({
  name: "firestore driver",
  async make() { standInForFirestore(); return { driver: new FirestoreRows(), close: async () => {} }; },
});
