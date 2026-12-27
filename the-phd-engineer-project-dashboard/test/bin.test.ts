import { binSuite } from "./binSuite";
import { readsOf } from "./readMeter";

/* Deleting for good, on the memory store. `npm run test:sqlite` and `npm run test:postgres` run it on theirs. */

process.env.PHD_DB_BACKEND = "memory";
await binSuite(async (f) => (await readsOf(f)).total);
