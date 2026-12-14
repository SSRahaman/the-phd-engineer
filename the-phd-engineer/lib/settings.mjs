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
 *   · neither is one that is a symbolic link (a dotfiles setup, say) or lives outside Claude Code's
 *     folder: rewriting it would replace the link with a plain file (lib/safeFiles.mjs).
 */
import { copyFileSync, existsSync, lstatSync, readFileSync } from "node:fs";
import { writeJsonFile } from "./config.mjs";
import { Fail } from "./log.mjs";
import { claudeDir, claudeSettingsFile } from "./paths.mjs";
import { fileState } from "./safeFiles.mjs";

export const MARK = "--phd-managed";
/**
 * SessionStart has NO matcher on purpose: it must fire for startup, resume, clear AND compact —
 * the brief has to come back after a compaction, which is exactly when the SOP gets forgotten.
 */
export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreCompact", "Stop", "SessionEnd"];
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
    const entry = { type: "command", command: hookCommand(event, { node, cli }), timeout: TIMEOUT_S };
    if (!Array.isArray(settings.hooks[event])) settings.hooks[event] = [];
    settings.hooks[event].push({ hooks: [entry] });
  }
  return settings;
}

function load(file) {
  if (!existsSync(file)) return { settings: {}, text: null };
  const text = readFileSync(file, "utf8");
  if (!text.trim()) return { settings: {}, text };
  let settings;
  try { settings = JSON.parse(text); } catch { settings = undefined; }
  if (!isObj(settings)) throw new Fail(`${file} is not valid JSON — it was left untouched`, { fix: `fix the file (or move it aside), then run: phd setup` });
  return { settings, text };
}

/** Refuse, with the way out, before anything is read for rewriting. */
function mustBePlain(file, env) {
  try { lstatSync(file); } catch { return; }            // not there yet: it is created as a plain file
  if (fileState(file, claudeDir(env)) !== "elsewhere") return;
  throw new Fail(`${file} is a symbolic link (or not a plain file inside ${claudeDir(env)}), so phd will not rewrite it — that would replace your link with a plain file`, { fix: `replace the link with a plain copy of the file it points to, then run: phd setup` });
}

function save(file, settings, text) {
  if (text !== null && JSON.stringify(settings, null, 2) + "\n" === text) return false;
  const backup = `${file}.phd-backup`;
  if (text !== null && !existsSync(backup)) copyFileSync(file, backup);   // once: the file as it was before phd ever touched it
  writeJsonFile(file, settings);
  return true;
}

/** → `{ file, changed }` */
export function installHooks(env, { cli, node }) {
  const file = claudeSettingsFile(env);
  mustBePlain(file, env);
  const cur = load(file);
  const changed = save(file, mergeHooks(cur.settings, { cli, node }), cur.text);
  return { file, changed };
}

/** → `{ file, removed }` */
export function uninstallHooks(env) {
  const file = claudeSettingsFile(env);
  if (!existsSync(file)) return { file, removed: 0 };
  mustBePlain(file, env);
  const cur = load(file);
  const { settings, removed } = removeHooks(cur.settings);
  if (removed) save(file, settings, cur.text);
  return { file, removed };
}

/** For `phd doctor`: which events have a managed entry, and does the script they call exist? */
export function hooksStatus(env) {
  const file = claudeSettingsFile(env);
  let settings = {};
  try { settings = load(file).settings; } catch { return { file, valid: false, installed: [], missing: HOOK_EVENTS, cli: null, cliExists: false }; }
  const installed = [], commands = [];
  for (const event of HOOK_EVENTS) {
    const hit = (Array.isArray(settings.hooks?.[event]) ? settings.hooks[event] : []).flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : [])).find(managed);
    if (hit) { installed.push(event); commands.push(hit.command ?? ""); }
  }
  const cli = /"([^"]+cli\.mjs)"/.exec(commands[0] ?? "")?.[1] ?? null;
  return { file, valid: true, installed, missing: HOOK_EVENTS.filter((e) => !installed.includes(e)), cli, cliExists: !!cli && existsSync(cli) };
}
