import "server-only";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { homedir } from "node:os";

/*
  Read-only scanner for a `.claude` workspace — the folder Claude keeps its state in, on
  disk, outside this app. Surfaces three things a person otherwise digs through the
  filesystem for: Sessions (the `projects/<proj>/<uuid>.jsonl` transcripts), Memory
  (`MEMORY.md` + `memory/` markdown), and Skills (installed skills + their one-line desc).

  >>> RESTRICTION (read-only + path-guarded): this NEVER writes, and every file read is
  guarded to the scanned root (`safeJoin` refuses anything that escapes it). Traversal is
  BOUNDED (caps like the indexer) so a huge history can't stall the server. No secrets are
  echoed — only file listings, markdown, and transcript turns the person already owns.
*/

export interface ClaudeScan {
  root: string;
  exists: boolean;
  sessions: { id: string; project: string; projectPath: string | null; rel: string; size: number; mtime: string }[];
  memory: { name: string; project: string; rel: string }[];
  skills: { name: string; description: string; rel: string }[];
}


/*
  The REAL folder a session ran in.

  >>> WHY this is read from the transcript and not decoded from the folder name: Claude Code
  encodes a project path into a directory name by replacing BOTH "/" and " " with "-", so
  `.../book reveled` and `.../book/reveled` collapse to the same string. Decoding by swapping
  "-" back to "/" therefore MANGLES any path containing a space (reported: "book/reveled/the/
  phd/engineer/project"). The transcript itself records the true `cwd`, so we read that and
  only fall back to the ambiguous decode when no transcript says.
*/
async function realCwd(pDir: string, files: string[]): Promise<string | null> {
  for (const f of files.slice(0, 3)) {
    try {
      const head = (await readFile(join(pDir, f), "utf8")).slice(0, 64_000).split("\n").slice(0, 40);
      for (const line of head) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line) as { cwd?: unknown };
          if (typeof o.cwd === "string" && o.cwd.startsWith("/")) return o.cwd;
        } catch { /* not JSON — skip */ }
      }
    } catch { /* unreadable — try the next transcript */ }
  }
  return null;
}

const CAPS = { sessions: 600, memory: 300, skills: 300 };

/** The global workspace at ~/.claude. */
export const globalClaudeRoot = () => join(homedir(), ".claude");
/** A project's own .claude folder. */
export const projectClaudeRoot = (rootPath: string) => join(rootPath, ".claude");

/** Join `rel` under `root`, refusing any path that escapes the root (path-guard). */
function safeJoin(root: string, rel: string): string | null {
  const full = resolve(root, rel);
  const base = resolve(root);
  return full === base || full.startsWith(base + sep) ? full : null;
}

async function exists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

/** One `.jsonl` session filename → its uuid (the filename without extension). */
const sessionId = (file: string) => file.replace(/\.jsonl$/, "");

