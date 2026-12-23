import "server-only";
import { DOC_RULE } from "./docs/rules";
import { benchReminder, standingRules, type RuledProject } from "./standingRules";
import { createHash } from "node:crypto";
import { SKILL_LIMITS } from "./skills/contract";
import { skillsBriefBlock } from "./skills/forModel";
import { listSkills } from "./skills/service";
import { getDocStore, getStore } from "./store";
import { AGENT_STATE } from "./store/collections";
import { projectWork } from "./boardWork";
import { connectedRefs } from "./connections";
import { memoryInForce, newestNotes } from "./projectMemory";
import { sopInForce } from "./projectSop";
import { listSessions } from "./claude/sessions";
import { frameworkLabel } from "./frameworks";
import { hasScope, type Principal } from "./auth/principal";
import type { HumanFeedback, Project, SopStep } from "./store/types";

/**
 * What Claude Code is told about a project — automatically, by the hooks the device agent
 * installs. This is the answer to "it must never forget the SOP".
 *
 * >>> WHY it has to be pushed, not fetched: a standing instruction that the model must remember
 * to look up is forgotten exactly when it matters — after a long session, when the context has
 * been compacted and the instruction went with it. So the SOP reaches the model three ways, none
 * of which depend on it remembering anything:
 *   1. `text`   — injected when a session STARTS, RESUMES, or comes back from a COMPACTION
 *                 (the SessionStart hook fires for all three). The whole standing brief.
 *   2. `digest` — re-injected on EVERY prompt (UserPromptSubmit). The SOP as one-liners, plus
 *                 anything the person said on a card since the last prompt.
 *   3. `sopMarkdown` — written by the agent to `.phd/SOP.md` and imported from the project's
 *                 CLAUDE.md, which Claude Code keeps in context always — on every machine, even
 *                 one where the hooks are not installed.
 *
 * >>> BUDGETS ARE HARD LIMITS. Claude Code caps what a hook may add (10,000 characters); a brief
 * over the cap is cut off wherever it happens to end. So the pieces are sized HERE, in priority
 * order — the SOP first and in full, then what the person is waiting on, then the rest.
 * The names of the published skills come LAST and only fill what is left (`skillsBriefBlock`).
 *
 * >>> RESTRICTION: everything in the brief is text people and tools wrote into the dashboard.
 * It is flattened to plain text (no HTML) and each item is clamped, so one enormous card cannot
 * push the SOP out of the budget.
 */

export const TEXT_BUDGET = 9500;
/** Room for the line that says the text was cut. */
const CUT_NOTE_ROOM = 60;
export const DIGEST_BUDGET = 900;

export type BriefEvent = "start" | "resume" | "compact" | "prompt";

export interface AgentBriefing {
  project: { id: string; ref: string; name: string; framework: string | null; frappeApp: string | null };
  /** changes when any SOP step changes — the agent rewrites `.phd/SOP.md` when it does */
  sopHash: string;
  text: string;
  digest: string;
  feedback: HumanFeedback[];
  sopMarkdown: string;
}

