#!/usr/bin/env node
/*
  Says whether a downloaded backup is whole, or whether a credentials file opens (#card1351, #card1352):

      npm run backup:check -- ~/Downloads/phd-backup-2026-12-27.tar.gz

  It ends with 0 when the file is good, 1 when it is not, and 2 when it was called in a wrong way.
  It needs Node and this folder: no installed package, no dashboard, no network. It writes nothing.

  >>> RULE: the passphrase is typed in the terminal and is not shown. As an argument it would stay in the
  history of the shell, where every program of this person can read it.
  >>> RULE: a credentials file is counted, never shown.
  >>> The restore reads both files with the same code. Its rules are in src/lib/backup/README.md.
*/
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { checkBackup } from "../src/lib/backup/check.ts";
import { looksLocked, unlock } from "../src/lib/backup/locked.ts";
import { BackupError } from "../src/lib/backup/tar.ts";
import { fmtDateTime, humanBytes, plural } from "../src/lib/fmt.ts";

const USAGE = "Usage: npm run backup:check -- THE-DOWNLOADED-FILE\n\nIt takes a backup (phd-backup-….tar.gz) or a credentials file (phd-credentials-….txt). Put a name with spaces in quotes.";

/** What a whole backup holds, in the words of the dashboard. The restore shows it before it asks to go on. */
export function describe({ began, ended, dashboard, rows, docs, files, missing, leftOut }) {
  const stored = Object.values(files), sum = (key) => stored.reduce((n, f) => n + f[key], 0);
  const from = fmtDateTime(began), to = fmtDateTime(ended), sameDay = from.slice(0, -5) === to.slice(0, -5);
  const some = (list) => `${list.slice(0, 10).join("\n    ")}${list.length > 10 ? `\n    and ${list.length - 10} more` : ""}`;
  return [
    `  Made   ${from}${from === to ? "" : ` to ${sameDay ? to.slice(-5) : to}`}, from ${dashboard}`,
    `  Holds  ${[
      plural(rows.projects ?? 0, "project"), plural(rows.cards ?? 0, "card"), plural(rows.project_docs ?? 0, "documentation page"),
      plural(docs.claudeSessions ?? 0, "Claude session"), plural(docs.skills ?? 0, "skill"), plural(docs.users ?? 0, "person", "people"),
    ].join(", ")}`,
    `  Files  ${sum("count").toLocaleString("en")} (${humanBytes(sum("bytes"))})`,
    ...(missing.length ? [`\n  Deleted while the backup was made, so not in it:\n    ${some(missing)}`] : []),
    ...(leftOut.length ? [`\n  Also not in it:\n    ${some(leftOut.map(({ what, why }) => `${what}: ${why}`))}`] : []),
  ].join("\n");
}

/** One line from the terminal that is not shown, or null: Ctrl+C, or no terminal. */
export async function askHidden(question) {
  if (!process.stdin.isTTY) { console.log("The passphrase has to be typed. Run this command in a terminal window."); return null; }
  // readline prints what is typed to its output. This one prints nothing. >>> RULE: it comes before the question:
  // it also stops the terminal from showing the letters, and a pasted passphrase arrives at once.
  const input = createInterface({ input: process.stdin, output: new Writable({ write: (_text, _encoding, done) => done() }), terminal: true, historySize: 0 });
  process.stderr.write(question);
  return new Promise((resolve) => {
    input.once("line", (line) => { resolve(line); input.close(); });
    input.once("close", () => { process.stderr.write("\n"); resolve(null); });
  });
}

/** What is wrong with the file itself, or undefined: a passphrase that does not fit says nothing about the file. */
export const verdict = (e) => (e instanceof BackupError ? { cut: "This backup is NOT complete. ", damaged: "This file is DAMAGED. " }[e.kind] : undefined);

export async function wholeText(chunks) {
  const all = [];
  for await (const chunk of chunks) all.push(chunk);
  return Buffer.concat(all).toString("utf8");
}

export async function main(args, { say = console.log, ask = askHidden, open = createReadStream } = {}) {
  const [file] = args;
  if (args.length !== 1 || file.startsWith("-")) { say(USAGE); return 2; }
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    say(info ? "This is a folder. Check the file that was downloaded, not the folder it was unpacked to." : `There is no file ${file}`);
    return 2;
  }
  try {
    if (looksLocked(await wholeText(open(file, { end: 99 })))) {
      const passphrase = await ask("Passphrase of this credentials file (it is not shown): ");
      if (passphrase === null) { say("Stopped."); return 2; }
      const { made, dashboard, gitSignIns, passwords, settings, unreadable } = await unlock(await wholeText(open(file)), passphrase);
      say(`This credentials file is whole, and the passphrase opens it.\n\n  Made   ${fmtDateTime(made)}, from ${dashboard}\n  Holds  ${plural(gitSignIns.length, "git sign-in")}, ${plural(passwords.length, "password")}, ${plural(settings.length, "setting")}`);
      if (unreadable.length) say(`\n  Not in it, because the dashboard itself could not open them any more: ${unreadable.join(", ")}`);
      return 0;
    }
    say(`Reading ${path.basename(file)} (${humanBytes(info.size)}). A large backup takes some minutes.\n`);
    say(`This backup is complete.\n\n${describe(await checkBackup(open(file)))}`);
    return 0;
  } catch (e) {
    if (!(e instanceof BackupError)) { say(`The file could not be read: ${e.message}`); return 1; }
    say(verdict(e) ? `${verdict(e)}${e.message}\nDo not rely on it. Download it again.` : e.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
