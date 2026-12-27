/**
 * The agent's hooks in Claude Code's user settings (`~/.claude/settings.json`).
 *
 * >>> RESTRICTION: that file is the USER'S. The agent owns only the hook entries it wrote, and it
 * recognises them by a marker ARGUMENT in the command itself (`--phd-managed`) — not by an extra
 * JSON key, which a settings schema may reject, and not by position, which changes when the user
 * edits the file. So:
 *   · install is idempotent — running it twice leaves one entry per event, updated in place;
 *   · `--remove` deletes exactly the marked entries, plus a group / event list / `hooks` object
 *     only when removing them left it EMPTY. Every other hook, matcher and setting is untouched;
 *   · the file is backed up once (`settings.json.phd-backup`) before the first change;
 *   · a settings file that is not valid JSON is never overwritten — the user is told instead;
 *   · a settings file that is a symbolic link (GNU stow, chezmoi or another dotfiles setup) is read
 *     and rewritten at the file it points to, so the link stays a link and the dotfiles repository
 *     sees an ordinary edit. A repository cannot plant this file, so the link is the person's own.
 *     It is followed only to a regular file inside their home folder (or Claude Code's folder):
 *     anything else — a link out of the home folder, a dangling link, a folder — is refused with a
 *     sentence that says what it is (lib/safeFiles.mjs, `ownFile`).
 *   · a settings file that is a FIFO, a socket or a device is never opened for reading in a way
 *     that waits: `phd doctor` and every unmarked hook (bin/cli.mjs) read this file, and a read that
 *     blocks would hang them (`readRegular`).
 */
import { copyFileSync, existsSync, lstatSync, statSync } from "node:fs";
import { writeJsonFile } from "./config.mjs";
import { Fail } from "./log.mjs";
import { claudeDir, claudeSettingsFile, home } from "./paths.mjs";
import { ownFile, readRegular } from "./safeFiles.mjs";

export const MARK = "--phd-managed";
/**
 * SessionStart has NO matcher on purpose: it must fire for startup, resume, clear AND compact —
 * the brief has to come back after a compaction, which is exactly when the SOP gets forgotten.
 * PostToolUse has no matcher either: the upload during a turn does not depend on WHICH tool ran.
 * PreToolUse has one, and a filter: see `ONLY`.
 * The order is the one of a turn, and the one `phd setup` and `phd doctor` print.
 *
 * >>> RULE: hooks/hooks.json (the plugin's copy) names the same events — test/setup.test.mjs
 * compares the two, so an event added here and forgotten there fails a test.
 */
export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PreCompact", "Stop", "SessionEnd"];
/**
 * The word before a push (lib/gitAccount.mjs). Claude waits for this hook, so it starts for a push and not for every command.
 * >>> WHY the pattern is wider than `git push *`: that one misses `git -C apps/sales_app push`, and `if` takes one rule. So a
 * commit message with the word "push" starts the hook too, which then leaves at once.
 * >>> RULE: the hook itself decides what a push is (lib/pushCommand.mjs), never this pattern. Claude Code knows `if` since
 * 2.1.85, and it starts the hook also when it cannot tell what a command does.
 */
const ONLY = { PreToolUse: { matcher: "Bash", if: "Bash(git *push*)" } };
/** Seconds Claude Code waits before giving up on the hook. The agent's own budget (~4 s) is far inside it. */
const TIMEOUT_S = 10;

const quote = (s) => `"${String(s).replace(/(["\\$`])/g, "\\$1")}"`;
export const hookCommand = (event, { node = process.execPath, cli }) => `${quote(node)} ${quote(cli)} hook ${event} ${MARK}`;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const managed = (h) => isObj(h) && ((typeof h.command === "string" && h.command.includes(MARK)) || (Array.isArray(h.args) && h.args.includes(MARK)));

/** Remove every managed entry. Mutates and returns `{ settings, removed }`. */
export function removeHooks(settings) {
  let removed = 0;
  if (!isObj(settings?.hooks)) return { settings, removed };
  for (const event of Object.keys(settings.hooks)) {
    const groups = settings.hooks[event];
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      if (!isObj(g) || !Array.isArray(g.hooks)) { kept.push(g); continue; }
      const mine = g.hooks.filter(managed).length;
      if (!mine) { kept.push(g); continue; }
      removed += mine;
      const rest = g.hooks.filter((h) => !managed(h));
      if (rest.length) kept.push({ ...g, hooks: rest });      // the user's own hooks in a shared group stay
    }
    if (kept.length === groups.length && kept.every((g, i) => g === groups[i])) continue;
    if (kept.length) settings.hooks[event] = kept; else delete settings.hooks[event];
  }
  if (removed && Object.keys(settings.hooks).length === 0) delete settings.hooks;
  return { settings, removed };
}

