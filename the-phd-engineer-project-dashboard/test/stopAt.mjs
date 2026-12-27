import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync, StatementSync } from "node:sqlite";

/*
  Ends its process, as a power cut does, just before the change of the disk whose number is in STOP_AT
  (test/backupRestoreKill.test.ts). With STOP_AT=0 the process runs to its end and says how many there were.
  A change is whatever a restore uses for one: a file or a folder made, moved or removed, and a statement that
  SQLite carries out. With PostgreSQL it is every statement that is sent.
*/
const at = Number(process.env.STOP_AT), done = [];
const step = (what) => { done.push(what); if (done.length === at) process.kill(process.pid, "SIGKILL"); };
function watch(owner, name, say = () => name) {
  const real = owner[name];
  owner[name] = function (...args) { step(say(args)); return real.apply(this, args); };
}
for (const name of ["mkdir", "mkdtemp", "rename", "link", "copyFile", "rm", "rmdir", "unlink", "writeFile"]) watch(fsp, name);
watch(fs, "createWriteStream");
syncBuiltinESMExports();
watch(DatabaseSync.prototype, "exec", ([sql]) => sql.trim().slice(0, 40));
watch(StatementSync.prototype, "run");
if (process.env.PHD_DB_BACKEND === "postgres") watch((await import("pg")).default.Client.prototype, "query", ([q]) => String(q?.text ?? q).trim().split('"')[0].slice(0, 40));   // without the name of the table
process.on("exit", () => { if (!at) fs.writeFileSync(process.env.STOP_SAYS, JSON.stringify(done)); });
