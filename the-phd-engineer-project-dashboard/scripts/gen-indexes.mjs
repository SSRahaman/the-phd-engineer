#!/usr/bin/env node
/*
  Write deploy/firestore.indexes.json from the one declaration in the code
  (src/lib/store/firestore/indexes.ts).

      npm run indexes

  >>> WHY a generated file: the deploy script runs where there is no TypeScript toolchain yet
  (Cloud Shell, before `npm ci`), so it reads plain JSON. The declaration stays in the code, next
  to the queries that need each index; test/deploy.test.ts fails when the two differ.
*/
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { firestoreIndexes } = await import("../src/lib/store/firestore/indexes.ts");
const out = fileURLToPath(new URL("../deploy/firestore.indexes.json", import.meta.url));
writeFileSync(out, JSON.stringify(firestoreIndexes("phd"), null, 2) + "\n");
console.log(`wrote ${out}`);
