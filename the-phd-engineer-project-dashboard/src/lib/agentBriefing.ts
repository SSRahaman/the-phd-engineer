import "server-only";
import { DOC_RULE } from "./docs/rules";
import { benchReminder, standingRules, type RuledProject } from "./standingRules";
import { createHash } from "node:crypto";
import { cardScope, textScope } from "./appScope";
import { stripTags } from "./longText";
import { SKILL_LIMITS } from "./skills/contract";
import { skillsBriefBlock } from "./skills/forModel";
import { listSkills } from "./skills/service";
import { usedSkills } from "./skills/used";
import { getDocStore, getStore } from "./store";
import { AGENT_STATE } from "./store/collections";
import { appsForBrief, withNews } from "./appApi";
import { ACCEPTED } from "./boardLanes";
import { inHandFirst, noAppLine, projectWork } from "./boardWork";
import { connectionsOf, NO_CONNECTIONS } from "./connections";
import { memoryInForce, newestNotes } from "./projectMemory";
import { sopInForce } from "./projectSop";
import { isHtml, textWords } from "./sanitize";
import { chosenAccount } from "./services";
import { listSessions } from "./claude/sessions";
import { frameworkLabel } from "./frameworks";
import { hasScope, signInKey, type Principal } from "./auth/principal";
import { cut } from "./search/text";
import type { HumanFeedback, Project, SopStep } from "./store/types";
import { withNames } from "./whoDidIt";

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
  /**
   * `gitAccount`: the login name of the account chosen for the project, or for the app this brief is about. Null when none is.
   * `gitRepository`: the repository it was chosen for, like `github.com/demo-work/backend`. A folder in another one is not meant.
   */
  project: { id: string; ref: string; name: string; framework: string | null; frappeApp: string | null; gitAccount: string | null; gitRepository: string | null };
  /** changes when any SOP step changes — the agent rewrites `.phd/SOP.md` when it does */
  sopHash: string;
  text: string;
  digest: string;
  feedback: HumanFeedback[];
  sopMarkdown: string;
}