/** Scan a `.claude` root into the three views. Missing sub-folders just yield empty lists. */
export async function scanClaude(root: string): Promise<ClaudeScan> {
  const out: ClaudeScan = { root, exists: await exists(root), sessions: [], memory: [], skills: [] };
  if (!out.exists) return out;

  // ── Sessions: projects/<encoded-path>/<uuid>.jsonl ──
  const projectsDir = join(root, "projects");
  if (await exists(projectsDir)) {
    const projects = (await readdir(projectsDir, { withFileTypes: true }).catch(() => []))
      .filter((d) => d.isDirectory());
    for (const proj of projects) {
      if (out.sessions.length >= CAPS.sessions) break;
      const pDir = join(projectsDir, proj.name);
      const files = (await readdir(pDir).catch(() => [])).filter((f) => f.endsWith(".jsonl"));
      const projectPath = await realCwd(pDir, files);
      for (const f of files) {
        if (out.sessions.length >= CAPS.sessions) break;
        const s = await stat(join(pDir, f)).catch(() => null);
        out.sessions.push({ id: sessionId(f), project: proj.name, projectPath, rel: join("projects", proj.name, f), size: s?.size ?? 0, mtime: (s?.mtime ?? new Date(0)).toISOString() });
      }
      // ── Memory: projects/<proj>/memory/*.md + a top-level MEMORY.md ──
      const memDir = join(pDir, "memory");
      if (await exists(memDir)) {
        const mfiles = (await readdir(memDir).catch(() => [])).filter((f) => f.endsWith(".md"));
        for (const f of mfiles) {
          if (out.memory.length >= CAPS.memory) break;
          out.memory.push({ name: f, project: proj.name, rel: join("projects", proj.name, "memory", f) });
        }
      }
      if (await exists(join(pDir, "MEMORY.md"))) out.memory.unshift({ name: "MEMORY.md", project: proj.name, rel: join("projects", proj.name, "MEMORY.md") });
    }
    // newest sessions first
    out.sessions.sort((a, b) => b.mtime.localeCompare(a.mtime));
  }

  // ── Skills: skills/<name>/SKILL.md (name + one-line desc from frontmatter) ──
  const skillsDir = join(root, "skills");
  if (await exists(skillsDir)) {
    const dirs = (await readdir(skillsDir, { withFileTypes: true }).catch(() => []))
      .filter((d) => d.isDirectory());
    for (const d of dirs) {
      if (out.skills.length >= CAPS.skills) break;
      const md = join(skillsDir, d.name, "SKILL.md");
      let description = "";
      try {
        const head = (await readFile(md, "utf8")).slice(0, 4000);
        description = frontmatterDescription(head);
      } catch { continue; } // no SKILL.md → not a skill dir
      out.skills.push({ name: d.name, description, rel: join("skills", d.name, "SKILL.md") });
    }
    out.skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  return out;
}

/** Pull a one-line `description:` out of YAML frontmatter (handles `>-`/`|` folded blocks). */
function frontmatterDescription(text: string): string {
  const fm = text.match(/^---\n([\s\S]*?)\n---/);
  const body = fm ? fm[1] : text;
  const lines = body.split("\n");
  const i = lines.findIndex((l) => /^description\s*:/.test(l));
  if (i < 0) return "";
  const first = lines[i].replace(/^description\s*:/, "").trim();
  if (first && first !== ">-" && first !== ">" && first !== "|" && first !== "|-") return unquote(first);
  // folded/literal block: gather the following more-indented lines
  const collected: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    if (/^\s+\S/.test(lines[j])) collected.push(lines[j].trim());
    else if (lines[j].trim() === "") continue;
    else break;
  }
  return collected.join(" ").slice(0, 300);
}
const unquote = (s: string) => s.replace(/^["']|["']$/g, "").slice(0, 300);

/** Read a file under `root` (path-guarded). Caps size so a giant transcript can't flood. */
export async function readClaudeFile(root: string, rel: string, maxBytes = 500_000): Promise<{ rel: string; content: string; truncated: boolean } | null> {
  const full = safeJoin(root, rel);
  if (!full) return null;
  try {
    const buf = await readFile(full);
    const truncated = buf.length > maxBytes;
    return { rel, content: buf.subarray(0, maxBytes).toString("utf8"), truncated };
  } catch { return null; }
}

/** Turn a session `.jsonl` transcript into readable turns (role + text), bounded. */
export function parseTranscript(jsonl: string, maxTurns = 400): { role: string; text: string }[] {
  const turns: { role: string; text: string }[] = [];
  for (const line of jsonl.split("\n")) {
    if (turns.length >= maxTurns) break;
    const t = line.trim();
    if (!t) continue;
    try {
      const o = JSON.parse(t);
      const msg = o.message ?? o;
      const role = o.type || msg.role || "";
      if (role !== "user" && role !== "assistant") continue;
      const text = extractText(msg.content ?? msg.text ?? "");
      if (text.trim()) turns.push({ role, text: text.slice(0, 4000) });
    } catch { /* not a turn line — skip */ }
  }
  return turns;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c === "string" ? c : c?.type === "text" ? c.text : c?.type === "tool_use" ? `⚙ ${c.name}` : c?.type === "tool_result" ? "" : "")).filter(Boolean).join("\n");
  }
  return "";
}
