/*
  Run the whole test suite on another database:  npm run test:sqlite  |  npm run test:postgres

  >>> WHY: 44 test files open with `process.env.PHD_DB_BACKEND = "memory"` and then drive the app
  through its routes, its MCP server and its libraries. Run again with every one of those on
  SQLite or PostgreSQL, they become the evidence that the app — not only the drivers — works on
  the database a self-hosted machine uses. Nothing in `src/` knows about this file.

  How, for sqlite: with PHD_TEST_DB_BACKEND=sqlite set, an assignment of "memory" to PHD_DB_BACKEND
  is stored as "sqlite" instead, with an in-memory file (one per test process; dropped by
  `resetStores()`, exactly as the memory stores are). When a test then asks for hosted mode, the
  durable-disk statement that hosted + sqlite requires is added, and a data folder if the test
  named none.

  How, for postgres: with PHD_TEST_DB_BACKEND=postgres and PHD_TEST_DATABASE_URL set (a THROWAWAY
  database), "memory" is stored as "postgres", PHD_DATABASE_URL is the test database, and
  PHD_PG_SCHEMA is a schema of its own for each generation of stores — a new one every time
  `resetStores()` drops them, so a test that rebuilds the stores starts empty, as it does on
  memory. The generation is told by the identity of the stores' holder on globalThis
  (`__phdStores`, store/index.ts), which `resetStores()` drops. The schemas are named
  `phdt_o<pid>_<n>` and dropped when the process exits (test/pg-drop-schemas.mjs). A hosted test
  needs nothing more: the server keeps the data, so no durable-disk statement applies.

  >>> RESTRICTION: it changes ASSIGNMENTS made by the tests (and, for postgres, the one read of
  PHD_PG_SCHEMA), nothing else. A test that sets "firestore", or that deletes the variable, gets
  what it asked for. A test file that is ABOUT the choice of database opts out with one line at
  its top: `delete process.env.PHD_TEST_DB_BACKEND;` (test/selfHosted.test.ts does).
*/
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const want = (process.env.PHD_TEST_DB_BACKEND || "").trim();
if (want === "sqlite" || want === "postgres") {
  const real = process.env;
  const state = { on: false };
  const pgUrl = (real.PHD_TEST_DATABASE_URL || "").trim();
  if (want === "postgres" && !pgUrl) {
    throw new Error("npm run test:postgres needs PHD_TEST_DATABASE_URL: the address of a THROWAWAY PostgreSQL database (every test makes and drops schemas in it)");
  }
  // The data folders made here for tests that named none. Removed when the test process ends:
  // they used to stay in the temporary folder, two on every `npm run test:sqlite` (20 Dec 2026).
  const made = [];
  process.on("exit", () => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
  const selfHost = () => {
    if (!state.on || real.PHD_DB_BACKEND !== "sqlite") return;
    const hosted = real.PHD_MODE === "hosted" || (real.PHD_MODE !== "local" && Boolean(real.K_SERVICE));
    if (!hosted) return;
    if (real.PHD_DISK_DURABLE === undefined) real.PHD_DISK_DURABLE = "1";
    if (!real.PHD_DATA_DIR) { real.PHD_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "phd-test-sqlite-")); made.push(real.PHD_DATA_DIR); }
  };

  // postgres: one schema per generation of stores.
  const prefix = `phdt_o${process.pid}_`;
  const gen = { holder: Symbol("none"), n: 0, used: false };
  const schemaNow = () => {
    const holder = globalThis.__phdStores;
    if (holder !== gen.holder) { gen.holder = holder; gen.n++; }
    gen.used = true;
    return `${prefix}${gen.n}`;
  };
  if (want === "postgres") {
    process.on("exit", () => {
      if (!gen.used) return;
      // A child process, because nothing asynchronous may run at exit. The URL goes in its
      // environment, never on its command line.
      spawnSync(process.execPath, [fileURLToPath(new URL("./pg-drop-schemas.mjs", import.meta.url)), prefix], {
        cwd: fileURLToPath(new URL("..", import.meta.url)), env: { PATH: real.PATH, PHD_TEST_DATABASE_URL: pgUrl }, stdio: "ignore", timeout: 30_000,
      });
    });
  }

  process.env = new Proxy(real, {
    set(target, key, value) {
      if (target.PHD_TEST_DB_BACKEND !== want) { target[key] = value; return true; } // the file opted out
      if (key === "PHD_DB_BACKEND") {
        // A test that puts its settings back as they were gives the name that was stored here, not "memory".
        state.on = String(value) === "memory" || (state.on && value === want);
        target.PHD_DB_BACKEND = state.on ? want : value;
        if (state.on && want === "sqlite" && !target.PHD_SQLITE_FILE) target.PHD_SQLITE_FILE = ":memory:";
        if (state.on && want === "postgres") target.PHD_DATABASE_URL = pgUrl;
      } else {
        target[key] = value;
      }
      selfHost();
      return true;
    },
    get(target, key) {
      if (key === "PHD_PG_SCHEMA" && want === "postgres" && state.on && target.PHD_TEST_DB_BACKEND === want && target.PHD_DB_BACKEND === "postgres") {
        return schemaNow();
      }
      return target[key];
    },
  });
} else if (want) {
  throw new Error(`PHD_TEST_DB_BACKEND="${want}" is not a database the suite can be run on (sqlite, postgres)`);
}
