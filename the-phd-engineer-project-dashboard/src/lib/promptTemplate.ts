import "server-only";
import { createHash } from "node:crypto";
import { DOC_RULE } from "./docs/rules";
import { withStandingRules } from "./standingRules";
import { textScope, type TextScope } from "@/lib/appScope";
import { changeJsonObject, readJsonObject } from "@/lib/jsonObject";
import { getObjectStore, getStore } from "@/lib/store";
import { recommendSkills, STACK_SKILLS } from "@/lib/stackSkills";
import { connectedBlock, connectionsOf, type Connections } from "@/lib/connections";
import { appCodeRoot, benchRoot } from "@/lib/projectPaths";
import { memoryInForce } from "@/lib/projectMemory";
import { sopInForce } from "@/lib/projectSop";
import { NO_PROMPT_SKILLS, skillsToLoad, withSkillUpdate, type PromptSkills } from "@/lib/skills/refs";
import { publishedSkillNames } from "@/lib/skills/service";
import { usedSkills } from "@/lib/skills/used";
import { StaleDoc } from "@/lib/store/rows";
import type { MemoryEntry, Project, SopStep } from "@/lib/store/types";

/*
  THE STANDING PROMPT TEMPLATE — one per project, in three parts.

    §1  Before work starts   — what to read, load and honour. Auto-written when the
                               project is created, kept current by the AI, extended by
                               the user.
    §2  Requirements         — the actual ask: typed by the user, or filled in from a
                               task / bug / rework request.
    §3  When work is done    — what "done" means here: docs, tests, memory, the trail.

  >>> WHY it exists: standards that live in someone's head get skipped. Pairing every
  request with the same before/after instructions means a hand-off carries the project's
  rules with it — and when Claude pulls a pending task or bug, §1 and §3 wrap it
  automatically, so the AI never works to a lower bar just because the ticket was terse.

  >>> WHY §1/§3 are GENERATED first: a blank template stays blank. The dashboard already
  knows the path, the stack, the philosophies, the SOP and which skills fit — so the
  first draft is written from those facts and is useful on day one. It is a starting
  point the user owns, not a fixed form: once saved, the stored text wins and is never
  silently overwritten.

  Stored as one JSON document per project on the ObjectStore (`prompt-templates/{id}.json`)
  — no schema migration, and it travels with backups like every other object.
*/

/**
 * What stands in place of the prompt when its saved text could not be read. >>> RULE: say it. Claude worked without the
 * project's own rules, and nothing in what it got showed that they were missing (#card1655).
 */
export const PROMPT_UNREAD = "The project's own prompt could not be read. Ask for it with phd_work_prompt before you start.";

export interface PromptTemplate {
  /** §1 — the full section text: the user's saved edit, or the generated standard if unedited (markdown) */
  before: string;
  /**
   * The CONNECTED PROJECTS block — real folder paths for everything this project (or app) is
   * connected to, composed live on every read so it can never go stale. Appended to every copy.
   */
  connected: string;
  /** What the project knows about skills, read with the prompt and never stored in it (skills/refs.ts). */
  skills: PromptSkills;
  /** §3 — the full section text (markdown) */
  after: string;
  /** the freshly generated standard for each section — the baseline "Re-generate" restores */
  beforeGenerated: string;
  afterGenerated: string;
  /**
   * What a person saved for each section, as it is stored; "" while the section is the generated text. That one
   * changes by itself with every rule and note, so an edit names this one as the text it began from (`saveTemplate`).
   */
  beforeSaved: string;
  afterSaved: string;
  /** true when neither section has been edited — both are the current generated standard */
  generated: boolean;
  updatedAt: string | null;
}

/**
 * What a caller has read already and hands on. The snapshot of a bench holds the prompt of every app, and each
 * app read the project with its file tree, the SOP and the memory again (#card1369).
 */
export interface PromptFacts {
  project?: Project;
  /** Where this app's texts lie: `textScope`. */
  place?: Promise<TextScope>;
  skills?: Promise<PromptSkills>;
  /** The steps and the notes in force for this app: `sopInForce`, `memoryInForce`. */
  sop?: Promise<SopStep[]>;
  memory?: Promise<MemoryEntry[]>;
  connected?: Promise<Connections>;
}

