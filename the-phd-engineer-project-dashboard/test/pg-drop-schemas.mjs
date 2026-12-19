/*
  Drop the schemas one test process made in the throwaway database (test/backend-override.mjs
  runs this at the process's exit): every schema whose name starts with the prefix given.

    PHD_TEST_DATABASE_URL=… node test/pg-drop-schemas.mjs phdt_o1234_

  >>> RESTRICTION: only names of the shape `phdt_…` are accepted, so a mistake here can never drop
  a real schema such as `phd`. The URL comes from the environment and is never printed.
*/
import pg from "pg";

const prefix = process.argv[2] || "";
if (!/^phdt_[a-z0-9_]{1,40}$/.test(prefix)) { console.error("refusing: the prefix must start with phdt_"); process.exit(2); }
if (!pg.defaults.user) { try { pg.defaults.user = (await import("node:os")).userInfo().username; } catch { /* the URL names one */ } }
const client = new pg.Client({ connectionString: process.env.PHD_TEST_DATABASE_URL });
await client.connect();
try {
  const { rows } = await client.query("SELECT nspname FROM pg_namespace WHERE starts_with(nspname, $1)", [prefix]);
  for (const { nspname } of rows) {
    if (/^phdt_[a-z0-9_]+$/.test(nspname)) await client.query(`DROP SCHEMA IF EXISTS "${nspname}" CASCADE`);
  }
} finally {
  await client.end();
}
