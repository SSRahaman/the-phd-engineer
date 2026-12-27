// deploy/macmini/lib/credentials.mjs: what setup.sh needs out of the credentials file of a backup (#card1353).
//
//   node --import ./test/resolve-ts.mjs deploy/macmini/lib/credentials.mjs FILE         what it holds, one thing a line
//   node --import ./test/resolve-ts.mjs deploy/macmini/lib/credentials.mjs FILE NAME    the value of one setting
//
// It runs in the clone as the person who downloaded the file. The passphrase is one line on the standard input.
//
// >>> RESTRICTION: the first form prints no secret, only that there is one. The second is for a pipe into
// `phdctl secret-set`, never for a terminal or a log.
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { looksLocked, unlock } from "../../../src/lib/backup/locked.ts";
import { fmtDateTime, plural } from "../../../src/lib/fmt.ts";

/** Printed as they are: they stand in the addresses of the sign-in pages, or are the person's own list. */
const OPEN_VALUES = ["GOOGLE_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_ID", "PHD_ALLOWED_EMAILS"];

const [file, name] = process.argv.slice(2);
try {
  const text = await readFile(file, "utf8");
  if (!looksLocked(text)) throw new Error("This is not a credentials file. Its name begins with phd-credentials.");
  let passphrase = "";
  for await (const line of createInterface({ input: process.stdin })) { passphrase = line; break; }
  const { made, dashboard, gitSignIns, passwords, settings } = await unlock(text, passphrase);
  if (name) {
    const setting = settings.find((s) => s.name === name);
    if (!setting) throw new Error(`The credentials file has no ${name}.`);
    process.stdout.write(`${setting.value}\n`);
  } else {
    console.log(`holds\t${plural(gitSignIns.length, "git sign-in")} and ${plural(passwords.length, "password")}, made ${fmtDateTime(made)} by ${dashboard}`);
    for (const s of settings) console.log(`setting\t${s.name}\t${OPEN_VALUES.includes(s.name) ? s.value.replace(/\s/g, "") : ""}`);
  }
  process.exit(0);
} catch (e) {
  console.error(`  ${e.message[0].toUpperCase()}${e.message.slice(1)}`);
  process.exit(1);
}