/** Add (or refresh) one managed entry per event. Mutates and returns `settings`. */
export function mergeHooks(settings, { cli, node = process.execPath }) {
  removeHooks(settings);
  if (!isObj(settings.hooks)) settings.hooks = {};
  for (const event of HOOK_EVENTS) {
    const { matcher, if: filter } = ONLY[event] ?? {};
    const entry = { type: "command", ...(filter && { if: filter }), command: hookCommand(event, { node, cli }), timeout: TIMEOUT_S };
    if (!Array.isArray(settings.hooks[event])) settings.hooks[event] = [];
    settings.hooks[event].push({ ...(matcher && { matcher }), hooks: [entry] });
  }
  return settings;
}

/** A refusal that also says, on its own, what the file is (`why`) — for `phd doctor`. */
const refuse = (file, why, fix) => Object.assign(new Fail(`${file} ${why} — it was left untouched`, { fix }), { why });

function load(file) {
  if (!existsSync(file)) return { settings: {}, text: null };
  const text = readRegular(file, { follow: true });
  if (text === null) {
    let st = null;
    try { st = statSync(file); } catch { /* gone */ }
    throw refuse(file, st?.isDirectory() ? "is a folder, not a file" : st && !st.isFile() ? "is not a regular file (a pipe, socket or device)" : "cannot be read", `replace it with a plain JSON file (or move it aside), then run: phd setup`);
  }
  if (!text.trim()) return { settings: {}, text };
  let settings;
  try { settings = JSON.parse(text); } catch { settings = undefined; }
  if (!isObj(settings)) throw refuse(file, "is not valid JSON", `fix the file (or move it aside), then run: phd setup`);
  return { settings, text };
}

/**
 * Where the settings really are: `{ file, real }` — `real` is the file a link leads to (or `file`
 * itself, which may not exist yet). Refuses, with the way out, before anything is read for rewriting.
 */
function settingsTarget(env) {
  const file = claudeSettingsFile(env);
  const t = ownFile(file, [home(env), claudeDir(env)]);
  if (t.state === "absent") return { file, real: file };
  if (t.state === "file") return { file, real: t.real };
  throw new Fail(`${file} ${t.why}, so phd will not change it`, {
    fix: t.linked
      ? `point the link at a file inside your home folder (${home(env)}), or replace it with a plain file, then run: phd setup`
      : `replace it with a plain JSON file (or remove it), then run: phd setup`,
  });
}

/** Write `settings` to `real`; the one-time backup sits beside `file` (the path Claude Code reads). */
function save(file, real, settings, text) {
  if (text !== null && JSON.stringify(settings, null, 2) + "\n" === text) return false;
  const backup = `${file}.phd-backup`;
  if (text !== null && !existsSync(backup)) copyFileSync(real, backup);   // once: the file as it was before phd ever touched it
  // keep the file's own permissions (a dotfiles file may be private)
  let mode;
  if (text !== null) { try { mode = statSync(real).mode & 0o777; } catch { mode = undefined; } }
  writeJsonFile(real, settings, mode);
  return true;
}

/** → `{ file, changed }` */
export function installHooks(env, { cli, node }) {
  const { file, real } = settingsTarget(env);
  const cur = load(real);
  const changed = save(file, real, mergeHooks(cur.settings, { cli, node }), cur.text);
  return { file, changed };
}

/** → `{ file, removed, why? }` — `why` when there was nothing to read: the file is a link that leads nowhere */
export function uninstallHooks(env) {
  const file = claudeSettingsFile(env);
  if (!existsSync(file)) {
    let link = false;
    try { link = lstatSync(file).isSymbolicLink(); } catch { /* no file at all */ }
    return { file, removed: 0, ...(link ? { why: "is a symbolic link that leads nowhere" } : {}) };
  }
  const { real } = settingsTarget(env);
  const cur = load(real);
  const { settings, removed } = removeHooks(cur.settings);
  if (removed) save(file, real, settings, cur.text);
  return { file, removed };
}

/** For `phd doctor`: which events have a managed entry, and does the script they call exist? (`why`: what is wrong with a file that is not `valid`) */
export function hooksStatus(env) {
  const file = claudeSettingsFile(env);
  let settings = {};
  try { settings = load(file).settings; } catch (e) { return { file, valid: false, why: e?.why ?? "cannot be read", installed: [], missing: HOOK_EVENTS, cli: null, cliExists: false }; }
  const installed = [], commands = [];
  for (const event of HOOK_EVENTS) {
    const hit = (Array.isArray(settings.hooks?.[event]) ? settings.hooks[event] : []).flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : [])).find(managed);
    if (hit) { installed.push(event); commands.push(hit.command ?? ""); }
  }
  // undo `quote`: on Windows a path read back escaped would be escaped again by every update
  const cli = /"([^"]+cli\.mjs)"/.exec(commands[0] ?? "")?.[1].replace(/\\(["\\$`])/g, "$1") ?? null;
  return { file, valid: true, installed, missing: HOOK_EVENTS.filter((e) => !installed.includes(e)), cli, cliExists: !!cli && existsSync(cli) };
}
