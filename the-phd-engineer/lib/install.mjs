/**
 * `phd setup` — the three things that wire this package into Claude Code on a machine:
 *   1. the skill itself, copied to `~/.claude/skills/the-phd-engineer` (so Claude loads SKILL.md,
 *      and so the hooks have a STABLE path to call that survives an npm cache clean);
 *   2. the hooks, merged into `~/.claude/settings.json` (lib/settings.mjs);
 *   3. the MCP server registration with the `claude` CLI.
 *
 * >>> RESTRICTION (the token and `claude mcp add`): a command line is visible to every local user
 * through `ps`. So the HTTP registration is handed to `claude mcp add-json … -` as JSON on STDIN —
 * the token is never an argument. If that cannot be done (no `claude` on PATH, or Claude Code
 * refuses stdin because the command runs INSIDE a session), the manual step is printed WITHOUT the
 * token, and the stdio form — which needs no token at all — is offered first.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readJsonFile } from "./config.mjs";
import { Fail } from "./log.mjs";
import { claudeJsonFile, installedSkillDir, PACKAGE_ROOT } from "./paths.mjs";
import { loadManifest, topLevelEntries, transferTaken } from "./skillsManifest.mjs";

/* Not part of the installed skill: version control, dependencies, the test-suite, editor droppings. */
const SKIP = new Set([".git", "node_modules", "test", ".DS_Store", ".next", "coverage"]);

/**
 * What makes Claude Code load a skills folder as a plugin, with its hooks and MCP server. Connect's
 * "only the skill" command leaves these out (the dashboard's src/lib/agentInstall.ts names the same three).
 */
const PLUGIN_FILES = [".claude-plugin", ".mcp.json", "hooks"];

/**
 * → how many files were written. `leave`: names not copied at the top level.
 * >>> RESTRICTION: a link found at the destination is the owner's arrangement (GNU stow makes such
 * folders). Writing through it would change a file somewhere else, so it is left alone and added to `links`.
 */
function copyTree(from, to, { leave = [], links = [] } = {}) {
  let copied = 0;
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith("._") || leave.includes(e.name)) continue;
    const s = path.join(from, e.name), d = path.join(to, e.name);
    if ((e.isDirectory() || e.isFile()) && kindOf(d) === "link") { links.push(d); continue; }
    if (e.isDirectory()) { copied += copyTree(s, d, { links }); continue; }
    if (!e.isFile()) continue;
    // unchanged files are skipped, so re-running setup after an upgrade copies only what moved
    try { const a = statSync(s), b = statSync(d); if (a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 2) continue; } catch { /* not there yet */ }
    copyFileSync(s, d);
    copied++;
  }
  return copied;
}

