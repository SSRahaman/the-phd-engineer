/**
 * What this machine's Claude Code has in `.claude`: memory files (with content) and skills (name
 * and description only) — `PUT /api/claude/files { deviceId, files: [{ kind, project, name, rel,
 * description?, content? }] }`.
 *
 * >>> RULE: each PUT REPLACES the device's previous report, so every call sends the WHOLE picture:
 * the user-level files plus those of EVERY linked checkout this machine knows (state.json →
 * `links`). Sending only the current project would silently erase the others from the dashboard.
 *
 * >>> RESTRICTION (what leaves the machine):
 *   · memory files — `CLAUDE.md` (user and project), `.claude/CLAUDE.md`, and Claude Code's
 *     auto-memory folder for a linked project. Their CONTENT is sent, capped per file;
 *   · skills — the `name` and `description` from each SKILL.md's front matter. Never the body;
 *   · nothing from a folder that is not linked to a project of this dashboard, and never
 *     settings files, credentials, `.env`, or transcripts (those have their own, explicit path).
 *
 * >>> RESTRICTION (links in a CHECKOUT): a project's memory file or skill is read only when it
 * really lives inside the checkout — a regular file there, or a link (or a linked folder on the way)
 * to a `.md` file there that the checkout's own repository tracks (`CLAUDE.md -> AGENTS.md` is a
 * common layout and exposes nothing new; a link into a git-ignored folder does). A repository that
 * commits `CLAUDE.md -> ~/.aws/credentials`, `CLAUDE.md -> .env` (git-ignored) or
 * `.claude/CLAUDE.md -> ../.git/config` gets nothing sent; the file is simply not in the report
 * (lib/safeFiles.mjs, `fileState`).
 * >>> The person's OWN files are different: a repository cannot put anything into `~/.claude`, so
 * a `~/.claude/CLAUDE.md` kept in a dotfiles folder, or a `~/.claude/projects` moved to another
 * disk, is the person's own link and is followed — to a regular file inside their home folder,
 * Claude Code's folder or the folder `~/.claude/projects` really is (`ownFile`). Their skill
 * folders may be links too (a skill kept in a git clone elsewhere is normal), and only a skill's
 * front-matter name and description are read from them.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { printable, wholeLetters } from "./log.mjs";
import { claudeDir, claudeProjectsDir, home as homeDir } from "./paths.mjs";
import { plural } from "./progress.mjs";
import { readOwn, readOwnFile } from "./safeFiles.mjs";
import { listed } from "./services.mjs";
import { encodeCwd } from "./sessions.mjs";

const MAX_FILES = 400;          // the server keeps at most this many
const MAX_CONTENT = 200_000;    // …and at most this much of each memory file
const MAX_TOTAL = 6_000_000;    // the request body limit is 8 MB; leave room for JSON escaping

const number = (n) => n.toLocaleString("en-US");
const readText = (file) => { try { return statSync(file).isFile() ? readFileSync(file, "utf8") : null; } catch { return null; } };
const listDir = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

/** `name` / `description` from a SKILL.md's YAML front matter (plain, quoted, or a folded `>` / `|` block). */
export function skillDescriptor(text) {
  const fm = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text ?? "");
  if (!fm) return { name: null, description: null };
  const lines = fm[1].split(/\r?\n/);
  const field = (key) => {
    const at = lines.findIndex((l) => new RegExp(`^${key}\\s*:`).test(l));
    if (at < 0) return null;
    let v = lines[at].slice(lines[at].indexOf(":") + 1).trim();
    if (/^[>|][+-]?$/.test(v) || v === "") {
      const block = [];
      for (let i = at + 1; i < lines.length && (/^\s+\S/.test(lines[i]) || lines[i].trim() === ""); i++) block.push(lines[i].trim());
      v = block.join(" ").trim();
    } else if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    return v.replace(/\s+/g, " ").trim() || null;
  };
  return { name: field("name"), description: field("description")?.slice(0, 600) ?? null };
}

