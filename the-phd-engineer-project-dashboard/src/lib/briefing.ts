import "server-only";
import { withStandingRules } from "./standingRules";
import { textScope } from "@/lib/appScope";
import { getStore } from "@/lib/store";
import { getTemplate, PROMPT_UNREAD } from "@/lib/promptTemplate";
import { connectionsOf, connectedBlock, type ConnectedRef, type Connections } from "@/lib/connections";
import { codeRoot, benchRoot } from "@/lib/projectPaths";
import { sopInForce } from "@/lib/projectSop";
import { withoutEndSlashes } from "@/lib/longText";
import { textWords } from "@/lib/sanitize";
import { NO_PROMPT_SKILLS, skillsToLoad, withSkillUpdate } from "@/lib/skills/refs";

/**
 * THE BRIEFING — everything the AI must not be working without, attached to the moment it picks
 * work up.
 *
 * >>> WHY it rides along with the ACTION (user directive): the standing prompt, the SOP and the
 * connected projects only help if they are in front of the AI when it starts. Making them a
 * separate call it "should" make is the same as not having them — the one session that forgets is
 * the one that ships a change breaking a connected app. So moving a card into "Working on it", or
 * fetching a task, returns the mission with it. Nothing to remember, nothing to look up.
 *
 * Composed LIVE every time: an SOP edited an hour ago, a connection added this morning, and a §1
 * rewritten last week are all current here.
 */

export interface Briefing {
  project: { id: string; ref: string; name: string; path: string | null; benchPath: string | null; framework: string | null };
  /** Which app of a Frappe bench this briefing is scoped to (null = the project/bench itself). */
  app: string | null;
  /** The project's SOP steps, in order — the standing method. */
  sop: { position: number; text: string; dirRef: string | null; skillRef: string | null }[];
  /** §1 — run BEFORE work starts. */
  before: string;
  /** §3 — what "done" means here. */
  after: string;
  /** Connected projects/apps with real folder paths, as structured data… */
  connected: ConnectedRef[];
  /** …and as the markdown block to paste straight into a session. */
  connectedText: string;
  /** The whole thing as one markdown briefing — the copy/paste form. */
  markdown: string;
}

export async function buildBriefing(projectId: string, app?: string | null): Promise<Briefing | null> {
  const store = await getStore();
  const project = await store.getProjectInfo(projectId);
  if (!project) return null;

  const scoped = app?.trim() || null, place = textScope(project, scoped);
  const [sopSteps, template, links] = await Promise.all([
    place.then((p) => sopInForce(store, p)).then((s) => s.all).catch(() => []),
    getTemplate(projectId, scoped, { project, place }).catch(() => null),
    connectionsOf(project, scoped).catch((): Connections => ({ refs: [], shared: null })),
  ]);

  const sop = sopSteps.map((s, position) => ({ position, text: s.text, dirRef: s.dirRef, skillRef: s.skillRef }));
  const before = template?.before ?? "";
  const after = template?.after ?? "";
  const connectedText = connectedBlock(links, scoped);

  // The scoped app's own folder, when one is in scope — that is where the work happens.
  const bench = benchRoot(project);
  const path = scoped && bench ? `${withoutEndSlashes(bench)}/apps/${scoped}` : codeRoot(project);

  const load = skillsToLoad(`${before}\n${after}`, template?.skills ?? NO_PROMPT_SKILLS);
  const markdown = [
    `# ${project.name}${scoped ? ` · ${scoped}` : ""} — your mission`,
    path ? `Path: \`${path}\`` : null,
    bench && bench !== path ? `Bench: \`${bench}\`` : null,
    ``,
    template ? before || null : PROMPT_UNREAD,
    load ? `\n${load}` : null,
    sop.length ? [
      ``, `_____`, `## SOP — the standing method here`, ``,
      ...sop.map((s, i) => `${i + 1}. ${textWords(s.text).replace(/\s+/g, " ").trim()}${s.dirRef ? `  _(${s.dirRef})_` : ""}${s.skillRef ? `  _skill: ${s.skillRef}_` : ""}`),
    ].join("\n") : null,
    connectedText || null,
    ``, `_____`, withSkillUpdate(withStandingRules(after, project, scoped), load),
  ].filter((x): x is string => !!x).join("\n");

  return {
    project: { id: project.id, ref: project.ref, name: project.name, path, benchPath: bench, framework: project.framework },
    app: scoped, sop, before, after, connected: links.refs, connectedText, markdown,
  };
}

/**
 * The briefing for a CARD — resolves the card's board back to its project.
 * Returns null for a board that isn't attached to a project (a standalone board has no mission).
 *
 * >>> The card's OWN app scopes it unless the caller says otherwise (`app`). A bench holds many
 * apps behind one board, so a card claimed without its app got the bench's mission — the wrong
 * path, the wrong SOP and the wrong connections for the work it names. This is the same rule a
 * task already follows (`buildBriefing(it.projectId, it.appRef)` in /api/items/[id]).
 */
export async function briefingForCard(cardId: string, app?: string | null): Promise<Briefing | null> {
  const store = await getStore();
  const card = await store.getCard(cardId).catch(() => null);
  if (!card) return null;
  const scope = app?.trim() || card.appRef;
  // card → lane → board is three small reads. The scan below asks for the lanes of every board, so it
  // is only the fallback for a card that has no ref to look up.
  const where = card.ref ? await store.resolveRef(card.ref).catch(() => null) : null;
  if (where?.type === "card" && where.entity.id === card.id) return where.projectId ? buildBriefing(where.projectId, scope) : null;
  const boards = await store.listBoards().catch(() => []);
  for (const b of boards) {
    if (!b.projectId) continue;
    const lanes = await store.listColumns(b.id).catch(() => []);
    if (lanes.some((c) => c.id === card.columnId)) return buildBriefing(b.projectId, scope);
  }
  return null;
}
