/**
 * Where the agent keeps its own files, and where Claude Code keeps its.
 *
 * >>> RULE: nothing in here is inside a project folder. Secrets (`config.json`) and machine-local
 * bookkeeping (`state.json`, locks, the import cache) live under the user's config dir so they can
 * never be committed by accident. The only files `phd` writes INTO a repo are `.phd.json`,
 * `.phd/SOP.md` and a marked block in `CLAUDE.md` — none of which holds a secret. `phd link --all`
 * adds lines to `.gitignore` and `.ignore` of the folder it runs in as well (`masterRepo.mjs`).
 *
 * Every function takes `env` so a test (or a caller with a sandboxed environment) can point the
 * whole agent at a temp dir without touching `process.env`.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** `~/.config/phd` · `$XDG_CONFIG_HOME/phd` · `%APPDATA%\phd` on Windows. */
export function configDir(env = process.env) {
  if (process.platform === "win32") {
    return path.join(env.APPDATA || path.join(home(env), "AppData", "Roaming"), "phd");
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home(env), ".config"), "phd");
}

/** `os.homedir()` reads the real passwd entry when HOME is unset; honour an explicit `env.HOME` first. */
export function home(env = process.env) {
  return env.HOME || env.USERPROFILE || homedir();
}

export const configFile = (env) => path.join(configDir(env), "config.json");
export const stateFile = (env) => path.join(configDir(env), "state.json");
/** The names and stars of conversations (lib/marks.mjs). Not a cache: a person typed them. */
export const marksFile = (env) => path.join(configDir(env), "sessions.json");
export const lockDir = (env) => path.join(configDir(env), "locks");
export const cacheDir = (env) => path.join(configDir(env), "cache");
/** Only written when PHD_DEBUG=1 — the detached hook worker has no terminal to print to. */
export const debugLogFile = (env) => path.join(configDir(env), "hook.log");

/**
 * Claude Code's own folder. `CLAUDE_CONFIG_DIR` is Claude Code's documented override, so the
 * agent follows it — otherwise it would read transcripts from, and install hooks into, a folder
 * that Claude Code on this machine is not using.
 */
export function claudeDir(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || path.join(home(env), ".claude");
}
export const claudeSettingsFile = (env) => path.join(claudeDir(env), "settings.json");
export const claudeProjectsDir = (env) => path.join(claudeDir(env), "projects");
export const installedSkillDir = (env) => path.join(claudeDir(env), "skills", "the-phd-engineer");
/** `~/.claude.json` (user-scope MCP servers live here); beside the config dir when that is overridden. */
export function claudeJsonFile(env = process.env) {
  return env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(home(env), ".claude.json");
}

/**
 * A folder as the disk of a Mac spells it. The Finder stores "é" as two signs, and so does every command in a terminal read it. Claude Code
 * has the same name with one sign, in what it hands a hook and in what it keeps. Taken as it came, the folder had a second entry in
 * state.json, and nothing that a person had answered in the terminal was known to a hook (#card1715). A symbolic link stays what it is.
 */
export function asOnDisk(dir) {
  const one = dir.normalize("NFC");
  if (one === dir && one === dir.normalize("NFD")) return dir;      // no such letter in it: the disk is not asked
  try { const real = realpathSync.native(dir); return real.normalize("NFC") === one ? real : dir; } catch { return dir; }
}

/** The package this file ships in (the skill root): `<root>/lib/paths.mjs` → `<root>`. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CLI_PATH = path.join(PACKAGE_ROOT, "bin", "cli.mjs");