/** What is at this path, WITHOUT following a link. */
const kindOf = (p) => { try { const st = lstatSync(p); return st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other"; } catch { return null; } };

/**
 * After the copy: take out the old copy of each skill this package took over from a mirrored family.
 * → the folders removed, as `family/name`.
 *
 * >>> WHY: the copy only adds and overwrites. After an upgrade the installed copy would keep
 * `programming/nextjs` next to the new `stacks/nextjs`; the catalogue would list the skill twice
 * and Claude could read the stale one first.
 *
 * >>> RESTRICTION: this is the one place setup deletes inside the installed copy, so it is narrow.
 * Only `<dest>/<from>/<name>`, both parts from the manifest (which holds them to the naming rule).
 * Only once the replacement is installed (`transferTaken`), so a transfer that is listed before its
 * guide is written removes nothing. And never through a link: if `<dest>`, the family folder or the
 * old copy is a link, that is the owner's arrangement and it is left alone.
 */
function removeTransferred(dest, manifest) {
  const removed = [];
  if (kindOf(dest) !== "dir") return removed;
  for (const t of manifest.transferred) {
    if (!transferTaken(dest, manifest, t.from, t.name)) continue;
    const family = path.join(dest, t.from);   // a mirrored family's folder is named after the family
    const old = path.join(family, t.name);
    if (kindOf(family) !== "dir" || kindOf(old) !== "dir") continue;
    rmSync(old, { recursive: true, force: true });
    removed.push(`${t.from}/${t.name}`);
  }
  return removed;
}

/**
 * Copy this package to the skills folder. → `{ dest, copied, inPlace, removed, links }`
 * @param {{ root?: string, manifest?: object, plugin?: boolean }} [opts] `root`: the package tree to
 *   copy (tests hand in a made-up one). `manifest`: that tree's own, unless handed in. `plugin`:
 *   false leaves out what would add hooks and the MCP server to a copy that is only the skill.
 */
export function installSkill(env, { root = PACKAGE_ROOT, manifest, plugin = true } = {}) {
  const dest = installedSkillDir(env);
  const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
  if (real(dest) === real(root)) return { dest, copied: 0, inPlace: true, removed: [], links: [] };   // already running from there (a git clone into skills/)
  const links = [];
  const copied = copyTree(root, dest, { leave: plugin ? [] : PLUGIN_FILES, links });
  let removed = [];
  // a manifest that cannot be read must not undo an install that has just succeeded: nothing is removed
  try { removed = removeTransferred(dest, manifest ?? loadManifest(root)); } catch (e) { if (!(e instanceof Fail)) throw e; }
  return { dest, copied, inPlace: false, removed, links };
}

/**
 * The skill copy Claude Code uses on this computer, whose hooks also run from it.
 * → `{ dest, version, link, plugin }`, or null when there is none. `version` is null when the copy does
 * not say. `link` is the folder a linked copy leads to: the owner's arrangement, which an update leaves
 * alone. `plugin` is false for a copy made by Connect's "only the skill" command.
 */
export function installedSkill(env) {
  const dest = installedSkillDir(env);
  if (!existsSync(path.join(dest, "SKILL.md"))) return null;
  return { dest, version: packageVersion(dest), link: kindOf(dest) === "link" ? realpathSync(dest) : null, plugin: existsSync(path.join(dest, ".claude-plugin")) };
}

/** The version a copy of this package says it is, or null when it does not say. */
function packageVersion(dir) {
  try { const { version } = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")); return typeof version === "string" ? version : null; } catch { return null; }
}

/** The version of the copy a `bin/cli.mjs` belongs to: what the hooks of this computer really run. */
export const versionOfCli = (cli) => packageVersion(path.dirname(path.dirname(cli)));

/** Is release `a` older than release `b`? Only the numbers count (`0.4.0-rc.1` is 0.4.0). One that is missing or unreadable is older. */
export function olderVersion(a, b) {
  const parts = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v ?? ""); return m ? m.slice(1).map(Number) : [-1, 0, 0]; };
  const x = parts(a), y = parts(b);
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] < y[i];
}

const BUNDLED_MARK = ".phd-bundled";

/**
 * Install each bundled skill as `~/.claude/skills/<name>`. → `[{ name, action }]`,
 * action ∈ installed | refreshed | kept-yours | missing | absent (`onlyPresent`, and it is not there).
 *
 * Which skills: the `installTopLevel` entries of `skills.manifest.json` for the families asked for
 * (the design skills, unless told otherwise). The list lives in the manifest so that this file, the
 * sync script and the tests cannot disagree about which folders are the package's own.
 * @param {{ root?: string, families?: string[], manifest?: object }} [opts] `root`: the package
 *   tree to copy from. `manifest`: this package's own, unless a test hands one in.
 *   `onlyPresent`: refresh what setup put there before and add nothing (an update).
 *
 * >>> WHY top-level copies: Claude Code discovers a skill only at `skills/<name>/SKILL.md`. Inside
 * `skills/the-phd-engineer/design/` the router can point at them, but Claude cannot invoke them
 * by name. The user asked for UI/UX Pro Max to be there by default, so setup puts them where
 * Claude looks.
 *
 * >>> RULE (never overwrite the user's own skill): a folder of that name without our marker file
 * was installed by the user (perhaps a newer upstream version) and is left alone. A folder WITH
 * the marker is ours, and a refresh replaces it whole so a file removed upstream goes too. A
 * symbolic link in place of the folder is the user's arrangement and is left alone as well.
 *
 * >>> An update (`onlyPresent`) writes over the folder without emptying it first. It runs with every
 * command from Connect, where nobody expects a note they added to a skill folder to disappear.
 */
