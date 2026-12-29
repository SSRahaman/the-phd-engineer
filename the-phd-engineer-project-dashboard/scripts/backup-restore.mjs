#!/usr/bin/env node
/*
  Puts a downloaded backup in the place of everything the dashboard on this computer has (#card1353):

      npm run backup:restore -- ~/Downloads/phd-backup-2026-12-27.tar.gz --credentials ~/Downloads/phd-credentials-2026-12-27.txt

  It writes where the environment says that the dashboard keeps its data (PHD_DB_BACKEND and the others, as the
  dashboard is started with), and the dashboard must not run meanwhile. On a Mac mini `setup.sh --restore-from FILE`
  sees to both. It ends with 0 when the backup is loaded, 1 when it is not, 2 when it was called in a wrong way
  or stopped by the person, and 3 when the new data is there and not whole: files still wait, or a number differs.

  >>> RULE: nothing is written before the whole file was read without a complaint and the person has said yes. Only a
  lock is there from the start, an empty file that goes again: two restores at the same time would mix their data.
  >>> RULE: the passphrase is typed and not shown, or comes on the standard input. Never as an argument: it would stay
  in the history of the shell. What the credentials file holds is counted and never shown.
  The work is in src/lib/backup/restore.ts, the places it writes to in target.ts.
*/
import { createReadStream, openSync, writeSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { ReadStream } from "node:tty";
import { pathToFileURL } from "node:url";
import { looksLocked, unlock } from "../src/lib/backup/locked.ts";
import { FilesWaiting, finishStopped, inspect, restore, setupCodeProblem, signInAfter } from "../src/lib/backup/restore.ts";
import { places } from "../src/lib/backup/target.ts";
import { fmtDateTime, humanBytes, plural } from "../src/lib/fmt.ts";
import { authRequired } from "../src/lib/runtime.ts";
import { askHidden, describe, verdict, wholeText } from "./backup-check.mjs";

const USAGE = `Usage: npm run backup:restore -- THE-BACKUP-FILE [--credentials THE-CREDENTIALS-FILE]

  --credentials FILE       the second file from Settings, Backup: passwords and git sign-ins. You type its passphrase
  --replace                replace what the dashboard has without asking. Needed where nobody can type
  --passphrase-on-stdin    read the passphrase from the standard input, one line
  --ask-on-terminal        ask in the terminal, also when the standard input is not one

Put a name with spaces in quotes.`;
const WORD = "replace";

/** One line from the terminal, or null: Ctrl+C. */
function askWord(question) {
  let from = process.stdin;
  // The Mac's setup hands over the passphrase on the standard input and writes what is said to its log.
  if (!from.isTTY) {
    const terminal = openSync("/dev/tty", "r+");
    writeSync(terminal, question);
    question = "";
    from = new ReadStream(terminal);
  }
  const input = createInterface({ input: from, output: from === process.stdin ? process.stderr : undefined });
  // Without an output readline does not listen for Ctrl+C: the terminal sends it to the process.
  const stop = () => input.close();
  process.once("SIGINT", stop);
  return new Promise((resolve) => {
    input.once("close", () => { process.off("SIGINT", stop); resolve(null); if (from !== process.stdin) from.destroy(); });
    input.question(question, (line) => { resolve(line); input.close(); });
  });
}
async function lineFromStdin() {
  for await (const line of createInterface({ input: process.stdin })) return line;
  return null;
}

function parse(args) {
  const given = { file: null, credentials: null, replace: false, onStdin: false, ask: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--replace") given.replace = true;
    else if (args[i] === "--passphrase-on-stdin") given.onStdin = true;
    else if (args[i] === "--ask-on-terminal") given.ask = true;
    else if (args[i] === "--credentials" && args[i + 1] && !given.credentials) given.credentials = args[++i];
    else if (args[i].startsWith("-") || given.file) return null;
    else given.file = args[i];
  }
  return given.file ? given : null;
}

/** Is there anything that a person would miss? The tables that a dashboard fills when it starts do not count. */
function holds(data, files) {
  const { rows = {}, docs = {} } = data ?? {}, stored = Object.values(files), count = stored.reduce((n, f) => n + f.count, 0);
  const made = Object.entries(rows).some(([table, n]) => n && !["counters", "abbreviations"].includes(table)) || Object.entries(docs).some(([coll, n]) => n && !["settings", "audit", "live", "rateLimits"].includes(coll));
  if (!made && !count) return null;
  return [
    plural(rows.projects ?? 0, "project"), plural(rows.cards ?? 0, "card"), plural(rows.project_docs ?? 0, "documentation page"), plural(docs.claudeSessions ?? 0, "Claude session"),
    plural(docs.users ?? 0, "person", "people"), `${plural(count, "file")} (${humanBytes(stored.reduce((n, f) => n + f.bytes, 0))})`,
  ].join(", ");
}

/** The counts table by table, as wide as the longest name. */
function table(counts) {
  const wide = Math.max(...counts.map((c) => c.what.length)), cell = (v) => String(v.toLocaleString("en")).padStart(15);
  return [`  ${" ".repeat(wide)}${"in the backup".padStart(15)}${"here now".padStart(15)}`, ...counts.map((c) => `  ${c.what.padEnd(wide)}${cell(c.file)}${cell(c.here)}`)].join("\n");
}

/** Did deploy/macmini start this? Its commands have other names. */
const onKit = process.env.PHD_PLATFORM?.trim() === "macmini";

function next({ noOwner, setupCodeFor, noWayIn, noToken, others, inBin }, settings) {
  const at = process.env.PHD_PUBLIC_URL?.trim() || "THE-ADDRESS-OF-THIS-DASHBOARD";
  const some = (list) => `${list.slice(0, 10).join(", ")}${list.length > 10 ? ` and ${list.length - 10} more` : ""}`;
  // >>> deploy/macmini/setup.sh looks for the name of this command, to know whether it has to show the code.
  const code = onKit ? "sudo /opt/phd/bin/phdctl setup-code shows it" : "PHD_SETUP_CODE";
  const signIn = noOwner ? `Open ${at}/setup and type the setup code (${code}). The backup has no owner, so you become the owner now.`
    : setupCodeFor ? `Open ${at} and sign in as ${setupCodeFor.email}. Your password is the setup code now (${code}). Then choose a new one: Access, Password.`
      : `Open ${at} and sign in the way you did before.`;
  const steps = [
    ...(onKit ? [] : ["Start the dashboard."]),
    authRequired() ? signIn : `Open ${at}.`,
    ...(others ? ["Open Access. Everybody who had access on the day of the backup has it again, also people and guests you removed since. Remove them once more."] : []),
    ...(inBin ? ["Open the Bin today if you want something back from it. In the coming night the dashboard deletes for good what has been in there longer than the days under Settings, Files."] : []),
    ...(noWayIn.length ? [`These people cannot sign in yet: ${some(noWayIn)}. Remove and invite them again under Access. Their work stays. Or set up Google or GitHub if they used it.`] : []),
    ...(noToken.length ? [`Add these git sign-ins again under Settings, Git credentials: ${some(noToken)}.`] : []),
    `On each computer that uses phd, run: phd login --url ${at}\n     Then run phd link in the folder of each project. Its file .phd.json still names the old dashboard.`,
    "Open Settings, Cloud. It shows whether everything works.",
  ];
  return `What to do now:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join("\n")}${settings?.length ? `\n\nThe credentials file also has these settings of the old dashboard. They were not changed here:\n${settings.map((s) => `  ${s.name}: ${s.what}`).join("\n")}` : ""}`;
}

export async function main(args, { say = console.log, ask = askWord, askPassphrase = askHidden, typed = Boolean(process.stdin.isTTY) } = {}) {
  const given = parse(args);
  if (!given) { say(USAGE); return 2; }
  for (const file of [given.file, given.credentials]) {
    if (file && !(await stat(file).catch(() => null))?.isFile()) { say(`There is no file ${file}`); return 2; }
  }
  /** Ctrl+C while the file is read or written: what was begun is taken away. Once the new data is in its place it is not listened to. */
  let stopped = false;
  const stop = () => { stopped = true; };
  process.on("SIGINT", stop);
  const { size } = await stat(given.file);
  const read = (doing) => async function* () {
    let done = 0, shown = 0;
    for await (const chunk of createReadStream(given.file)) {
      if (stopped) throw new Error("Stopped. The dashboard has what it had before.");
      done += chunk.length;
      if (process.stderr.isTTY && Date.now() - shown > 500) { shown = Date.now(); process.stderr.write(`\r  ${doing}: ${Math.floor((done / size) * 100)}% `); }
      yield chunk;
    }
    if (shown) process.stderr.write(`\r${" ".repeat(doing.length + 10)}\r`);
  };
  let letOthers = null;
  try {
    const to = places();
    letOthers = await to.database.only();
    const last = await finishStopped(to);
    if (last) {
      say(`The last restore was stopped before its files were in their place. They are there now, so the backup of ${fmtDateTime(last.from.backup.began)} is loaded.${last.keptFiles ? `\nThe files from before are in ${last.keptFiles}.` : ""}\nTo load a backup again, run the command once more.\n\n${next(last.from.signIn)}`);
      return 0;
    }

    let credentials = null;
    if (given.credentials) {
      const text = (part) => wholeText(createReadStream(given.credentials, part));
      // Its beginning first: with the two names in the wrong order this is the backup, which can be too large to be one text.
      if (!looksLocked(await text({ end: 99 }))) { say(`${path.basename(given.credentials)} is not a credentials file. Its name begins with phd-credentials.`); return 2; }
      const passphrase = await (given.onStdin ? lineFromStdin() : askPassphrase("Passphrase of the credentials file (it is not shown): "));
      if (passphrase === null) { say("Stopped. Nothing was changed."); return 2; }
      credentials = await unlock(await text(), passphrase);
    }

    say(`Reading ${path.basename(given.file)} (${humanBytes(size)}) to its last byte. A large backup takes some minutes. Nothing is changed yet.\n`);
    const inspected = await inspect(read("read"), to);
    say(`This backup is complete.\n\n${describe(inspected.contents)}`);
    if (credentials) say(`  And    ${plural(credentials.gitSignIns.length, "git sign-in")} and ${plural(credentials.passwords.length, "password")}, from the credentials file of ${fmtDateTime(credentials.made)}`);
    const signIn = signInAfter(inspected, credentials), problem = signIn.setupCodeFor && setupCodeProblem();
    if (problem) { say(`\n${problem}`); return 1; }

    say(`\nIt goes into\n\n  ${to.database.name}\n  ${to.files.name}`);
    const has = holds(await to.database.look(), await to.files.counts());
    if (has) {
      say(`\nThis dashboard has: ${has}.\nThe backup takes the place of all of it. Nothing is merged. What is there now is kept beside it.`);
      if (!given.replace) {
        if (!given.ask && (!typed || given.onStdin)) { say(`\nNothing was changed. Add --replace${onKit ? "-data" : ""} to say yes without typing.`); return 2; }
        const answer = await ask(`\nType the word ${WORD} to go on: `);
        if (answer?.trim().toLowerCase() !== WORD) { say("Stopped. Nothing was changed."); return 2; }
      }
    } else say("\nThis dashboard is empty.");

    say("\nWriting. The dashboard keeps what it has until all of it is written.");
    const { counts, uncounted, keptData, keptFiles } = await restore(read("written"), to, inspected, credentials);
    const wrong = counts.filter((c) => c.file !== c.here), kept = [keptData, keptFiles].filter(Boolean);
    say(uncounted ? `\nThe backup is loaded. It could not be counted once more: ${uncounted}\n` : `\nThe backup is loaded.\n\n${table(counts)}\n`);
    if (!uncounted) say(wrong.length ? `NOT the same: ${wrong.map((c) => c.what).join(", ")}. Do not use this dashboard yet. Run the command again.\n` : "Everything that is in the backup is here.\n");
    if (kept.length) say(`What was here before is in\n${kept.map((k) => `  ${k}`).join("\n")}\nDelete it when you are sure that you do not need it.\n`);
    // On the Mac's kit setup.sh has already asked about the settings it has a place for.
    if (!wrong.length) say(next(signIn, onKit ? null : credentials?.settings));
    return wrong.length ? 3 : 0;
  } catch (e) {
    if (e instanceof FilesWaiting) { say(`The data is loaded, but not all files are in their place yet: ${e.message}\nRun the same command again. It goes on from here.`); return 3; }
    if (verdict(e)) say(`${verdict(e)}${e.message}\nNothing was changed. Download it again.`);
    else say(`${e.message}${/(Nothing was changed|changed nothing|had before)\.$/.test(e.message) ? "" : "\nNothing was changed."}`);
    return 1;
  } finally { process.off("SIGINT", stop); await letOthers?.(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
