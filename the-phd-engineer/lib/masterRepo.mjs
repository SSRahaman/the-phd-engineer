/**
 * The Git repository of a master folder or a bench (`phd link --all`): what it leaves out, and `git init`.
 *
 * >>> RESTRICTION: `git init` is the only Git command here that writes. lib/git.mjs reads, and stays that way.
 *
 * >>> RULE: the files stand complete on the disk BEFORE `git init`. A run can be cut off at any moment, and the next
 * thing somebody types may be `git add -A`. `sites/common_site_config.json` and `sites/<site>/site_config.json` of a bench hold the
 * passwords of its databases, and a service without a repository of its own can hold an `.env`.
 *
 * >>> RULE (#card1656): the repository of a bench names what it lets in, never what it leaves out. The list of page 13 named five folders,
 * and `bench drop-site` puts a removed site into a sixth, with its password and a copy of its database.
 *
 * >>> RULE: a file that is there is only added to, at its end. What a person wrote in it stays, byte for byte.
 *
 * >>> WHY `.ignore` beside `.gitignore`: the search of Claude Code and of VS Code (ripgrep) leaves out what `.gitignore`
 * leaves out. Without it, Claude started in the master folder finds not one line of the services it is there for.
 * Ripgrep reads `.ignore` first, Git does not know it, and the `.gitignore` inside each service still counts.
 */
import { execFile } from "node:child_process";
import { appendFileSync, statSync } from "node:fs";
import path from "node:path";
import { gitEnv, leftOutAmong, repoRoot, SAFE_CONFIG, submodulesAmong, trackedBelow } from "./git.mjs";
import { Fail, printable } from "./log.mjs";
import { fileState, readOwnFile, whyNot } from "./safeFiles.mjs";

/** Are these two paths one folder on the disk? A Mac opens one folder under names that differ in capital letters. */
export function sameFolder(a, b) {
  try { const [x, y] = [statSync(a), statSync(b)]; return x.dev === y.dev && x.ino === y.ino; } catch { return false; }
}

/** One folder as a line of `.gitignore`. A name can hold the signs that mean something there; a line break it cannot say, and "?" stands for any sign. */
const line = (rel) => `/${rel.replace(/[\\*?[]/g, "\\$&").replace(/[\r\n]/g, "?")}/`;
/** Git on a Mac compares names with composed letters, ripgrep with the letters on the disk. */
const forGit = (rel) => line(process.platform === "darwin" ? rel.normalize("NFC") : rel);

/** The files lib/codemap/engine/secrets.mjs never opens (`isNeverRead`), and what programs make by themselves. A test compares the two lists. */
const PRIVATE = `
# Passwords and keys
.env
.env.*
!.env.example
!.env.sample
!.env.template
*.pem
*.key
*.p12
*.pfx
*.keystore
*.jks
id_rsa*
id_dsa*
id_ecdsa*
id_ed25519*
credentials*.json
service-account*.json
google-services.json
GoogleService-Info.plist
*.secret
secrets.json
secrets.yaml
secrets.yml
secrets.toml
secrets.env
secrets.ini
secrets.cfg
secrets.conf
secrets.properties
secrets.plist
secrets.xml
secrets.txt
.npmrc
.pypirc
.netrc
.git-credentials
.pgpass
.htpasswd
*.tfstate
*.tfvars
site_config.json
common_site_config.json

# Made by programs
node_modules/
.DS_Store
`;

/** What phd itself writes into the top folder of a bench, and nothing else. `.claude/settings*.json` can hold keys, so it is not in the list. */
const BENCH_TITLE = "# Written by phd link --all.";
const BENCH = `${BENCH_TITLE}
# Everything in this bench is left out, because the folder sites holds the passwords of its databases.
# Only the files of PhD Engineer are kept. Each app has a Git repository of its own.
/*
!/.gitignore
!/.ignore
!/.phd.json
!/.phd/
/.phd/*
!/.phd/SOP.md
!/CLAUDE.md
!/.claude/
/.claude/*
!/.claude/CLAUDE.md
!/.claude/memory/
!/.claude/skills/
!/phd documentation/
${PRIVATE}`;

const OWN_REPOSITORIES = "# Added by phd link --all: these folders have Git repositories of their own, or get them later.";
const SEARCH = "# Added by phd link --all: Git leaves these folders out, and a search from this folder still finds them.";

/** The text of a file here that phd may add to, "" when there is none. Never through a link, and never over something it cannot read. */
function textOf(root, name) {
  const file = path.join(root, name), state = fileState(file, root);
  if (state === "absent") return "";
  const text = state === "file" ? readOwnFile(file, root) : null;
  if (text === null) throw new Fail(`${name} ${state === "file" ? "cannot be read" : whyNot(file, root)}, so phd does not write to it`, { fix: `make it a plain file, then run phd link --all again` });
  return text;
}
const linesOf = (text) => new Set(text.split(/\r?\n/));
function add(root, name, before, more) {
  if (!more) return false;
  appendFileSync(path.join(root, name), `${before && !before.endsWith("\n") ? "\n" : ""}${before.trim() ? "\n" : ""}${more}`);
  return true;
}
/** `lines` that `text` does not have, under `title`. Without a title when an earlier run wrote it. */
function missing(text, title, lines) {
  const have = linesOf(text), more = lines.filter((l) => !have.has(l));
  return more.length ? [...(have.has(title) ? [] : [title]), ...more, ""].join("\n") : "";
}

