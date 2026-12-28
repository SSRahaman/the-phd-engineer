import { activeFirst, countLanes } from "./boardLanes";
import type { GitRepoState } from "./deviceData";
import { MAX_RESULT_CHARS } from "./mcp/rpc";
import type { projectContext } from "./projectContext";
import { notesInOrder } from "./projectMemory";
import { PROMPT_UNREAD } from "./promptTemplate";

/**
 * A project's context as Claude gets it from `phd_project_context`.
 *
 * >>> WHY not the route's whole answer: an answer to a model is cut at MAX_RESULT_CHARS, and the file index of
 * a real repository alone is longer (98,000 and 205,000 characters). Claude got a file tree, and no SOP, no
 * note from the person, no open card and no memory.
 * >>> RULE: what goes in is decided here, never by the cut. A list holds its first entries, each of them whole
 * unless it is very long. `leftOut` names the rest and the tool that gives it.
 */
export type Context = NonNullable<Awaited<ReturnType<typeof projectContext>>>;

/** Room for each list, in characters. The first lists get theirs first when a project's rules are long. */
const ROOM = { humanFeedback: 6_000, openWork: 10_000, memory: 16_000, recentLog: 8_000, roadmap: 4_000 };
/** The most of one entry: a person's note can be 40,000 characters, and a list of one entry that does not fit is no list. */
const LONGEST = 2_000;
/** The most of one text of the project (setup guide, philosophies) and of each half of its prompt. They have no limit of their own. */
const LONGEST_TEXT = 4_000, LONGEST_PROMPT = 12_000;
/** The most of the text about the group. More than the prompt has of it (connections.ts), and less than would cost the list of its projects. */
const LONGEST_SHARED = 6_000;
/** What a computer read from the code. Only the libraries were read for this answer (`list` in projectContext.ts). */
const INDEX = new Set(["dirTree", "depGraph", "docs", "libraries"]);
/** A part nobody can shorten by its entries is left out above this. */
const LONGEST_PART = 8_000;

/** Characters of a value inside the answer, which is indented by one (`toolText`). */
const size = (value: unknown): number => JSON.stringify({ x: value }, null, 1).length;
const short = <T extends string | null>(text: T, most = LONGEST) => (text && text.length > most ? `${text.slice(0, most)}…` : text);

export function contextForModel(ctx: Context, room = MAX_RESULT_CHARS) {
  const project = Object.fromEntries(Object.entries(ctx.project).filter(([name]) => !INDEX.has(name)).map(([name, value]) => [name, typeof value === "string" ? short(value, LONGEST_TEXT) : value]));
  const workPrompt = ctx.workPrompt && { before: short(ctx.workPrompt.before, LONGEST_PROMPT), skills: ctx.workPrompt.skills, after: short(ctx.workPrompt.after, LONGEST_PROMPT) };
  const group = ctx.group && { ...ctx.group, description: short(ctx.group.description, LONGEST_SHARED) };
  const { log, changed, committedDiff, ...repo } = (ctx.git?.repo ?? {}) as Partial<GitRepoState>;
  const leftOut: Record<string, string> = {
    boards: "the cards: phd_get_board. One card with its description: phd_get_card",
    ...(ctx.project.indexedAt && { project: "its pages, folders, libraries and the graph of its features: phd_get_project" }),
    ...(!ctx.workPrompt ? { workPrompt: PROMPT_UNREAD } : JSON.stringify(workPrompt) !== JSON.stringify(ctx.workPrompt) && { workPrompt: "the end of a long part: phd_work_prompt" }),
    ...(group?.description !== ctx.group?.description && { group: "the end of what its projects share: a person sees it on the project's page, under Connected projects" }),
    ...((log?.length || changed?.length || committedDiff) && { git: "the commits and the changed files: phd_git_status" }),
  };

  const parts: Record<string, unknown> = {
    documentationInstruction: ctx.documentationInstruction,
    summary: { ...ctx.summary, lastLog: undefined }, // the first entry of the log says it
    sop: ctx.sop,
    workPrompt,
    project,
    git: ctx.git && { ...ctx.git, repo: ctx.git.repo && repo },
    recommendedSkills: ctx.recommendedSkills,
    boards: ctx.boards.map(({ cards, columns, ...board }) => ({ ...board, lanes: countLanes(columns, cards) })),
  };
  const whole = { group, connected: ctx.connected, frappeApps: ctx.frappeApps, rust: ctx.rust };
  for (const name of ["group", "connected", "frappeApps", "rust"] as const) {
    if (size(whole[name]) <= LONGEST_PART) parts[name] = whole[name];
    else leftOut[name] = "too long for this answer: a person sees it on the project's page";
  }

  let left = room - size(parts) - size(leftOut) - 1_000;
  /** The first entries that fit, and a line about the others. */
  const first = <T>(name: keyof typeof ROOM, entries: T[], others: string): T[] => {
    let end = 0;
    for (let used = 0; end < entries.length; end++) if ((used += size([entries[end]])) > Math.min(ROOM[name], left)) break;
    if (end < entries.length) leftOut[name] = `${entries.length - end} more: ${others}`;
    left -= size(entries.slice(0, end));
    return entries.slice(0, end);
  };
  const open = new Map(ctx.openWork.map((c) => [c.id, c]));
  const notes = notesInOrder({ own: ctx.memory.filter((m) => m.appRef), shared: ctx.memory.filter((m) => !m.appRef) });
  const lists = {
    humanFeedback: first("humanFeedback", ctx.humanFeedback.map((f) => ({ ...f, note: short(f.note) })), "phd_card_history of the card has every note"),
    openWork: first("openWork", ctx.boards.flatMap((b) => activeFirst(b.columns, b.cards)).flatMap((c) => open.get(c.id) ?? []), "phd_get_board"),
    memory: first("memory", notes.map((m) => ({ ...m, content: short(m.content) })), "phd_list_memory"),
    recentLog: first("recentLog", ctx.recentLog.map((l) => ({ ...l, action: short(l.action) })), "phd_list_log"),
    roadmap: first("roadmap", ctx.roadmap.map((r) => ({ ...r, detail: short(r.detail) })), "on the project's Roadmap tab"),
  };

  // >>> The most needed first: should a project's rules alone be too long, the cut takes the end.
  const { documentationInstruction, sop, workPrompt: prompt, ...others } = parts;
  const { humanFeedback, openWork, ...records } = lists;
  return { documentationInstruction, leftOut, humanFeedback, sop, workPrompt: prompt, openWork, cardsWithoutApp: ctx.cardsWithoutApp, ...others, ...records };
}
