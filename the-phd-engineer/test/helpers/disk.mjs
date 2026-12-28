/**
 * Loaded into the CLI before anything else (`NODE_OPTIONS=--import`), for a test about a slow disk. `PHD_DISK` is JSON:
 * `{ at, log }` writes into the file `log` how often phd stopped to ask the disk about something below `at` (`asked`), how often it asked
 * and went on meanwhile (`looked`), and how often it read each `.phd.json` there. `{ slow, ms }` lets each question of the first kind about
 * something below `slow` take so long. Nothing else goes on in phd meanwhile.
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

const { at = "", log, slow, ms } = JSON.parse(process.env.PHD_DISK ?? "{}"), cell = new Int32Array(new SharedArrayBuffer(4)), read = {};
let asked = 0, looked = 0;
const below = (p, dir) => typeof p === "string" && !!dir && path.resolve(p).startsWith(dir);
for (const name of ["accessSync", "existsSync", "lstatSync", "openSync", "readFileSync", "readdirSync", "realpathSync", "statSync"]) {
  const real = fs[name];
  fs[name] = Object.assign(function (p, ...rest) {
    if (below(p, at)) { asked++; if (name === "openSync" && p.endsWith(".phd.json")) read[p] = (read[p] ?? 0) + 1; }
    if (below(p, slow)) Atomics.wait(cell, 0, 0, ms);
    return real.call(this, p, ...rest);
  }, real);
}
for (const name of ["access", "lstat", "open", "readFile", "readdir", "realpath", "stat"]) {
  const real = fs.promises[name];
  fs.promises[name] = function (p, ...rest) { if (below(p, at)) looked++; return real.call(this, p, ...rest); };
}
syncBuiltinESMExports();
if (log) process.on("exit", () => fs.appendFileSync(log, `${JSON.stringify({ command: process.argv.slice(2).join(" "), asked, looked, read })}\n`));