/*
  >>> WHY the WHOLE section is editable and stored (design decision, user directive
  2026-07-24 — "user can edit whole §1/§3 text not only add new texts"): §1 and §3 are
  FULLY editable — a project can rewrite the standard, not only append to it. The generated
  standard is only the DEFAULT: until a section is edited it is composed fresh on every read
  (so new and un-edited projects always get the latest rules); once edited, the stored text
  wins verbatim. "Re-generate" drops the override to return to the current standard, and
  clearing a section does the same for that one.

  >>> WHY this cannot duplicate (the "repeats twice" bug): a section is EITHER the generated
  standard OR the stored override — never the two concatenated. There is no additions block
  appended under the standard, so the standard can never render a second time.
*/

/*
  Where a saved template lives.

  >>> RULE (user directive): a Frappe bench holds many apps, and each app keeps its OWN prompt —
  the user writes and saves one per app. The app name is part of the key, so `app` scopes cleanly
  without touching the project-level template (key without an app), and an app that has never
  been edited simply falls back to the generated standard like any other.
*/
const safe = (v: string) => v.replace(/[^A-Za-z0-9_-]/g, "");
const KEY = (projectId: string, app?: string | null) =>
  `prompt-templates/${safe(projectId)}${app && app.trim() ? `__app-${safe(app.trim())}` : ""}.json`;

/** What is stored. The two `Extra` texts are from before a whole section could be edited. */
interface Stored { before?: string; after?: string; beforeExtra?: string; afterExtra?: string; updatedAt?: string }
const savedText = (text?: string, extra?: string) => (text?.trim() ? text : extra?.trim() ? extra : "");

/** The names under which a place's prompt can be saved: one, and in a project that is one app both of its names (`appScope.ts`). */
const keysOf = ({ id, app, joined }: TextScope) => (joined ? [KEY(id, app), KEY(id)] : [KEY(id, app)]);

/** What is saved for a place, and where. Of two texts the later one counts, and that is the one an edit changes. */
async function savedFor(place: TextScope): Promise<{ key: string; saved: Stored | null }> {
  // >>> RULE: a text that cannot be read is an error (lib/jsonObject.ts). Claude would work by the standard one, and nobody
  // would know that the project's own rules were missing.
  const all = await Promise.all(keysOf(place).map(async (key) => ({ key, saved: await readJsonObject<Stored | null>(key, null) })));
  return all.reduce((a, b) => (b.saved && (!a.saved || (b.saved.updatedAt ?? "") > (a.saved.updatedAt ?? "")) ? b : a));
}

/** Where one person's unsent request for a project (and app) is kept. `owner` is a user id, or "local" on a computer without sign-in. */
export const draftKey = (kind: string, owner: string, projectId: string, app: string): string =>
  createHash("sha256").update(JSON.stringify([kind, owner, projectId, app])).digest("hex");

/**
 * Build the first draft of §1 and §3 from what we actually know about the project.
 *
 * >>> WHY `app` (bug: "in Frappe projects the prompt template not change as per app"): a Frappe
 * bench holds many apps and each keeps its OWN standing prompt. The save/reset/§2 layers were
 * already app-scoped, but this STANDARD body was not — so §1 always showed the bench path and
 * the bench-wide connections, and switching apps changed nothing visible. When `app` is in
 * scope, §1 must point at THAT app's code (`<bench>/apps/<app>`) and only ITS connections.
 */
