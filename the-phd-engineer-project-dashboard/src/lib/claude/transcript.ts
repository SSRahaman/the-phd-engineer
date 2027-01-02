import { askedIn, isCommand, withoutPasteMarks } from "../asked";
import { replaceElements } from "../longText";
import { storable } from "../search/text";
import { checkSkillName } from "../skills/contract";

/**
 * Read a piece of a Claude Code transcript (JSONL) into the turns a person wants to see.
 *
 * PURE — no I/O, no Next imports — so it is unit-tested directly (test/transcript.test.ts).
 *
 * >>> WHAT a transcript line is: Claude Code appends one JSON object per event — the person's
 * prompt, each assistant message (text and/or tool calls), each tool result, plus bookkeeping
 * lines (summaries, file snapshots, system notes). A single request easily produces a hundred
 * lines, most of them tool traffic.
 * >>> WHAT a turn is here: something a person said, or what the assistant answered. Tool calls
 * are folded into the assistant turn as a list of tool NAMES; tool results, sub-agent chatter
 * ("sidechains") and injected notes are left out. The raw file is still stored whole — this is
 * the readable view, not the archive.
 *
 * >>> RESTRICTION: never trust the content. A transcript is data from a device and from whatever
 * the model read; every string is clamped, and nothing here is ever executed or rendered as HTML.
 */

export interface ParsedImage {
  /** "image/png" | "image/jpeg" | "image/gif" | "image/webp" */
  mediaType: string;
  /** base64, exactly as it was in the transcript */
  data: string;
}

export interface ParsedTurn {
  role: "user" | "assistant";
  text: string;
  /** names of the tools the assistant called in this turn, in first-use order */
  tools: string[];
  ts: string | null;
  uuid: string | null;
  /** images the person pasted into this prompt */
  images: ParsedImage[];
}

export interface ParsedChunk {
  turns: ParsedTurn[];
  /** non-empty lines seen (parsed or not) */
  lines: number;
  /** lines that were not valid JSON — reported, never fatal */
  badLines: number;
  cwd: string | null;
  gitBranch: string | null;
  model: string | null;
  /** the name that the conversation has in Claude Code, else Claude's own title or summary, else the first thing the person asked */
  title: string | null;
  /** where the title comes from: 2 a person's name for it (`/rename`), 1 Claude's own title, 0 the rest. See `titled` in sync.ts */
  titleRank: number;
  firstTs: string | null;
  lastTs: string | null;
  /** library-style names of the skills Claude loaded in this piece, in first-use order */
  skills: string[];
}

export const MAX_TURN_TEXT = 16_000;
const MAX_TOOLS = 40;
/** The most skill names read from one piece, and kept for one session (sync.ts). */
export const MAX_SESSION_SKILLS = 50;
const MAX_TITLE = 200;
const MAX_IMAGES_PER_TURN = 8;
/** ~10 MB of image once decoded */
const MAX_IMAGE_B64 = 14_000_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const oneLine = (v: unknown): string | null => storable(str(v).trim().replace(/\s+/g, " "), MAX_TITLE) || null;
const iso = (v: unknown): string | null => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
};

/*
  Things Claude Code wraps into a "user" message that the person never typed: reminders injected
  by the harness, the echo of a slash command, a hook's output. They are removed so the turn shows
  the prompt as it was written.
*/
const INJECTED = /<(system-reminder|local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|command-message|user-prompt-submit-hook|task-notification)>/g;

export function cleanPrompt(text: string): string {
  // `/till the harbour` arrives as a name and the words behind it, in two elements on lines of their own, and `! ls` in one.
  const typed = replaceElements(text, INJECTED, () => "").replace(/<\/command-name>\s+<command-args>/g, "</command-name> <command-args>");
  const words = replaceElements(typed, /<(command-name|command-args)>/g, (e) => e.inner);
  return replaceElements(words, /<(bash-input)>/g, (e) => `! ${e.inner}`).replace(/\n{3,}/g, "\n\n").trim();
}

function clamp(text: string): string {
  const kept = storable(text, MAX_TURN_TEXT);
  return text.length > MAX_TURN_TEXT ? `${kept}\n… (${text.length - kept.length} more characters in the raw transcript)` : kept;
}

interface Block { type?: unknown; text?: unknown; id?: unknown; name?: unknown; input?: unknown; tool_use_id?: unknown; content?: unknown; is_error?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown } }

/** `sent` still has the lines around a pasted text: they tell what the person wrote themselves (lib/asked.ts). `text` is what they see. */
function readUser(content: unknown): { text: string; sent: string; images: ParsedImage[] } {
  const seen = (sent: string) => ({ text: withoutPasteMarks(sent).trim(), sent });
  if (typeof content === "string") return { ...seen(cleanPrompt(content)), images: [] };
  if (!Array.isArray(content)) return { ...seen(""), images: [] };
  const texts: string[] = [];
  const images: ParsedImage[] = [];
  for (const b of content as Block[]) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text") texts.push(str(b.text));
    else if (b.type === "image" && b.source?.type === "base64") {
      const mediaType = str(b.source.media_type).toLowerCase();
      const data = str(b.source.data);
      if (IMAGE_TYPES.has(mediaType) && data && data.length <= MAX_IMAGE_B64 && images.length < MAX_IMAGES_PER_TURN) images.push({ mediaType, data });
    }
  }
  return { ...seen(cleanPrompt(texts.join("\n"))), images };
}

/** Claude Code's sentence in front of the words with which a person refused a step. */
const REFUSED = /^The user doesn't want to [^\n]*the user said:\n/;

/**
 * What a person said in reply to a step of Claude (#card1800): their answers to its questions, or why they refused the step. Both stand in the
 * result of that step and in no message of their own. "" for every other result: that is the output of a tool.
 */
function saidInResult(e: Record<string, unknown>): string {
  const content = (e.message as { content?: unknown } | undefined)?.content;
  for (const b of Array.isArray(content) ? content as Block[] : []) {
    const words = b?.type === "tool_result" && b.is_error === true ? str(b.content) : "";
    if (REFUSED.test(words)) return words.replace(REFUSED, "").trim();
  }
  const { questions, answers, annotations } = (e.toolUseResult ?? {}) as { questions?: unknown; answers?: unknown; annotations?: unknown };
  if (!Array.isArray(questions) || !answers || typeof answers !== "object") return "";
  return questions.flatMap((q: { question?: unknown } | null) => {
    const question = str(q?.question), answer = str((answers as Record<string, unknown>)[question]).trim();
    const note = str((annotations as Record<string, { notes?: unknown } | null> | null | undefined)?.[question]?.notes).trim();
    return question && answer ? [[question, `→ ${answer}`, note].filter(Boolean).join("\n")] : [];
  }).join("\n\n");
}

/**
 * Does this prompt say what the conversation is about? A command does when words stand behind it, and when it went to Claude: Claude Code
 * writes who sent it (`origin`) for a skill and a command of the project, and not for its own (`/compact`) or for `! ls`.
 */
const saysWhatFor = (sent: string, origin: unknown): boolean =>
  !isCommand(sent) || ((origin as { kind?: unknown } | null | undefined)?.kind === "human" && /^\S+\s+\S/.test(sent));

/**
 * What a person sent while Claude was still working (#card1800). It is no "user" line: Claude Code writes it as an attachment, where it
 * handed the message over. undefined for every other line, such as the report of a helper (`origin` "peer") or of a background task.
 */
function sentMeanwhile(e: Record<string, unknown>): unknown {
  const sent = e.type === "attachment" ? e.attachment as { type?: unknown; commandMode?: unknown; origin?: { kind?: unknown } | null; prompt?: unknown } | null | undefined : null;
  return sent?.type === "queued_command" && sent.commandMode === "prompt" && sent.origin?.kind === "human" ? sent.prompt : undefined;
}

function readAssistant(content: unknown): { text: string; tools: string[] } {
  if (typeof content === "string") return { text: content.trim(), tools: [] };
  if (!Array.isArray(content)) return { text: "", tools: [] };
  const texts: string[] = [];
  const tools: string[] = [];
  for (const b of content as Block[]) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text") texts.push(str(b.text));
    else if (b.type === "tool_use") {
      const name = storable(str(b.name), 80);
      if (name && !tools.includes(name) && tools.length < MAX_TOOLS) tools.push(name);
    }
    // "thinking" blocks are the model's scratch work — not part of the conversation a person reads.
  }
  return { text: texts.join("\n").trim(), tools };
}

/**
 * The skills an assistant message asks for, with the call: Claude Code's own `Skill` tool, or the library's
 * `phd_get_skill` (its full name depends on how the server was connected, so only the end counts).
 * >>> WHY a plug-in's skill ("plugin:name") is left out: it belongs to that plug-in, not to the
 * library, and the library's name check refuses the colon.
 */
function skillCalls(content: unknown): { call: string; name: string }[] {
  if (!Array.isArray(content)) return [];
  const out: { call: string; name: string }[] = [];
  for (const b of content as Block[]) {
    if (!b || typeof b !== "object" || b.type !== "tool_use" || !b.input || typeof b.input !== "object") continue;
    const tool = str(b.name);
    const input = b.input as { skill?: unknown; name?: unknown };
    const check = checkSkillName(tool === "Skill" ? input.skill : tool.endsWith("phd_get_skill") ? input.name : null);
    if (check.ok) out.push({ call: str(b.id), name: check.name });
  }
  return out;
}