const oneLine = (s: string | null | undefined, max: number): string => {
  const t = textWords(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${cut(t, max - 1).trimEnd()}…` : t;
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
  // The file of a Markdown rule with `<card>` in it was written without that word before #card1660. Only such a file is due again.
  if (steps.some((s) => !isHtml(s.text) && stripTags(s.text) !== s.text)) h.update("whole");
  return h.digest("hex").slice(0, 16);
}

const stepLine = (s: Pick<SopStep, "text" | "dirRef" | "skillRef">, i: number, max: number): string =>
  `${i + 1}. ${oneLine(s.text, max)}${s.dirRef ? ` (in ${s.dirRef})` : ""}${s.skillRef ? ` [skill: ${s.skillRef}]` : ""}`;

/* The least of a step that still says what it is about, and the number, dot, space and line break around it.
   A reminder is dropped before steps get shorter than MIN_STEP. LEAST_STEP is the end: a few words. */
const MIN_STEP = 40, LEAST_STEP = 16, STEP_FRAME = 5;
/** Room for the steps in a digest that also holds notes. The brief and `.phd/SOP.md` have them in full. */
const LEAST_SOP = 60;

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

interface AgentState {
  /** Notes up to this time were in two answers. They are not shown again. */
  feedbackSeenAt?: string;
  /** Notes up to this time were in one answer. */
  offeredAt?: string;
  /** `countHumanNotes()` when every note had been shown, and the time of that look. */
  notes?: number;
  lookedAt?: string;
  expireAt?: string;
}
/** The most of the text about the group in a brief. */
const SHARED_CHARS = 600;
/** How many notes one digest and one brief show. The rest come with the next prompt. */
const DIGEST_NOTES = 2, BRIEF_NOTES = 5;
/**
 * >>> RULE: all notes are asked for. The store gives the newest, and Claude is told the oldest first: with a
 * limit of 20, the note under 20 newer ones was never told and counted as told. Every row is read either way.
 */
const ALL_NOTES = Infinity;
/** How long an unchanged count is taken as "nothing new". It bounds the harm of a note nobody counted. */
const TRUST_COUNT_MS = 15 * 60_000;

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
  return hasScope(p, "write") ? signInKey(p) : null;
}

/** Document id of one caller's state for one session in one project (a digest: the parts are free text). */
const stateId = (projectId: string, sessionId: string, seenBy: string): string =>
  `s${createHash("sha256").update(`${projectId}\u0000${sessionId}\u0000${seenBy}`).digest("hex").slice(0, 40)}`;

interface News {
  /** What a person wrote on cards that this session was never shown, the oldest first. */
  notes: Shown[];
  /** What was in one answer already, the oldest first. */
  again: Shown[];
  /** False for a caller without a session, or one that only reads: nothing is recorded for it. */
  recorded: boolean;
  /** Record what an answer with room for `max` notes showed (`shown`). */
  told(max: number): Promise<void>;
}

/**
 * What an answer with room for `max` notes shows: new ones first, and the others where there is room left.
 * A caller nothing is recorded for gets the newest: the oldest first would show it the same ones for ever.
 */
const shown = ({ notes, again, recorded }: Pick<News, "notes" | "again" | "recorded">, max: number) => {
  if (!recorded) return { first: notes.slice(-max), second: [], more: 0 };
  const first = notes.slice(0, max);
  return { first, second: again.slice(0, max - first.length), more: notes.length - first.length };
};

/**
 * What a person wrote since this session was last told.
 *
 * >>> WHY every note is shown twice: an answer can get lost, or come after the hook has stopped waiting
 * (4 s, and a sleeping server needs longer to start). Nobody hears of it: Cloud Run does not tell the
 * server that the caller has gone (https://docs.cloud.google.com/run/docs/troubleshooting). A note that
 * counted as shown after one answer then never reached Claude, and the person believed it had.
 * >>> WHY `read` is a function: finding the feedback reads every card of the project, and this runs
 * on every prompt. Nobody has left a note since the last prompt when the count of notes is the same,
 * and then nothing is read (#card1354).
 * >>> RULE: the count is taken BEFORE the feedback is read. A note that arrives in between is then
 * read once more at worst. The other way round it would be counted as seen and never shown.
 * >>> RULE: `told` is called last, when nothing can fail any more.
 */
async function newsFor(projectId: string, sessionId: string | null, seenBy: string | null, read: () => Promise<HumanFeedback[]>): Promise<News> {
  const quiet = (notes: HumanFeedback[] = []): News => ({ notes: acceptedTogether(notes), again: [], recorded: false, told: async () => {} });
  if (!sessionId || !/^[A-Za-z0-9._-]{8,120}$/.test(sessionId)) return quiet((await read().catch(() => [])).slice(0, 3).reverse());
  const docs = await getDocStore();
  const id = seenBy ? stateId(projectId, sessionId, seenBy) : null;
  const [state, count] = await Promise.all([
    id ? docs.get<AgentState>(AGENT_STATE, id).catch(() => null) : null,
    (await getStore()).countHumanNotes().catch(() => null),
  ]);
  const now = Date.now();
  if (state?.lookedAt && count !== null && state.notes === count && now - Date.parse(state.lookedAt) < TRUST_COUNT_MS) return quiet();
  const all = await read().catch(() => null);
  if (!all) return quiet();
  // A session that has never been briefed sees the last day's feedback, not the project's whole history.
  const since = state?.feedbackSeenAt ?? new Date(now - 86_400_000).toISOString(), offered = state?.offeredAt ?? since;
  const unseen = all.filter((f) => f.createdAt > since).reverse();
  if (!id) return quiet(unseen);
  const news = { notes: acceptedTogether(unseen.filter((f) => f.createdAt > offered)), again: acceptedTogether(unseen.filter((f) => f.createdAt <= offered)), recorded: true };
  const told = async (max: number) => {
    const { first, second } = shown(news, max), nothingLeft = !first.length && second.length === news.again.length;
    await docs.set(AGENT_STATE, id, {
      projectId, sessionId, feedbackSeenAt: second.at(-1)?.createdAt ?? since, offeredAt: first.at(-1)?.createdAt ?? offered,
      ...(nothingLeft && count !== null && { notes: count, lookedAt: new Date(now).toISOString() }),
      expireAt: new Date(now + 30 * 86_400_000).toISOString(),
    } satisfies AgentState & { projectId: string; sessionId: string }).catch(() => {});
  };
  return { ...news, told };
}

/** A note as one answer shows it. `also`: this many more cards were accepted right after this one. */
type Shown = HumanFeedback & { also?: number };

/**
 * Cards accepted one after another without a word, as one note.
 * >>> WHY: an evening of review can accept 300 cards. One line for each of them would keep the one card
 * that was sent back waiting for 150 prompts. >>> RULE: whoever accepted them. Two people take turns, and
 * then the line names nobody (#card1676).
 */
function acceptedTogether(notes: HumanFeedback[]): Shown[] {
  const out: Shown[] = [];
  for (const f of notes) {
    const last = out.at(-1);
    if (f.note === ACCEPTED && last?.note === ACCEPTED) out[out.length - 1] = { ...last, person: f.person === last.person ? f.person : null, createdAt: f.createdAt, also: (last.also ?? 0) + 1 };
    else out.push(f);
  }
  return out;
}

/** `person`: a colleague of the one this Claude works for (whoDidIt.ts). The title gives way to the name: the line may not get longer, or the digest is cut. */
const feedbackLine = (f: Shown, max: number): string => {
  const who = f.person ? `${oneLine(f.person, 24)} ` : "";
  return `- ${who}on "${oneLine(f.cardTitle, 60 - who.length)}"${f.also ? ` and ${f.also} more` : ""}: ${oneLine(f.note, max)}`;
};
/** The notes one answer shows, under a heading for the new ones and one for those it repeats. */
function newsBlocks(news: News, max: number, chars: number, heading: string): string[] {
  const { first, second, more } = shown(news, max);
  const block = (title: string, notes: Shown[], width: number, end: string[] = []) =>
    notes.length ? [[title, ...notes.map((f) => feedbackLine(f, width)), ...end].join("\n")] : [];
  return [
    ...block(heading, first, chars, more ? [`- … ${more} more, with your next prompt`] : []),
    // Shorter: it is there for a session that never saw the first one, and the card has the whole text.
    ...block("Shown once before, in case it did not reach you:", second, chars / 2),
  ];
}

/** What every prompt gets: the steps as one-liners, and what the person wrote since the last one. `app` as in `benchReminder`. */
function digestOf(project: Project, app: string | null | undefined, steps: SopStep[], news: News): string {
  let digestHead = `[PhD Engineer] ${project.name} (#${project.ref}) — standing SOP, follow every step:\n${DOC_RULE}`;
  // A note counts as shown, so all of them have to fit: long ones are shortened, and the end is never cut off.
  let digestTail = "", sopRoom = 0;
  for (let width = 140; width >= 40; width -= 10) {
    digestTail = newsBlocks(news, DIGEST_NOTES, width, "New from the person:").map((b) => `\n${b}`).join("");
    sopRoom = DIGEST_BUDGET - digestHead.length - digestTail.length - 2;
    if (sopRoom >= LEAST_SOP) break;
  }
  // The reminder gives way to the steps and to what the person just wrote: `.phd/SOP.md` holds the full rule.
  const reminder = benchReminder(project, app);
  if (reminder && sopRoom - reminder.length - 1 >= steps.length * (MIN_STEP + STEP_FRAME)) {
    digestHead += `\n${reminder}`;
    sopRoom -= reminder.length + 1;
  }
  return cut(steps.length
    ? `${digestHead}\n${sopBlock(steps, Math.max(LEAST_SOP, sopRoom))}${digestTail}`
    : `[PhD Engineer] ${project.name} (#${project.ref}) — track work as board cards (phd_add_card / phd_move_card) and log what you do (phd_log).\n${DOC_RULE}${digestTail}`
  , DIGEST_BUDGET).toWellFormed();
}

/**
 * The digest alone, for the hook that runs on every prompt. Null when there is no such project. `app`: null in the folder of
 * the bench itself, and left out when nobody knows where the session is.
 * >>> RESTRICTION: read nothing here that the digest does not show. The whole brief reads every card
 * of the project, and on a large one each prompt cost 5,000 billed reads (#card1354).
 */
export async function promptDigest(projectId: string, opts: Briefed & { app?: string | null } = {}): Promise<string | null> {
  const store = await getStore();
  const project = await store.getProjectInfo(projectId);
  if (!project) return null;
  const app = opts.app?.trim() || null;
  const [sop, news] = await Promise.all([
    textScope(project, app).then((place) => sopInForce(store, place)),
    newsFor(projectId, opts.sessionId ?? null, opts.seenBy ?? null, () => store.listHumanFeedback(projectId, ALL_NOTES).then((notes) => signed(opts.reader, notes))),
  ]);
  await news.told(DIGEST_NOTES);
  return digestOf(project, opts.app === undefined ? undefined : app, sop.all, news);
}

const signed = (reader: Principal | null = null, notes: HumanFeedback[]) => withNames(reader, notes, (f) => ["you", f.createdAt]);

/** Who is told, and in which session. */
interface Briefed {
  /** Whose Claude it is. A note of anybody else is told with their name; absent, nobody is named. */
  reader?: Principal | null;
  sessionId?: string | null;
  /**
   * From `briefedAs(caller)`: given, the feedback shown now is recorded as seen by that caller in that
   * session; absent (a read-only caller, or no caller at all), nothing is recorded.
   */
  seenBy?: string | null;
}

export async function agentBriefing(projectId: string, opts: Briefed & { app?: string | null; event?: BriefEvent } = {}): Promise<AgentBriefing | null> {
  const store = await getStore();
  const project = await store.getProjectInfo(projectId);
  if (!project) return null;
  const app = opts.app?.trim() || null, place = textScope(project, app);
  const event = opts.event ?? "start";

  const reading = place.then((p) => projectWork(store, projectId, cardScope(p))).catch(() => null);
  let notes: Promise<HumanFeedback[]> | null = null;
  const readFeedback = () => (notes ??= reading.then((w) => store.listHumanFeedback(projectId, ALL_NOTES, w?.boards)).then((all) => signed(opts.reader, all)));
  const [sop, memory, work, news, connected, sessions, skills, usedHere, git] = await Promise.all([
    // >>> RULE: no fallback here. An empty list says "this project has no SOP", and the agent would
    // write that over `.phd/SOP.md`. When this read fails the request fails, and the file stays.
    place.then((p) => sopInForce(store, p)),
    place.then((p) => memoryInForce(store, p)).catch(() => ({ own: [], shared: [] })),
    reading,
    newsFor(projectId, opts.sessionId ?? null, opts.seenBy ?? null, readFeedback),
    connectionsOf(project, app).catch(() => NO_CONNECTIONS).then(async ({ refs, shared }) => ({ ...(await withNews(projectId, refs)), shared })),
    listSessions({ projectId, limit: 6 }).catch(() => []),
    // Published skills only — what a read-only caller sees. A skill that still waits for the owner is never named to a model.
    listSkills({ state: "published" }, { canWrite: false, canPublish: false }).then((r) => r.skills).catch(() => []),
    usedSkills(projectId).then((u) => u.skills.map((s) => s.name)).catch(() => []),
    chosenAccount(project, app).catch(() => ({ account: null, repository: null })),
  ]);
  const feedback = await readFeedback().catch(() => [] as HumanFeedback[]);
  await news.told(event === "prompt" ? DIGEST_NOTES : BRIEF_NOTES);
  const steps = sop.all;
  // The file is one per checkout and a bench has many apps, so both follow the shared part only.
  const sopHash = sopHashOf(sop.shared, project);

  const digest = digestOf(project, app, steps, news);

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

  parts.push(...standingRules(project, app), "Use phd context show to read the project snapshot. Refresh it with phd context sync.");
  if (steps.length) parts.push(`\n## SOP — follow every step, for every change\n${sopBlock(steps, 5200)}`);
  else parts.push(`\n## SOP\nNo SOP steps are set for this project yet.`);

  const newest = newsBlocks(news, BRIEF_NOTES, 300, "## New from the person (act on this first)");
  if (newest.length) parts.push(...newest.map((b) => `\n${b}`));
  else if (feedback.length) parts.push(`\n## Recent feedback from the person\n${acceptedTogether(feedback).slice(0, BRIEF_NOTES).map((f) => feedbackLine(f, 300)).join("\n")}`);

  if (work?.open.length || work?.noApp.length) {
    const cards = inHandFirst(work.open).slice(0, 15), others = noAppLine(work.noApp);
    parts.push([
      `\n## Open cards (${work.open.length}: ${work.bugs} bug${work.bugs === 1 ? "" : "s"}, ${work.tasks} task${work.tasks === 1 ? "" : "s"})`,
      ...cards.map((c) => `- #${c.ref ?? c.id} [${c.kind ?? "card"}${c.priority ? `, ${c.priority}` : ""}] (${c.lane}) ${oneLine(c.title, 100)}`),
      ...(work.open.length > cards.length ? [`- … ${work.open.length - cards.length} more — phd_get_board`] : []),
      ...(others ? [`- ${others}`] : []),
    ].join("\n"));
  }

  // >>> WHY before the memory, which takes all the room that is left: behind it, a project with many notes never told Claude
  // what it is connected to, nor that a function it calls is gone (#card1670).
  const { refs, shared } = connected;
  if (refs.length) {
    const text = oneLine(shared, SHARED_CHARS);
    const line = (r: (typeof refs)[number]) => `- ${r.name}${r.ref ? ` (${r.ref})` : ""}${r.app ? `, app ${oneLine(r.app, 60)}` : ""}${r.role ? ` — ${oneLine(r.role, 60)}` : ""}${r.note ? `: ${oneLine(r.note, 120)}` : ""}`;
    parts.push([`\n## Connected projects (say so when a change here needs one there)`, ...refs.slice(0, 8).map(line), ...(text ? [`What this group shares: ${text}${text.endsWith("…") ? " (phd_project_context has more)" : ""}`] : []), ...appsForBrief(project, app, connected)].join("\n"));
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

  let text = parts.join("\n");
  // LAST and lowest priority: the names of the published skills. It only ever takes room that is
  // left over — it is sized to what remains, so it can never push anything above it out of the brief.
  const skillsRoom = Math.min(SKILL_LIMITS.briefChars, TEXT_BUDGET - text.length - 2);
  const skillsBlock = skillsRoom > 0 ? skillsBriefBlock(skills, skillsRoom, usedHere) : "";
  if (skillsBlock) text += `\n\n${skillsBlock}`;
  // Half an emoji in a stored text, which SQLite keeps, stops an older Claude Code: its whole conversation is refused from then on. So none leaves here (`toWellFormed`).
  if (text.length > TEXT_BUDGET) text = `${cut(text, TEXT_BUDGET - CUT_NOTE_ROOM).trimEnd()}\n… (cut to fit — phd_project_context has the rest)`;

  return {
    project: { id: project.id, ref: project.ref, name: project.name, framework: project.framework, frappeApp: project.frappeApp, gitAccount: git.account, gitRepository: git.repository },
    sopHash, text: text.toWellFormed(), digest, feedback: (news.notes.length ? news.notes : feedback).slice(0, BRIEF_NOTES),
    sopMarkdown: sopFile(project, sop.shared),
  };
}