async function generateTemplate(project: Project, scopeApp: string | null, place: TextScope, known: PromptFacts): Promise<{ before: string; after: string }> {
  const store = await getStore();
  const [sop, memory] = await Promise.all([
    (known.sop ?? sopInForce(store, place).then((s) => s.all)).catch(() => []),
    (known.memory ?? memoryInForce(store, place).then((m) => [...m.own, ...m.shared])).catch(() => []),
  ]);
  /*
    >>> RULE (user directive): the CONNECTED-PROJECTS list is NOT embedded in §1. Connections
    change over time, so baking them into §1's editable text would freeze a stale path list into
    the saved markdown — polluting it. They live in their OWN live section instead (`connected`,
    composed by connectedBlock in getTemplate): shown separately, copyable on its own, and
    appended to the whole-prompt copy. §1 stays about how to work, not who you're connected to.
  */
  // The folder the work actually happens in: the chosen app's code for a Frappe bench in
  // app-scope (<bench>/apps/<app>), otherwise the project's own code root.
  const workPath = appCodeRoot(project, scopeApp);
  // A bench holds many apps behind ONE board, so its §1 carries the extra rule that every card
  // names the app it belongs to. Non-Frappe projects never see these lines.
  const isBench = !!benchRoot(project);

  const before = [
    `## 1 — Standard Instruction BEFORE Work Starts`,
    ``,
    `**Read the code FIRST.** Follow the \`>>> WHY / RESTRICTION / RULE\` markers in the`,
    `files you touch — they flag load-bearing intent. If a change would violate one, stop`,
    `and rethink rather than delete the marker.`,
    ``,
    `**Read / recall**`,
    scopeApp ? `- You are working on the **${scopeApp}** app of the ${project.name} bench — its code path below and the *Connected projects* section are scoped to this app.` : null,
    `- \`phd_project_context\` for **${project.name}** (${project.ref}) — the SOP, recent log,`,
    `  memory, the board's open cards and any UAT feedback waiting on you. Call it FIRST.`,
    workPath ? `- The codebase at \`${workPath}\`${scopeApp ? ` — the \`${scopeApp}\` app's own folder (its git repo), not the bench` : ""}` : null,
    `- This computer is signed in with \`phd login\`; the \`phd_*\` tools carry that identity. No key is kept in the project folder.`,
    `- The folder \`README.md\` and the component's \`docs/*.md\` for whatever area you touch`,
    sop.length ? `- This project's SOP (${sop.length} entr${sop.length === 1 ? "y" : "ies"}) — read before editing` : null,
    memory.length ? `- Project memory (${memory.length} note${memory.length === 1 ? "" : "s"}) — the non-derivable decisions` : null,
    scopeApp ? `- The **Connected projects** section (below §3) — the real folder paths this app shares services with` : `- The **Connected projects** section (below §3), if any — the real folder paths you share services with`,
    ``,
    `**Pick up the work — in this order**`,
    ``,
    `1. **Read the log first.** The last entries say what the previous session was doing and`,
    `   where it stopped. Never restart something already half-done, and never repeat a fix`,
    `   that's already in.`,
    `2. **Look at what's already IN PROGRESS** — cards in *Working on it* / *Testing*.`,
    `   Finishing something started beats starting something new.`,
    `3. **Then the pending queue** — the cards in *To do*, tasks and bugs alike (\`phd_get_board\`), and anything`,
    `   returned from **UAT** (\`humanFeedback\`). Rework the human asked for outranks new work.`,
    `4. **Say what you picked and why**, in one line, before you touch anything — especially`,
    `   if you chose one item over an apparently higher-priority one.`,
    `5. **Claim it:** move its card to *Working on it* (\`phd_move_card\`).`,
    `   If no card exists, create one (\`phd_add_card\`, tagged \`task\` or \`bug\`)${isBench ? ` — **naming its app** (\`app: "${scopeApp ?? "<the app>"}"\`)` : ""}.`,
    `6. **Log that you're starting** (\`phd_log\` + your \`sessionId\`): what you're doing and why.`,
    ``,
    `Do this even for a one-line fix. Work that isn't claimed and logged is invisible — two`,
    `sessions can collide on it, and nobody can see what's moving.`,
    ``,
    isBench ? [
      `**Every card names its APP.** This bench has one board and many apps, so a card that doesn't`,
      `say which app it belongs to leaves the next session guessing which \`apps/<app>\` to open —`,
      `and it is the app that decides the path, the SOP, the connections and what is read-only.`,
      `Pass \`app\` to \`phd_add_card\`; the board shows it on the card face and filters by it. Claiming`,
      `a card hands back the briefing for **that card's app** automatically. If you find a card with`,
      `no app that is about one, set it before you start — \`PATCH /api/cards/{id}\` with \`{ "app": "<name>" }\``,
      `(the user can also set it in the card's drawer). A card about the bench itself has none.`,
      ``,
    ].join("\n") : null,
    `**ONE card in *Working on it* at a time.** You can't genuinely work on four things at`,
    `once, and a crowded lane reads as progress that isn't happening — it hides what's`,
    `actually moving. Everything else queues in **To do**. If you stop working on something,`,
    `move it back to To do and say why; a stale card in that lane is a lie about the project.`,
    ``,
    `**Break the work into microtasks.** A card is ONE shippable outcome, small enough to`,
    `finish and hand over in a session. If the title needs an "and", or the work spans several`,
    `areas, split it BEFORE you start — a queue of small finished cards beats one card that`,
    `has been "in progress" for hours.`,
    ``,
    `**Every card carries a real description**, formatted, never a bare title:`,
    `- **What** — the outcome in one line, in the user's words, not the activity`,
    `- **Why** — the problem it solves, or the report it came from`,
    `- **How you'll know it's right** — the acceptance check, written before the work`,
    `- Anything the reviewer needs: the area, the risk, what it deliberately excludes`,
    ``,
    `**Consistency is NOT negotiable — UI and architecture alike**`,
    ``,
    `Whatever you add must look like it was always there. **A second way of doing something`,
    `already solved is worse than the existing way being imperfect** — it doubles what every`,
    `future reader has to learn. Find the precedent first, then follow it:`,
    ``,
    `- **UI** — use the design system's tokens and the HOUSE COMPONENTS (its own dropdown,`,
    `  modal, markdown/rich editor, pickers). Never hand-roll a control that already exists,`,
    `  never introduce a second visual language, and keep the motion, density, icon set,`,
    `  light/dark behaviour and copy voice the app already has.`,
    `- **Architecture** — follow the existing seams, layering and data flow: where validation`,
    `  lives, how errors surface, how storage is reached, what is server-only, how things are`,
    `  named. If a feature like yours already exists, copy its shape — that near-identical`,
    `  neighbour is the specification.`,
    `- **Vocabulary** — use this project's words, not your synonyms. A new name for an`,
    `  existing concept is a bug.`,
    ``,
    `If you believe a pattern is genuinely wrong, **say so and propose changing it`,
    `everywhere** as its own piece of work. Never quietly add the better idea beside the old`,
    `one and leave both. The test: *could a reviewer tell which parts you wrote?* If your`,
    `code stands out, it's inconsistent — not original.`,
    ``,
    project.aiPhilosophy ? `**How this project thinks** (honour this)\n\n${project.aiPhilosophy}\n` : null,
    project.uiPhilosophy ? `**This project's UI philosophy** (honour this)\n\n${project.uiPhilosophy}\n` : null,
    !project.aiPhilosophy && !project.uiPhilosophy
      ? `_No philosophy recorded for this project yet — derive it from the existing code and keep to it. If you infer a rule worth keeping, write it to the project so the next session inherits it._\n` : null,
    `**Non-negotiables**`,
    `- Put the work on the board FIRST: a card in *Working on it* before the first edit,`,
    `  then → *Testing* (with evidence of what you ran) → *UAT*. Never mark it Done yourself.`,
    `- Log each meaningful step (\`phd_log\` + your \`sessionId\`) and commit as you go.`,
    `- Match the surrounding code's idiom, comment density and naming — see the consistency`,
    `  rule above; it applies to every change, however small.`,
  ].filter((l) => l !== null).join("\n");

  const after = [
    `## 3 — Standard Instruction WHEN Work Is Done`,
    ``,
    `The change isn't done when it runs — it's done when the system still explains itself.`,
    ``,
    `**Verify, and say what you saw**`,
    `- Build and run it. Record *what you ran and what happened* — "tested" with no evidence`,
    `  is worse than no claim. If it failed, say so with the output.`,
    ``,
    `**Update the status — every time, not just on big items**`,
    ``,
    `1. **Move the card — and do not stop at Testing.** Code done → *Testing*; your testing`,
    `   passed → **move it to *UAT* in the same session**, with a short "how to check this":`,
    `   where to look, what to do, what they should see. Failed in Testing → back to`,
    `   *Working on it* with the reason. Never move a card to *Done* yourself.`,
    ``,
    `   > **Testing is passed through, never parked in.** A card left there is invisible to`,
    `   > the person who has to accept it — from their side the work never arrived and they`,
    `   > can act on nothing. Ending a session with tested work still in Testing is a process`,
    `   > failure, not a tidy pause. If part of it needs a real gesture you can't perform`,
    `   > (a drag, an OS dialog, a device), SAY SO in the note — that's the line that tells`,
    `   > them where their attention is actually needed.`,
    `2. **Log the outcome** (\`phd_log\` + \`sessionId\`): what changed, what you verified, and the`,
    `   commit(s). This is the trail the next session picks up.`,
    `   **And log the REQUEST that started it** as \`actor:"you"\` — non-negotiable. A prompt`,
    `   typed into the CLI never reaches the dashboard, so you are the only one who can record`,
    `   it; without it the log shows work with no reason for it, and nobody can tell whether`,
    `   the work was even the right thing. Use the person's own words, one entry per request,`,
    `   before the entry describing what you did. The log must read as an alternating`,
    `   conversation — request, then work — with no gaps.`,
    `3. **Say what's left.** Name anything still pending or in progress, anything you`,
    `   deliberately deferred, and anything you discovered but didn't fix — raise those as new`,
    `   cards (\`phd_add_card\`) rather than leaving them in your head.`,
    `4. **If you were interrupted**, log where you stopped and what the next step is, and leave`,
    `   the card in the lane that reflects reality — not the one you hoped to reach.`,
    ``,
    `**Documentation**`, DOC_RULE,
    `- Every folder carries a \`README.md\`; every non-trivial component a \`docs/*.md\`.`,
    `- Leave \`>>> WHY / RESTRICTION / RULE\` comments where you created load-bearing intent.`,
    `- Update the user + developer documentation for anything user-facing.`,
    `- Record an **ADR** for any hard-to-reverse decision (context → decision → consequences).`,
    ``,
    `**Leave the trail for the next session**`,
    `- **Update the project Memory in the app — non-negotiable, exactly like logging.**`,
    `  Anything you learned or decided that the code won't reveal on its own — a constraint,`,
    `  a carve-out, a *why* — goes into the dashboard's **Memory** (\`phd_add_memory\`) before`,
    `  the session ends, with absolute dates (not "today"). Don't hold it in your head until`,
    `  the end; the end may not come. A memory that later proves wrong or stale can be`,
    `  **revived / removed** from the Memory tab — nothing is lost for good — so record it`,
    `  now and prune later, never withhold it. (Memory is the durable "why"; the code holds`,
    `  the "what".)`,
    `- Update the project skill / SOP when a contract changed.`,
    `- Commit as you go, message explaining *why*.`,
    ``,
    `**The test:** could the next session read only the log and the board and know exactly`,
    `what happened, what's verified, and what's waiting?`,
    ``,
    `**Formatting** — docs, logs and cards render as markdown: lead with the answer, use`,
    `headings, tables and checklists, and write user docs for someone who doesn't know the`,
    `internals.`,
  ].join("\n");

  return { before, after };
}