const plain = (s: string | null | undefined): string =>
  (s ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|li|div|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

const oneLine = (s: string | null | undefined, max: number): string => {
  const t = plain(s).replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

function ago(iso: string, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}

/** Covers everything `sopFile` writes that can change: its title, the steps and the standing rules of this project. */
export function sopHashOf(steps: Pick<SopStep, "text" | "dirRef" | "skillRef">[], project: Pick<Project, "name" | "ref"> & RuledProject): string {
  const h = createHash("sha256").update([project.name, project.ref, ...standingRules(project)].join("\u0001"));
  for (const s of steps) h.update(`${s.text}\u0000${s.dirRef ?? ""}\u0000${s.skillRef ?? ""}\u0001`);
  return h.digest("hex").slice(0, 16);
}

const stepLine = (s: Pick<SopStep, "text" | "dirRef" | "skillRef">, i: number, max: number): string =>
  `${i + 1}. ${oneLine(s.text, max)}${s.dirRef ? ` (in ${s.dirRef})` : ""}${s.skillRef ? ` [skill: ${s.skillRef}]` : ""}`;

/* The least of a step that still says what it is about, and the number, dot, space and line break around it.
   A reminder is dropped before steps get shorter than MIN_STEP. LEAST_STEP is the end: a few words. */
const MIN_STEP = 40, LEAST_STEP = 16, STEP_FRAME = 5;

/**
 * The SOP, numbered, within `budget` characters.
 * >>> Every step is ALWAYS present. When the full text does not fit, each step is shortened to an
 * equal share rather than dropping the last ones — a missing step reads as "there is no such rule".
 * The last ones are an app's own steps. When not even a few words of each fit, the end says so.
 */
export function sopBlock(steps: Pick<SopStep, "text" | "dirRef" | "skillRef">[], budget: number): string {
  if (!steps.length) return "";
  const full = steps.map((s, i) => stepLine(s, i, 100_000)).join("\n");
  if (full.length <= budget) return full;
  // Shortened lines carry the rule only: the `[skill: …]` / `(in …)` suffixes would take a third
  // of each line, and the full SOP (with them) is already in context from the session start.
  const per = Math.max(LEAST_STEP, Math.floor(budget / steps.length) - STEP_FRAME);
  const lines = steps.map((s, i) => `${i + 1}. ${oneLine(s.text, per)}`);
  if (lines.join("\n").length <= budget) return lines.join("\n");
  const rest = (from: number) => `Steps ${from} to ${steps.length}: phd_list_sop`;
  let n = lines.length;
  while (n > 0 && [...lines.slice(0, n), rest(n + 1)].join("\n").length > budget) n--;
  return [...lines.slice(0, n), rest(n + 1)].join("\n");
}

/** The content of `.phd/SOP.md` — the copy CLAUDE.md imports, so it is in context on every machine. */
export function sopFile(project: Pick<Project, "name" | "ref"> & RuledProject, steps: Pick<SopStep, "text" | "dirRef" | "skillRef">[]): string {
  return [
    `<!-- Managed by the PhD Engineer dashboard (phd). Edit the SOP there, not here — this file is rewritten. -->`,
    `# Standing operating procedure — ${project.name} (#${project.ref})`,
    ``,
    `Follow every step for every change in this project. This is the owner's standing instruction;`,
    `it does not need to be repeated in a prompt to apply.`,
    ``,
    steps.length ? steps.map((s, i) => stepLine(s, i, 4000)).join("\n") : `_No SOP steps are set for this project yet._`,
    ``,
    ...standingRules(project).flatMap((rule) => [rule, ``]),
    `## How work is tracked`,
    ``,
    `- Every piece of work is a card on the project's board, tagged **task** or **bug**. Before`,
    `  starting, find the card (\`phd_get_board\`) or create it (\`phd_add_card\`).`,
    `- Move the card as you go (\`phd_move_card\`): Working on it → Testing → UAT. Never move a card`,
    `  to Done yourself — the person does that after checking.`,
    `- Log what you did and why (\`phd_log\`), and record anything a future session must know`,
    `  (\`phd_add_memory\`).`,
    ``,
  ].join("\n");
}

interface AgentState { feedbackSeenAt?: string; /** `countHumanNotes()` when this was written */ notes?: number; expireAt?: string }

/**
 * Who is being briefed, as the key its "already shown" state is kept under — or null when this
 * caller may not record anything.
 * >>> RULE: a read-scope call NEVER writes seen-state. Marking feedback as delivered changes what
 * a live Claude session is told next, so it is a write, whatever HTTP verb carries it.
 * >>> The state is kept PER CALLER (the token, else the person): another caller asking with the
 * same session id — a different token, an MCP connection — only ever moves its own copy, never
 * the one the session's own hooks read.
 */
export function briefedAs(p: Principal): string | null {
  if (!hasScope(p, "write")) return null;
  return p.tokenId ? `token:${p.tokenId}` : p.userId ? `user:${p.userId}` : p.kind;
}

/** Document id of one caller's state for one session (a digest: both parts are free text). */
const stateId = (sessionId: string, seenBy: string): string =>
  `s${createHash("sha256").update(`${sessionId}\u0000${seenBy}`).digest("hex").slice(0, 40)}`;

/**
 * Feedback the person left on cards that this session has not been shown yet. When `seenBy` is
 * given, marks it shown for that caller; without it nothing is written.
 *
 * >>> WHY `read` is a function: finding the feedback reads every card of the project, and this runs
 * on every prompt. Nobody has left a note since the last prompt when the count of notes is the same,
 * and then nothing is read (#card1354).
 * >>> RULE: the count is taken BEFORE the feedback is read. A note that arrives in between is then
 * read twice at worst. The other way round it would be counted as seen and never shown.
 * >>> RULE: when the read fails nothing is recorded, so the next prompt asks again.
 */
async function freshFeedback(projectId: string, sessionId: string | null, seenBy: string | null, read: () => Promise<HumanFeedback[]>): Promise<HumanFeedback[]> {
  if (!sessionId || !/^[A-Za-z0-9._-]{8,120}$/.test(sessionId)) return (await read().catch(() => [])).slice(0, 3);
  const docs = await getDocStore();
  const id = seenBy ? stateId(sessionId, seenBy) : null;
  const [state, notes] = await Promise.all([
    id ? docs.get<AgentState>(AGENT_STATE, id).catch(() => null) : null,
    (await getStore()).countHumanNotes().catch(() => null),
  ]);
  if (state && notes !== null && state.notes === notes) return [];
  const all = await read().catch(() => null);
  if (!all) return [];
  // A session that has never been briefed sees the last day's feedback, not the project's whole history.
  const since = state?.feedbackSeenAt ?? new Date(Date.now() - 86_400_000).toISOString();
  const fresh = all.filter((f) => f.createdAt > since);
  const newest = all[0]?.createdAt;
  if (id && (!state || state.notes !== notes || (newest && newest > since))) {
    await docs.set(AGENT_STATE, id, { projectId, sessionId, notes: notes ?? undefined, feedbackSeenAt: newest && newest > since ? newest : since, expireAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }).catch(() => {});
  }
  return fresh;
}

const feedbackLine = (f: HumanFeedback, max: number): string => `- on "${oneLine(f.cardTitle, 60)}": ${oneLine(f.note, max)}`;

/** What every prompt gets: the steps as one-liners, and what the person wrote since the last one. */
function digestOf(project: Project, steps: SopStep[], fresh: HumanFeedback[]): string {
  let digestHead = `[PhD Engineer] ${project.name} (#${project.ref}) — standing SOP, follow every step:\n${DOC_RULE}`;
  const digestTail = fresh.length
    ? `\nNew from the person:\n${fresh.slice(0, 2).map((f) => feedbackLine(f, 140)).join("\n")}`
    : "";
  let sopRoom = DIGEST_BUDGET - digestHead.length - digestTail.length - 2;
  // The reminder gives way to the steps and to what the person just wrote: `.phd/SOP.md` holds the full rule.
  const reminder = benchReminder(project);
  if (reminder && sopRoom - reminder.length - 1 >= steps.length * (MIN_STEP + STEP_FRAME)) {
    digestHead += `\n${reminder}`;
    sopRoom -= reminder.length + 1;
  }
  return (steps.length
    ? `${digestHead}\n${sopBlock(steps, Math.max(120, sopRoom))}${digestTail}`
    : `[PhD Engineer] ${project.name} (#${project.ref}) — track work as board cards (phd_add_card / phd_move_card) and log what you do (phd_log).\n${DOC_RULE}${digestTail}`
  ).slice(0, DIGEST_BUDGET);
}

/**
 * The digest alone, for the hook that runs on every prompt. Null when there is no such project.
 * >>> RESTRICTION: read nothing here that the digest does not show. The whole brief reads every card
 * of the project, and on a large one each prompt cost 5,000 billed reads (#card1354).
 */
export async function promptDigest(projectId: string, opts: { app?: string | null; sessionId?: string | null; seenBy?: string | null } = {}): Promise<string | null> {
  const store = await getStore();
  const project = await store.getProject(projectId);
  if (!project) return null;
  const [sop, fresh] = await Promise.all([
    sopInForce(store, projectId, opts.app?.trim() || null),
    freshFeedback(projectId, opts.sessionId ?? null, opts.seenBy ?? null, () => store.listHumanFeedback(projectId, 20)),
  ]);
  return digestOf(project, sop.all, fresh);
}

/**
 * `seenBy` — from `briefedAs(caller)`: given, the feedback shown now is recorded as seen by that
 * caller in that session; absent (a read-only caller, or no caller at all), nothing is recorded.
 */
export async function agentBriefing(projectId: string, opts: { app?: string | null; sessionId?: string | null; event?: BriefEvent; seenBy?: string | null } = {}): Promise<AgentBriefing | null> {
  const store = await getStore();
  const project = await store.getProject(projectId);
  if (!project) return null;
  const app = opts.app?.trim() || null;
  const event = opts.event ?? "start";

  const reading = projectWork(store, projectId, app).catch(() => null);
  let notes: Promise<HumanFeedback[]> | null = null;
  const readFeedback = () => (notes ??= reading.then((w) => store.listHumanFeedback(projectId, 20, w?.boards)));
  const [sop, memory, work, fresh, refs, sessions, skills] = await Promise.all([
    // >>> RULE: no fallback here. An empty list says "this project has no SOP", and the agent would
    // write that over `.phd/SOP.md`. When this read fails the request fails, and the file stays.
    sopInForce(store, projectId, app),
    memoryInForce(store, projectId, app).catch(() => ({ own: [], shared: [] })),
    reading,
    freshFeedback(projectId, opts.sessionId ?? null, opts.seenBy ?? null, readFeedback),
    connectedRefs(project, app).catch(() => []),
    listSessions({ projectId, limit: 6 }).catch(() => []),
    // Published skills only — what a read-only caller sees. A skill that still waits for the owner is never named to a model.
    listSkills({ state: "published" }, { canWrite: false, canPublish: false }).then((r) => r.skills).catch(() => []),
  ]);
  const feedback = await readFeedback().catch(() => [] as HumanFeedback[]);
  const steps = sop.all;
  // The file is one per checkout and a bench has many apps, so both follow the shared part only.
  const sopHash = sopHashOf(sop.shared, project);

  const digest = digestOf(project, steps, fresh);

  /* ── text: session start / resume / after compaction ── */
  const parts: string[] = [];
  const lead = event === "compact"
    ? "Your context was just compacted. This is the standing brief again — it still applies in full."
    : event === "resume"
      ? "This session was resumed. The standing brief, as it is now:"
      : "This folder is a project tracked in the PhD Engineer dashboard. The standing brief:";
  parts.push(
    `# ${project.name} (#${project.ref})${app ? ` · app ${app}` : ""}${project.framework ? ` — ${frameworkLabel(project.framework)}` : ""}`,
    lead,
    `Track every piece of work as a board card tagged task or bug (phd_add_card, phd_move_card: Working on it → Testing → UAT; the person moves it to Done). Log what you do and why (phd_log). Record what a future session must know (phd_add_memory).`,
  );

  parts.push(...standingRules(project), "Use phd context show to read the project snapshot. Refresh it with phd context sync.");
  if (steps.length) parts.push(`\n## SOP — follow every step, for every change\n${sopBlock(steps, 5200)}`);
  else parts.push(`\n## SOP\nNo SOP steps are set for this project yet.`);

  if (fresh.length || feedback.length) {
    const show = (fresh.length ? fresh : feedback).slice(0, 5);
    parts.push(`\n## ${fresh.length ? "New from the person (act on this first)" : "Recent feedback from the person"}\n${show.map((f) => feedbackLine(f, 300)).join("\n")}`);
  }

  if (work?.open.length) {
    // In-progress lanes first: what is being worked on matters more than the backlog.
    const rank = (lane: string) => (/work|progress|doing/i.test(lane) ? 0 : /test|review|uat/i.test(lane) ? 1 : 2);
    const cards = [...work.open].sort((a, b) => rank(a.lane) - rank(b.lane)).slice(0, 15);
    parts.push(
      `\n## Open cards (${work.open.length}: ${work.bugs} bug${work.bugs === 1 ? "" : "s"}, ${work.tasks} task${work.tasks === 1 ? "" : "s"})\n` +
      cards.map((c) => `- #${c.ref ?? c.id} [${c.kind ?? "card"}${c.priority ? `, ${c.priority}` : ""}] (${c.lane}) ${oneLine(c.title, 100)}`).join("\n") +
      (work.open.length > cards.length ? `\n- … ${work.open.length - cards.length} more — phd_get_board` : ""),
    );
  }

  const memoryBlock = (max: number): string => {
    const notes = newestNotes(memory, max);
    const list = (of: typeof notes.own) => of.map((m) => `- ${oneLine(m.content, 240)}`).join("\n");
    // Said in words, because a note that holds for one app only is wrong anywhere else.
    const lines = notes.own.length
      ? [`For ${app} only:`, list(notes.own), ...(notes.shared.length ? ["For the whole bench:", list(notes.shared)] : [])]
      : [list(notes.shared)];
    const left = memory.own.length + memory.shared.length - notes.own.length - notes.shared.length;
    if (left) lines.push(`- … ${left} more — phd_list_memory`);
    return `\n## Memory (what earlier sessions recorded)\n${lines.join("\n")}`;
  };
  if (memory.own.length || memory.shared.length) {
    // >>> WHY sized here and not left to the cut at the end: the bench's notes come last, so a cut takes them
    // first. With fewer lines it is the app's older notes that go (projectMemory.ts).
    const room = TEXT_BUDGET - CUT_NOTE_ROOM - parts.join("\n").length - 1;
    let lines = 12;
    while (lines > 1 && memoryBlock(lines).length > room) lines--;
    parts.push(memoryBlock(lines));
  }

  const others = sessions.filter((s) => s.id !== opts.sessionId).slice(0, 3);
  if (others.length) {
    parts.push(
      `\n## Recent Claude Code sessions on this project\n` +
      others.map((s) => `- ${s.deviceName ?? "another device"}, ${ago(s.lastActivityAt)}: ${oneLine(s.title, 90) || "(untitled)"} — phd_get_session ${s.id}`).join("\n"),
    );
  }

  if (refs.length) {
    parts.push(`\n## Connected projects (say so when a change here needs one there)\n${refs.slice(0, 8).map((r) => `- ${r.name}${r.ref ? ` (${r.ref})` : ""}${r.role ? ` — ${oneLine(r.role, 60)}` : ""}${r.note ? `: ${oneLine(r.note, 120)}` : ""}`).join("\n")}`);
  }

  let text = parts.join("\n");
  // LAST and lowest priority: the names of the published skills. It only ever takes room that is
  // left over — it is sized to what remains, so it can never push anything above it out of the brief.
  const skillsRoom = Math.min(SKILL_LIMITS.briefChars, TEXT_BUDGET - text.length - 2);
  const skillsBlock = skillsRoom > 0 ? skillsBriefBlock(skills, skillsRoom) : "";
  if (skillsBlock) text += `\n\n${skillsBlock}`;
  if (text.length > TEXT_BUDGET) text = `${text.slice(0, TEXT_BUDGET - CUT_NOTE_ROOM).trimEnd()}\n… (cut to fit — phd_project_context has the rest)`;

  return {
    project: { id: project.id, ref: project.ref, name: project.name, framework: project.framework, frappeApp: project.frappeApp },
    sopHash, text, digest, feedback: fresh.length ? fresh : feedback.slice(0, 5),
    sopMarkdown: sopFile(project, sop.shared),
  };
}