/** The folders of services that Git would take for a part of this repository today. A submodule is a part of it on purpose. */
export async function notLeftOut(root, services) {
  const out = await leftOutAmong(root, services), kept = await submodulesAmong(root, services);
  return out === null ? [] : services.filter((rel) => !out.includes(rel) && !kept.includes(rel));
}

/**
 * Of these folders, the ones a search from `root` does not look into: Git leaves them out, and `.ignore` says nothing about them. So it is
 * in a master folder whose `.gitignore` a person wrote. A line of theirs about a folder counts, whatever it says.
 */
export async function notSearched(root, folders) {
  const file = path.join(root, ".ignore");
  if (!["absent", "file"].includes(fileState(file, root))) return [];
  const have = linesOf(readOwnFile(file, root) ?? "");
  return (await leftOutAmong(root, folders) ?? []).filter((rel) => !["", "!"].some((not) => [line(rel), line(rel).slice(0, -1), line(rel).slice(1), line(rel).slice(1, -1)].some((l) => have.has(not + l))));
}

/**
 * What the repository of a bench must not take. The names are made up: the folder can come later, and then nobody looks.
 * Older versions of Frappe use `archived_sites`, and version 16 makes `flow-server`.
 */
const NEVER = ["sites/common_site_config.json", "sites/x/site_config.json", "archived/sites/x/site_config.json", "archived_sites/x/site_config.json", "flow-server/x"];

/** Would the repository of this bench take one of these? Once our lines are there it is not asked: who opened something below them did it on purpose. */
export async function takesTooMuch(bench) {
  if (linesOf(readOwnFile(path.join(bench, ".gitignore"), bench) ?? "").has(BENCH_TITLE)) return false;
  // one by one: about a path behind a link Git says nothing, and nothing about the others either
  return (await Promise.all(NEVER.map((rel) => leftOutAmong(bench, [rel])))).some((out) => out?.length === 0);
}

/**
 * Leave the services out, or in a bench everything but the files of PhD Engineer. `repository`: there is one already, and only what is
 * missing is added. `search`: folders that Git leaves out already, for `.ignore` alone (`notSearched`).
 * → was anything written?
 */
export async function leaveOut(root, { bench = false, repository = false, folders = [], search = [] }) {
  const now = textOf(root, ".gitignore"), found = textOf(root, ".ignore");      // both are looked at before one is written
  const out = repository && !bench ? await notLeftOut(root, folders) : folders;
  let more;
  if (bench) more = now.includes(BENCH) || (repository && !await takesTooMuch(root)) ? "" : BENCH;
  else more = missing(now, OWN_REPOSITORIES, out.map(forGit)) + (repository || now.includes(PRIVATE) ? "" : PRIVATE);
  // Written first: a run that is cut off between the two still finds the folder in `out` the next time.
  const added = add(root, ".ignore", found, missing(found, SEARCH, [...new Set([...(bench ? ["apps"] : out), ...search])].map((rel) => `!${line(rel)}`)));
  return add(root, ".gitignore", now, more) || added;
}

/** The passwords of a site and the copies of its database, where the site lies and where `bench drop-site` moves it. */
const SECRET = /^(sites\/common_site_config\.json$|(sites|archived\/sites|archived_sites)\/[^/]+\/(site_config\.json$|private\/backups\/))/;

/** Files with passwords that are in the repository of this bench already: `[{ folder, file }]`, one for each folder at its top. No line in `.gitignore` takes them out. */
export async function passwordsInGit(bench) {
  const found = new Map();
  for (const file of await trackedBelow(bench, ["sites", "archived", "archived_sites"])) {
    const folder = file.split("/")[0];
    if (SECRET.test(file) && !found.has(folder)) found.set(folder, { folder, file });
  }
  return [...found.values()];
}

/** With one of these set, as inside a Git hook, `git init` would make or change ANOTHER repository. */
const ELSEWHERE = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"];
const run = (cwd, args) => new Promise((resolve) => {
  const env = Object.fromEntries(Object.entries(gitEnv()).filter(([k]) => !ELSEWHERE.includes(k)));
  execFile("git", [...SAFE_CONFIG, ...args], { cwd, env, timeout: 15_000, windowsHide: true }, (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout).trim(), why: String(stderr).trim() || error?.message }));
});

/** `git init` in this folder. Nothing is committed: that is for the person. → its path as Git writes it */
export async function makeRepository(root) {
  // "main" only for somebody who has not said what a first branch is called
  const named = (await run(root, ["config", "--get", "init.defaultBranch"])).out;
  const made = await run(root, [...(named ? [] : ["-c", "init.defaultBranch=main"]), "init", "-q"]);
  const top = made.ok ? await repoRoot(root) : null;
  if (!top || !sameFolder(top, root)) throw new Fail(`Git could not make a repository in this folder${made.why ? `: ${printable(made.why).slice(0, 200)}` : ""}`, { fix: "run git init here, then phd link --all again" });
  return top;
}