/**
 * What a project's prompt knows about skills. One read of the project's list and one of the library.
 * A prompt without this block still works, so a failed read gives an empty list, not a failed prompt.
 * `read`: the project's list, when the caller has it already.
 */
export async function promptSkills(project: Pick<Project, "id" | "name" | "description" | "libraries">, read = usedSkills(project.id)): Promise<PromptSkills> {
  const stack = (project.libraries ?? []).map((l) => l.name);
  const [own, published] = await Promise.all([
    read.catch(() => ({ skills: [], removed: [] })),
    publishedSkillNames().catch(() => NO_PROMPT_SKILLS.published),
  ]);
  return {
    used: own.skills.map((s) => s.name), removed: own.removed, published,
    stack: recommendSkills(stack.length ? stack : [project.name, project.description ?? ""]).map((s) => s.skill),
  };
}

/** Read a project's template: each section is the user's saved edit, or the generated standard. */
export async function getTemplate(projectId: string, asked?: string | null, known: PromptFacts = {}): Promise<PromptTemplate & { project: Project; app: string | null; path: string | null }> {
  const project = known.project ?? await (await getStore()).getProjectInfo(projectId);
  if (!project) throw new Error("project not found");
  const place = await (known.place ?? textScope(project, asked));
  // A project that is one app has no bench around it: its prompt speaks of the project.
  const app = place.joined ? null : place.app;

  const [gen, { saved }] = await Promise.all([generateTemplate(project, app, place, known), savedFor(place)]);
  let before = gen.before, after = gen.after, beforeSaved = "", afterSaved = "", updatedAt: string | null = null;
  // Nothing stored: the generated standard is the template.
  if (saved) {
    updatedAt = saved.updatedAt ?? null;
    beforeSaved = savedText(saved.before, saved.beforeExtra);
    afterSaved = savedText(saved.after, saved.afterExtra);
    // A saved section is the FULL text — the user's edit wins verbatim. A legacy
    // additions-only save is folded into the now-editable full text, once.
    if (beforeSaved) before = beforeSaved === saved.before ? beforeSaved : `${gen.before}\n\n${beforeSaved.trim()}`;
    if (afterSaved) after = afterSaved === saved.after ? afterSaved : `${gen.after}\n\n${afterSaved.trim()}`;
  }

  /*
    >>> The connected block is composed LIVE on every read and never stored in the section text.
    An edited §1 keeps the user's words verbatim (that is the contract), so a path baked into it
    months ago would go stale silently. Returned separately, it is always today's answer — and
    every copy of the prompt carries it.
  */
  const [links, skills] = await Promise.all([known.connected ?? connectionsOf(project, app), known.skills ?? promptSkills(project)]);
  const connected = connectedBlock(links, app);

  // >>> Clean legacy pollution (user directive): older SAVED §1 overrides froze the inline
  // "Connected projects — these share services…" block into their text back when §1 embedded it.
  // Strip it on read so an existing edited §1 stops carrying a stale path list — the connections
  // now live only in the `connected` section above. Bounded to exactly that block; a §1 that
  // never had it is untouched.
  before = stripStackSkills(stripInlineConnected(before));
  // Also keep the derived CODE PATH live: a saved §1 froze whatever the code root was when it was
  // edited, so if the Project app changed since, its path went stale. Refresh just that one line to
  // today's app path (bounded to "- The codebase at `…`"); an edited §1 keeps everything else.
  before = refreshCodebasePath(before, appCodeRoot(project, app));

  return {
    before, after, connected, skills,
    beforeGenerated: gen.before, afterGenerated: gen.after, beforeSaved, afterSaved,
    generated: !beforeSaved && !afterSaved,
    // The resolved code path for the scoped app — the ONE authority for the prompt's `# Path:`
    // header, so the client's whole-prompt copy uses it too instead of the raw rootPath.
    path: appCodeRoot(project, app),
    updatedAt, project, app,
  };
}

