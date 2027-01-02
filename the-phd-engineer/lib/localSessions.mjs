/**
 * The Claude Code conversations of this computer, from the files that Claude Code itself keeps:
 *
 *   ~/.claude/projects/<folder>/<id>.jsonl   the conversation: one file for each
 *   ~/.claude/sessions/<pid>.json            one small file for each that is open right now
 *
 * They belong to the computer and not to a sign-in, so all of them are here whichever Claude account is signed in.
 *
 * >>> RESTRICTION: beside each `<pid>.json` lies a `<pid>.….key`. It is a secret of Claude Code. Only names that end in `.json` are read there.
 *
 * >>> RESTRICTION: nothing here writes into Claude Code's folder. What is in a conversation is for the person at this computer:
 * these functions send nothing anywhere.
 *
 * >>> RULE: the form of these files is Claude Code's own and changes without notice (code.claude.com/docs/en/sessions says so).
 * So each thing that is read may be missing, and the list then says less. The id and the file are the name of the file, and always there.
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import path from "node:path";
import { askedIn } from "./asked.mjs";
import { claudeDir } from "./paths.mjs";
import { encodeCwd, listTranscripts, transcriptHead } from "./sessions.mjs";
import { readState } from "./state.mjs";

/** Claude Code writes the name again and again, so the last one is near the end: 30 KB before it, in files of up to 393 MB (2 January 2027). */
const PIECE = 262_144;
const MAX_TITLE = 200;

function piece(file, from, size) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return ""; }
  try { const buf = Buffer.alloc(size); return buf.toString("utf8", 0, readSync(fd, buf, 0, size, from)); } catch { return ""; } finally { closeSync(fd); }
}
/** The whole lines of a piece. Half a line at either end is no JSON and falls out by itself. */
const lines = (text) => text.split("\n").flatMap((l) => { try { const o = JSON.parse(l); return o && typeof o === "object" ? [o] : []; } catch { return []; } });
const oneLine = (s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE) : "");

/** The first thing the person asked. A text that begins with `<` is a command or a notice of Claude Code. */
function firstPrompt(entries) {
  for (const e of entries) {
    if (e.type !== "user" || e.isMeta || e.isSidechain || e.isCompactSummary) continue;
    const c = e.message?.content, text = typeof c === "string" ? c : Array.isArray(c) ? c.find((p) => p?.type === "text")?.text : "";
    if (typeof text !== "string" || !text.trim() || text.trimStart().startsWith("<")) continue;
    const asked = oneLine(askedIn(text, MAX_TITLE));
    if (asked) return asked;
  }
  return "";
}

/**
 * What a conversation is called in Claude Code, from both ends of its file.
 * → `{ given, title, talked, script }`: `given` is the name from `/rename` or `claude --name`, `title` what stands in for one, `talked` false when
 * the file holds no message (Claude Code does not open such a one), `script` true for one of `claude -p`, which Claude Code's own list leaves out.
 */
export function portrait(file, size) {
  const head = piece(file, 0, PIECE), tail = size > PIECE ? piece(file, Math.max(PIECE, size - PIECE), PIECE) : "";
  const first = lines(head), all = [...first, ...lines(tail)];
  const last = (type, key) => oneLine(all.findLast((e) => e.type === type && typeof e[key] === "string")?.[key]);
  const given = last("custom-title", "customTitle");
  return {
    given,
    title: given || last("ai-title", "aiTitle") || firstPrompt(first),
    // a first line longer than the piece (a picture) is no JSON here
    talked: /"type":"(user|assistant)"/.test(head) || /"type":"(user|assistant)"/.test(tail) || size > PIECE,
    script: first.find((e) => typeof e.entrypoint === "string")?.entrypoint === "sdk-cli",
  };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** The ids of the conversations that are open in a window right now. What a crash left behind names a process that is gone. */
export function openNow(env = process.env) {
  const dir = path.join(claudeDir(env), "sessions"), ids = new Set();
  let names = [];
  try { names = readdirSync(dir).filter((n) => /^\d+\.json$/.test(n)); } catch { /* an older Claude Code has no such folder */ }
  for (const name of names) {
    try { const s = JSON.parse(readFileSync(path.join(dir, name), "utf8")); if (typeof s.sessionId === "string" && alive(Number.parseInt(name, 10))) ids.add(s.sessionId); } catch { /* being written */ }
  }
  return ids;
}

/**
 * Every conversation of this computer, the newest first: `[{ id, file, size, mtimeMs, folder, given, title, script, open }]`.
 * `folder`: where Claude was started, and where it is opened again. Null when neither the file nor phd knows it.
 *
 * >>> WHY not simply the folder in the file: `phd pull` brings a conversation as it is, with the folder of the other computer in it. phd notes
 * where it put it (`pulledCwd`). That note is a cache, so without it the name of Claude Code's own folder decides among the linked ones.
 */
export function localSessions(env = process.env) {
  const state = readState(env), open = openNow(env), roots = Object.keys(state.links ?? {}), byId = new Map();
  for (const t of listTranscripts(env)) {
    const known = state.sessions[t.sessionId];
    let folder = (known?.file === t.file && known.pulledCwd) || transcriptHead(t.file).cwd;
    const inPlace = !!folder && encodeCwd(folder) === t.dir;
    if (!inPlace && !known?.pulledCwd) folder = roots.find((r) => encodeCwd(r) === t.dir) ?? folder;
    // the same one can lie under two names of a folder (#card1717): Claude Code goes on with the one that lies where it looks
    const had = byId.get(t.sessionId);
    if (had && (had.inPlace || !inPlace)) continue;
    const p = portrait(t.file, t.size);
    if (p.talked) byId.set(t.sessionId, { id: t.sessionId, file: t.file, size: t.size, mtimeMs: t.mtimeMs, folder: folder ?? null, given: p.given, title: p.title, script: p.script, open: open.has(t.sessionId), inPlace });
  }
  return [...byId.values()].map(({ inPlace: _, ...s }) => s).sort((a, b) => b.mtimeMs - a.mtimeMs);
}
