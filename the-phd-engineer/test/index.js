/**
 * `node --test test/` — the entry point for Node 22+.
 *
 * Node 18/20 treat a directory argument as "run every test file under it". Node 22+ treats it as
 * a module to load, i.e. this file. So this imports every `*.test.mjs` — but ONLY when it was
 * itself the thing asked for; on Node 18/20 (where it is merely one more file the runner picks
 * up) it does nothing, so no test runs twice.
 */
const { readdirSync, realpathSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
if (real(process.argv[1] || "") === real(__dirname)) {
  (async () => {
    for (const f of readdirSync(__dirname).filter((n) => n.endsWith(".test.mjs")).sort()) {
      await import(pathToFileURL(path.join(__dirname, f)).href);
    }
  })();
}