/** Remove a legacy inline connected-projects block a saved §1 may still carry (see getTemplate). */
function stripInlineConnected(before: string): string {
  return before
    .replace(/\*\*Connected projects — these share services with this one\.\*\*[\s\S]*?(?=\n\*\*Pick up the work)/, "")
    .replace(/\n{3,}/g, "\n\n");
}

/**
 * Remove the list of skills for the stack that a §1 saved before 24 December 2026 still carries. The
 * same skills are now in "Load these skills before you start", and one list must not say it twice.
 * >>> RULE: only the lines the dashboard wrote itself. A line the person added under that heading stays, with the
 * heading: this text goes back into the stored prompt when they save it.
 */
function stripStackSkills(before: string): string {
  return before.replace(/(\*\*Load the skills that fit this stack\*\* \(best practice of each is mandatory\)\n)((?:- [^\n]*(?:\n|$))+)\n?/, (_all, heading: string, lines: string) => {
    const own = lines.split("\n").filter((l) => l.trim() && !GENERATED_SKILL_LINE.has(l.replace(/ \(the working protocol[^(]*\)$/, "").trim()));
    return own.length ? `${heading}${own.join("\n")}\n\n` : "";
  });
}
const GENERATED_SKILL_LINE = new Set(["the-phd-engineer", ...STACK_SKILLS.map((s) => s.skill)].map((name) => `- \`${name}\``));

/** Refresh the derived "- The codebase at `…`" line in a saved §1 to today's app path (see getTemplate). */
function refreshCodebasePath(before: string, livePath: string | null): string {
  if (!livePath) return before;
  return before.replace(/(- The codebase at\s+)`[^`]*`/, `$1\`${livePath}\``);
}