/** @param {string | null} within  when set, a SKILL.md is read only if it really lives inside this folder */
function skillsIn(dir, relBase, project, within = null) {
  const out = [];
  for (const e of listDir(dir)) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const file = path.join(dir, e.name, "SKILL.md");
    const text = within ? readOwnFile(file, within) : readText(file);
    if (text === null) continue;
    const d = skillDescriptor(text);
    out.push({ kind: "skill", project, name: d.name ?? e.name, rel: `${relBase}/${e.name}/SKILL.md`, description: d.description ?? undefined });
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/**
 * @param {string | string[]} within   a checkout (one folder: the file must really be in it), or the
 *                                     person's own folders (a list: `ownFile`'s roots)
 * `file` is for the person here (`report`), and never sent.
 */
function memory(file, rel, project, within, name = path.basename(file)) {
  const text = Array.isArray(within) ? readOwn(file, within) : readOwnFile(file, within);
  return text === null ? [] : [{ kind: "memory", project, name, rel, content: text, file }];
}

/**
 * What goes to the dashboard (`files`), and what the limits took away from it (`leftOut`, a sentence each).
 * >>> RULE (#card1797): a file that is not whole says so itself, in its `description`, because a person reads it in the dashboard. And
 * `phd sync` says it here. The hooks say nothing.
 */
function report(env, links) {
  const home = claudeDir(env);
  const own = [homeDir(env), home, claudeProjectsDir(env)];
  // >>> RULE: memory first, then the skills of the projects, and one's own skills last. What comes after MAX_FILES stays here, and
  // 400 skills of one's own once kept the memory of every project away (#card1797).
  const files = memory(path.join(home, "CLAUDE.md"), "~/.claude/CLAUDE.md", null, own), projectSkills = [];
  for (const { root, projectId } of links) {
    files.push(...memory(path.join(root, "CLAUDE.md"), "CLAUDE.md", projectId, root));
    files.push(...memory(path.join(root, ".claude", "CLAUDE.md"), ".claude/CLAUDE.md", projectId, root));
    // Claude Code's auto-memory for this checkout: ~/.claude/projects/<encoded root>/memory/*.md
    const memDir = path.join(claudeProjectsDir(env), encodeCwd(root), "memory");
    for (const e of listDir(memDir).filter((x) => (x.isFile() || x.isSymbolicLink()) && x.name.toLowerCase().endsWith(".md")).sort((a, b) => a.name.localeCompare(b.name))) {
      files.push(...memory(path.join(memDir, e.name), `memory/${e.name}`, projectId, own, e.name));
    }
    projectSkills.push(...skillsIn(path.join(root, ".claude", "skills"), ".claude/skills", projectId, root));
  }
  files.push(...projectSkills, ...skillsIn(path.join(home, "skills"), "~/.claude/skills", null));

  // one entry per (project, rel) — two links to the same project (a second clone) report the first
  const seen = new Set(), missing = [], cut = [], empty = [];
  let total = 0;
  const out = [];
  for (const { file, ...f } of files) {
    const key = `${f.kind}|${f.project ?? ""}|${f.rel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (out.length >= MAX_FILES) { missing.push(f.kind); continue; }
    if (typeof f.content === "string") {
      const { length } = f.content;
      if (length > MAX_CONTENT) { f.content = wholeLetters(f.content, MAX_CONTENT); f.description = `Only the first ${number(MAX_CONTENT)} of ${number(length)} characters are here. The whole file is on the computer.`; }
      const size = Buffer.byteLength(f.content);
      if (total + size > MAX_TOTAL) { f.content = ""; f.description = "content not sent: this machine's memory files are over the report's size budget"; empty.push(printable(file)); }
      else { total += size; if (length > MAX_CONTENT) cut.push(printable(file)); }
    }
    out.push(f);
  }
  const leftOut = [];
  if (cut.length) leftOut.push(`Sent without the end, because a file may have ${number(MAX_CONTENT)} characters: ${listed(cut, 5)}`);
  if (empty.length) leftOut.push(`Sent without the text, because all memory files together may have ${MAX_TOTAL / 1_000_000} MB: ${listed(empty, 5)}`);
  if (missing.length) {
    const memories = missing.filter((kind) => kind === "memory").length, skills = missing.length - memories;
    leftOut.push(`${out.length} of ${out.length + missing.length} files were sent, the most that the dashboard keeps of one computer. Not sent: ${listed([memories && plural(memories, "memory file"), skills && plural(skills, "skill")].filter(Boolean))}`);
  }
  return { files: out, leftOut };
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ root: string, projectId: string }[]} links   every linked checkout on this machine
 * @returns {object[]} the `files` array
 */
export const collectClaudeFiles = (env, links) => report(env, links).files;

/** Send the report. → number of files the server saved, and what is not in it (`leftOut`). */
export async function reportClaudeFiles({ api, env = process.env, deviceId, links, timeoutMs = 30_000 }) {
  const { files, leftOut } = report(env, links);
  const res = await api.put("/api/claude/files", { deviceId, files }, { timeoutMs });
  return { leftOut, sent: files.length, saved: res?.saved ?? files.length, memory: files.filter((f) => f.kind === "memory").length, skills: files.filter((f) => f.kind === "skill").length };
}