/** The calls that a message answers with an error, such as "Unknown skill". */
const failedCalls = (content: unknown): string[] =>
  Array.isArray(content) ? (content as Block[]).filter((b) => b?.type === "tool_result" && b.is_error === true).map((b) => str(b.tool_use_id)) : [];

/**
 * Parse `chunk` — WHOLE lines of a transcript.
 * >>> Consecutive assistant events are one turn: the model's answer to a single prompt arrives as
 * many lines (say something, call a tool, say more), and showing each as its own bubble would bury
 * the conversation under its own plumbing.
 */
export function parseChunk(chunk: string): ParsedChunk {
  const out: ParsedChunk = { turns: [], lines: 0, badLines: 0, cwd: null, gitBranch: null, model: null, title: null, titleRank: 0, firstTs: null, lastTs: null, skills: [] };
  let named: string | null = null, called: string | null = null, summary: string | null = null;
  let firstPrompt: string | null = null;
  const asked: { call: string; name: string }[] = [], failed = new Set<string>();

  for (const line of chunk.split("\n")) {
    if (!line.trim()) continue;
    out.lines++;
    let e: Record<string, unknown>;
    try { e = JSON.parse(line) as Record<string, unknown>; } catch { out.badLines++; continue; }
    if (!e || typeof e !== "object") { out.badLines++; continue; }

    const ts = iso(e.timestamp);
    if (ts) { out.firstTs ??= ts; out.lastTs = ts; }
    if (str(e.cwd)) out.cwd = storable(str(e.cwd), 1000);
    if (str(e.gitBranch)) out.gitBranch = storable(str(e.gitBranch), 200);
    // Claude Code writes both again and again, so the last one counts.
    if (e.type === "custom-title") { named = oneLine(e.customTitle) ?? named; continue; }
    if (e.type === "ai-title") { called = oneLine(e.aiTitle) ?? called; continue; }
    if (e.type === "summary" && str(e.summary)) { summary = storable(str(e.summary), MAX_TITLE); continue; }
    const message = e.message as { role?: unknown; content?: unknown; model?: unknown } | undefined;
    // Before the side-chain check: a skill a sub-agent loaded was used in this project all the same.
    if (e.type === "assistant") asked.push(...skillCalls(message?.content));
    else if (e.type === "user") for (const call of failedCalls(message?.content)) failed.add(call);
    // The last of the three is Claude Code's own summary, which takes the place of what came before when a conversation gets too long.
    if (e.isSidechain === true || e.isMeta === true || e.isCompactSummary === true) continue;

    const uuid = storable(str(e.uuid), 80) || null;
    const said = e.type === "user" ? message?.content : sentMeanwhile(e);

    if (said !== undefined) {
      const u = readUser(said), reply = u.text || u.images.length ? "" : saidInResult(e), text = reply || u.text;
      if (!text && !u.images.length) continue;
      if (!reply && saysWhatFor(u.sent, e.origin)) firstPrompt ??= storable(askedIn(u.sent, MAX_TITLE).trim().replace(/\s+/g, " "), MAX_TITLE) || null;
      out.turns.push({ role: "user", text: clamp(text), tools: [], ts, uuid, images: u.images });
    } else if (e.type === "assistant" && message) {
      const model = str(message.model);
      if (model && model !== "<synthetic>") out.model = storable(model, 80);
      const a = readAssistant(message.content);
      if (!a.text && !a.tools.length) continue;
      const prev = out.turns[out.turns.length - 1];
      if (prev && prev.role === "assistant") {
        prev.text = clamp([prev.text, a.text].filter(Boolean).join("\n\n"));
        for (const t of a.tools) if (!prev.tools.includes(t) && prev.tools.length < MAX_TOOLS) prev.tools.push(t);
        prev.ts = ts ?? prev.ts;
      } else {
        out.turns.push({ role: "assistant", text: clamp(a.text), tools: a.tools, ts, uuid, images: [] });
      }
    }
  }
  // A skill that could not be loaded was not used (#card1564).
  // >>> WHY a call without an answer counts: a session is sent in pieces, and the answer can come with the next one. Most
  // calls work. A wrong name that is counted this way is not in the library, so no prompt names it.
  out.skills = [...new Set(asked.filter((a) => !failed.has(a.call)).map((a) => a.name))].slice(0, MAX_SESSION_SKILLS);
  out.title = named ?? called ?? summary ?? firstPrompt;
  out.titleRank = named ? 2 : called ? 1 : 0;
  return out;
}

/** Does `chunk` consist of whole lines? (It must end with a newline, or be empty.) */
export function endsOnLineBoundary(chunk: string): boolean {
  return chunk === "" || chunk.endsWith("\n");
}