/**
 * Save the full text of §1 and/or §3. An empty section clears its override and returns to
 * the generated standard. Only the sections actually passed are changed, so an untouched
 * section keeps tracking the latest standard.
 * With `was`, the `beforeSaved` or `afterSaved` an edit began from, it throws `StaleDoc` when somebody saved
 * another text since (#card1372).
 */
export async function saveTemplate(projectId: string, patch: { before?: string; after?: string }, app?: string | null, was: { before?: string; after?: string } = {}): Promise<PromptTemplate> {
  const project = await (await getStore()).getProjectInfo(projectId);
  // An open page can still save after the project was deleted. Nothing would ever remove that file (#card1563).
  if (!project) throw new Error("project not found");
  const place = await textScope(project, app), { key } = await savedFor(place);
  await changeJsonObject<Stored>(key, {}, (stored) => {
    for (const [began, mine, now] of [[was.before, patch.before, savedText(stored.before, stored.beforeExtra)], [was.after, patch.after, savedText(stored.after, stored.afterExtra)]])
      if (began !== undefined && now !== began && now !== mine) throw new StaleDoc();
    return {
      ...(patch.before !== undefined ? { before: patch.before } : { before: stored.before, beforeExtra: stored.beforeExtra }),
      ...(patch.after !== undefined ? { after: patch.after } : { after: stored.after, afterExtra: stored.afterExtra }),
      updatedAt: new Date().toISOString(),
    };
  });
  return getTemplate(projectId, app, { project, place: Promise.resolve(place) });
}