export function installBundledSkills(env, { root = PACKAGE_ROOT, families = ["design"], manifest = loadManifest(PACKAGE_ROOT), onlyPresent = false } = {}) {
  const skills = path.dirname(installedSkillDir(env));
  const out = [];
  for (const { dir, name } of topLevelEntries(manifest, families)) {
    const from = path.join(root, dir, name);
    if (!existsSync(path.join(from, "SKILL.md"))) { out.push({ name, action: "missing" }); continue; }
    const dest = path.join(skills, name);
    let st = null;
    try { st = lstatSync(dest); } catch { /* not there */ }
    if (!st && onlyPresent) { out.push({ name, action: "absent" }); continue; }
    if (st) {
      const mark = path.join(dest, BUNDLED_MARK);
      let ours = false;
      try { ours = st.isDirectory() && lstatSync(mark).isFile(); } catch { /* no marker */ }
      if (!ours) { out.push({ name, action: "kept-yours" }); continue; }
      if (!onlyPresent) rmSync(dest, { recursive: true, force: true });
    }
    copyTree(from, dest);
    writeFileSync(path.join(dest, BUNDLED_MARK), `Installed by \`phd setup\` from the-phd-engineer/${dir}/. Delete this file to keep your own changes here: setup then leaves the folder alone.\n`);
    out.push({ name, action: st ? "refreshed" : "installed" });
  }
  return out;
}

export function findOnPath(name, env = process.env) {
  const exts = process.platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];
  for (const dir of String(env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) { const f = path.join(dir, name + ext); try { if (statSync(f).isFile()) return f; } catch { /* next */ } }
  }
  return null;
}

/** What `claude mcp add-json` is given. `stdio` keeps the token out of Claude Code's config entirely. */
export function mcpServerConfig({ cfg, cli, stdio }) {
  if (stdio) return { type: "stdio", command: process.execPath, args: [cli, "mcp"] };
  return { type: "http", url: `${cfg.url}/api/mcp`, headers: { Authorization: `Bearer ${cfg.token}` } };
}

/** The steps to print when the registration could not be done for the user. NEVER contains the token. */
export function manualMcpSteps({ cfg, cli }) {
  return [
    `claude mcp add --scope user phd -- ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} mcp`,
    `   (recommended: the stdio proxy reads this machine's token from its own config file — nothing to paste)`,
    `or, to connect Claude Code straight to the dashboard over HTTP:`,
    `claude mcp add --scope user --transport http phd ${cfg.url || "https://<your dashboard>"}/api/mcp --header "Authorization: Bearer <token>"`,
    `   (<token>: create one in the dashboard under Access — phd never prints the one it holds)`,
  ];
}

export function mcpRegistered(env) {
  const server = readJsonFile(claudeJsonFile(env))?.mcpServers?.phd;
  return server && typeof server === "object" ? { type: server.type ?? (server.command ? "stdio" : "http"), url: server.url ?? null } : null;
}

/**
 * Register the `phd` MCP server at user scope. → `{ ok, how, reason? }`
 * The JSON (which holds the token in the HTTP form) goes to the child's STDIN; its output is not echoed.
 */
export function registerMcp({ env, cfg, cli, stdio = false }) {
  const claude = findOnPath("claude", env);
  if (!claude) return { ok: false, reason: "the `claude` command is not on PATH" };
  const run = (args, input) => spawnSync(claude, args, { env, input, encoding: "utf8", timeout: 60_000, windowsHide: true, shell: process.platform === "win32" });
  run(["mcp", "remove", "phd", "-s", "user"]);                       // replace, do not duplicate; failing is fine
  const r = run(["mcp", "add-json", "-s", "user", "phd", "-"], JSON.stringify(mcpServerConfig({ cfg, cli, stdio })));
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const now = mcpRegistered(env);
  // believe the result, not the exit code: the entry must be there AND be the one just asked for
  if (r.status === 0 && now && (stdio ? now.type === "stdio" : now.url === `${cfg.url}/api/mcp`)) return { ok: true, how: stdio ? "stdio" : "http" };
  const inside = /refused inside a Claude Code session/i.test(out);
  return { ok: false, reason: inside ? "Claude Code does not accept this from inside a session — run `phd setup` in a normal terminal" : r.error ? `could not run claude (${r.error.code ?? "error"})` : "`claude mcp add-json` did not register the server" };
}

export function unregisterMcp({ env }) {
  const claude = findOnPath("claude", env);
  if (!claude || !mcpRegistered(env)) return false;
  return spawnSync(claude, ["mcp", "remove", "phd", "-s", "user"], { env, encoding: "utf8", timeout: 60_000, windowsHide: true, shell: process.platform === "win32" }).status === 0;
}
