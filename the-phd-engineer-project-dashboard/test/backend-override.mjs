/*
  Run the whole test suite on another database:  npm run test:sqlite

  >>> WHY: 44 test files open with `process.env.PHD_DB_BACKEND = "memory"` and then drive the app
  through its routes, its MCP server and its libraries. Run again with every one of those on
  SQLite, they become the evidence that the app — not only the two drivers — works on the
  database a self-hosted machine uses. Nothing in `src/` knows about this file.

  How: with PHD_TEST_DB_BACKEND=sqlite set, an assignment of "memory" to PHD_DB_BACKEND is stored
  as "sqlite" instead, with an in-memory file (one per test process; dropped by `resetStores()`,
  exactly as the memory stores are). When a test then asks for hosted mode, the durable-disk
  statement that hosted + sqlite requires is added, and a data folder if the test named none.

  >>> RESTRICTION: it changes ASSIGNMENTS made by the tests, nothing else. A test that sets
  "firestore", or that deletes the variable, gets what it asked for.
  A test file that is ABOUT the choice of database opts out with one line at its top:
  `delete process.env.PHD_TEST_DB_BACKEND;` (test/selfHosted.test.ts does).
*/
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const want = (process.env.PHD_TEST_DB_BACKEND || "").trim();
if (want === "sqlite") {
  const real = process.env;
  const state = { on: false };
  const selfHost = () => {
    if (!state.on || real.PHD_DB_BACKEND !== "sqlite") return;
    const hosted = real.PHD_MODE === "hosted" || (real.PHD_MODE !== "local" && Boolean(real.K_SERVICE));
    if (!hosted) return;
    if (real.PHD_DISK_DURABLE === undefined) real.PHD_DISK_DURABLE = "1";
    if (!real.PHD_DATA_DIR) real.PHD_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "phd-test-sqlite-"));
  };
  process.env = new Proxy(real, {
    set(target, key, value) {
      if (target.PHD_TEST_DB_BACKEND !== "sqlite") { target[key] = value; return true; } // the file opted out
      if (key === "PHD_DB_BACKEND") {
        state.on = String(value) === "memory";
        target.PHD_DB_BACKEND = state.on ? "sqlite" : value;
        if (state.on && !target.PHD_SQLITE_FILE) target.PHD_SQLITE_FILE = ":memory:";
      } else {
        target[key] = value;
      }
      selfHost();
      return true;
    },
  });
} else if (want) {
  throw new Error(`PHD_TEST_DB_BACKEND="${want}" is not a database the suite can be run on (sqlite)`);
}