/** Drop the saved overrides, returning both sections to the current generated standard. */
export async function resetTemplate(projectId: string, app?: string | null): Promise<PromptTemplate> {
  const project = await (await getStore()).getProjectInfo(projectId);
  if (!project) throw new Error("project not found");
  const place = await textScope(project, app);
  await Promise.all(keysOf(place).map((key) => getObjectStore().delete(key).catch(() => {})));
  return getTemplate(projectId, app, { project, place: Promise.resolve(place) });
}

/**
 * Compose the full three-part prompt. `requirement` fills §2 — free text from the user,
 * or a task / bug / rework request the AI picked up. This is what makes a terse ticket
 * carry the project's full standard. `known`: the template, when the caller has read it already.
 */
export async function composePrompt(projectId: string, requirement: string, app?: string | null, known?: Awaited<ReturnType<typeof getTemplate>>): Promise<string> {
  const t = known ?? await getTemplate(projectId, app);
  const p = t.project;
  // Header path follows the app in scope, so a copied Frappe prompt names the app's own folder.
  const headerPath = appCodeRoot(p, t.app);
  // One list: the skills §1, §2 or §3 name as `skill:<name>` (the `//` picker inserts them), those
  // used in this project and those that fit its stack.
  const load = skillsToLoad(`${t.before}\n${requirement}\n${t.after}`, t.skills);
  return [
    `# ${p.name}${t.app ? ` · ${t.app}` : ""}  ·  Standing Prompt`,
    headerPath ? `# Path: ${headerPath}` : null,
    // Several lines are a paragraph: after "# " only the first of them was the heading.
    p.description ? (p.description.includes("\n") ? `\n${p.description}` : `# ${p.description}`) : null,
    ``,
    t.before,
    load ? `\n${load}` : null,
    ``,
    `_____`,
    `## 2 — Requirements / Query / Fix`,
    ``,
    requirement.trim() || "_(nothing specified yet)_",
    ``,
    `_____`,
    withSkillUpdate(withStandingRules(t.after, p, t.app), load),
    t.connected || null,
  ].filter((l) => l !== null).join("\n");
}
