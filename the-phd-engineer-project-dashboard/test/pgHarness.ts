import { randomBytes } from "node:crypto";
import type { PgDb } from "../src/lib/store/postgres/pool";

/*
  What the PostgreSQL test files share: the throwaway database, and a fresh schema per test.

  >>> PHD_TEST_DATABASE_URL names a database that exists ONLY for tests. Each test makes its own
  schema with a random name and drops it afterwards, so tests running in parallel never see each
  other's rows and nothing is left behind. The URL may hold a password: it is never printed.

  >>> Not `*.test.ts` on purpose: `npm test` runs every `test/*.test.ts`, and this file only
  exports helpers.
*/

export const PG_URL = process.env.PHD_TEST_DATABASE_URL?.trim() || "";
export const PG_SKIP = "PHD_TEST_DATABASE_URL is not set — point it at a throwaway PostgreSQL database to run the Postgres data-store tests";

/** A schema name no other test uses. */
export const freshSchema = (tag = "t"): string => `phdt_${tag}_${randomBytes(6).toString("hex")}`;

/** Open a pool on a NEW schema; `close` drops the schema and ends the pool. */
export async function freshPg(tag?: string): Promise<{ db: PgDb; schema: string; close(): Promise<void> }> {
  const { openPg } = await import("../src/lib/store/postgres/pool");
  const schema = freshSchema(tag);
  const db = await openPg(PG_URL, schema);
  return {
    db, schema,
    async close() {
      try { await db.run(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await db.close(); }
    },
  };
}
