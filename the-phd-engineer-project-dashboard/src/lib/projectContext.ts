import { DOC_RULE } from "@/lib/docs/rules";
import { benchRule, withStandingRules } from "@/lib/standingRules";
import { hasFramework } from "@/lib/frameworks";
import { getStore } from "@/lib/store";
import { getBoardView, noAppLine, openWork, projectWork, type OpenWork } from "@/lib/boardWork";
import { servedProject } from "./projectIndex";
import { connectionsOf, groupPeers, NO_CONNECTIONS } from "@/lib/connections";
import { recommendSkills } from "@/lib/stackSkills";
import { getTemplate, promptSkills, type PromptTemplate } from "@/lib/promptTemplate";
import { skillsToLoad, withSkillUpdate } from "@/lib/skills/refs";
import { getFrappeFacet, getIndexStamp, getRustFacet, listGitSnapshots, repoIn } from "@/lib/deviceData";


import { listSessions, type ClaudeSession } from "./claude/sessions";
import { sopFile, sopHashOf } from "./agentBriefing";
import { cardScope, entriesOf, heldIn, newestFirst, textScope } from "./appScope";
import { memoryInForce } from "./projectMemory";
import { joinSop, sopInForce } from "./projectSop";
import { digest } from "./docs/projectSync";
import type { DocInfo, MemoryEntry, Project } from "./store/types";
import type { Principal } from "./auth/principal";
import { withNames } from "./whoDidIt";


/**
 * A project's or an app's prompt, as a session gets it.
 * >>> WHY `skills` stands beside `before` and not in it: `before` can be saved back as part 1, and
 * the list would then stay as it was on that day.
 */
function promptFor(t: PromptTemplate, project: Parameters<typeof withStandingRules>[1], app: string | null) {
  const skills = skillsToLoad(`${t.before}\n${t.after}`, t.skills);
  return { before: t.before, skills, after: withSkillUpdate(withStandingRules(t.after, project, app), skills) };
}

const authored = (m: MemoryEntry): [string, string] => [m.author, m.createdAt];

/**
 * `list`: the boards come without the cards' descriptions, which costs a few reads in place of one for each card,
 * and the project without its file tree, its code graph and its documentation index: up to 2 MB no model gets to see.
 * `known`: the project, when the caller has read it. It comes with its file tree, up to 2 MB.
 * `reader`: whose Claude asks. Without one it is the copy on the computers, which names every person (whoDidIt.ts).
 */
export async function projectContext(id:string, app:string|null = null, { list = false, project: known, reader = "everybody" }: { list?: boolean; project?: Project; reader?: Principal | "everybody" | null } = {}) {
  const store = await getStore();
  const project = known ?? await (list ? store.getProjectInfo(id) : store.getProject(id));
  if (!project) return null;

  // >>> WHY one read of the boards for everything below: each card is a billed read (#card1354).
  // The snapshot on a computer holds whole cards, so it alone needs the descriptions. It is asked for again
  // and again by every linked computer, so they are kept between two checks (#card1369).
  const wholeBoards = async () => openWork((await Promise.all((await store.listBoards(id)).map((b) => getBoardView(store, b.id, { keep: true })))).filter((b) => b !== null));
  const allWork: Promise<OpenWork> = list ? projectWork(store, id) : wholeBoards();
  // The prompt needs these as well. Each is asked for once and handed on.
  const bench = getFrappeFacet(id), place = textScope(project, app, bench);
  const steps = place.then((p) => sopInForce(store, p)).then((s) => s.all);
  const remembered = place.then((p) => memoryInForce(store, p)).then((m) => [...m.own, ...m.shared]);
  // >>> Connected projects/apps — the same resolver the prompt and the briefing use, so all three agree.
  // What they share stands once in the answer, in `group.description`.
  const links = connectionsOf(project, app).catch(() => NO_CONNECTIONS);
  const [sop, workPrompt, recentLog, memory, { refs: connected }, groupFull, roadmap, all, humanFeedback, snapshots, frappe, rust, indexStamp] = await Promise.all([
    steps,
    getTemplate(id, app, { project, place, sop: steps, memory: remembered, connected: links }).then((t) => promptFor(t, project, app)).catch(() => null),
    store.listLog(id, 25).then((log) => withNames(reader, log, (e) => [e.actor, e.createdAt])),
    remembered.then((notes) => withNames(reader, notes, authored)),
    links,
    project.groupId ? store.getGroup(project.groupId) : null,
    place.then((p) => heldIn(p, (of) => store.listRoadmap(id, of))),
    allWork,
    allWork.then((w) => store.listHumanFeedback(id, 20, w.boards)).then((notes) => withNames(reader, notes, (f) => ["you", f.createdAt])),
    listGitSnapshots(id).catch(() => []),
    bench.catch(() => null),
    getRustFacet(id).catch(() => null),
    getIndexStamp(id).catch(() => null),
  ]);
  /*
    >>> The SUMMARY counts every app's open work, not just the scope in `app`. `openWork` is
    deliberately scoped (that is what the app picker means), but a count of 0 beside a board
    plainly showing five open bugs is a contradiction inside one response.
  */
  const work = openWork(all.boards, cardScope(await place));
  const recommendedSkills = recommendSkills([...project.techStack.map((t) => t.name), ...project.libraries.map((l) => l.name)]);

  const group = groupFull ? {
    id: groupFull.id, ref: groupFull.ref, name: groupFull.name, description: groupFull.description,
    role: project.groupRole,
    siblings: groupFull.members.filter((m) => m.id !== project.id),
  } : null;

  let frappeApps = null;
  if (hasFramework(project.framework, "frappe") && frappe) {
    const core = frappe.apps.filter((a) => a.core).map((a) => a.name);
    const owned = frappe.apps.filter((a) => !a.core).map((a) => a.name);
    const activeApp = app ?? project.frappeApp ?? null;
    frappeApps = {
      projectApp: project.frappeApp,
      activeApp,
      activeAppReadOnly: activeApp ? core.includes(activeApp) : null,
      owned, core,
      reportedBy: frappe.deviceName, reportedAt: frappe.at,
      memory: benchRule(project, app),
      note: "Core apps (their git remote is under github.com/frappe, or they are stock Frappe apps) are READ-ONLY — read them to understand the platform, never edit them. Only 'owned' apps are yours to change.",
    };
  }

  const latest = snapshots[0] ?? null;

  return {
    documentationInstruction: DOC_RULE,
    project: servedProject(project,false),
    group,
    connected,
    frappeApps,
    rust,
    summary: {
      open: all.open.length,
      openTasks: all.tasks,
      openBugs: all.bugs,
      cards: all.open.length,
      pendingHumanFeedback: humanFeedback.length,
      lastLog: recentLog[0] ?? null,
      indexedAt: indexStamp?.at ?? null,
    },
    // What a model gets of all this, and in which order: `contextForModel.ts`.
    humanFeedback,
    sop,
    workPrompt,   // §1 (run BEFORE work) + §3 (run when done) — app-scoped for a Frappe bench
    recentLog,
    memory,
    openWork: work.open.map((c) => ({ id: c.id, ref: c.ref, kind: c.kind, title: c.title, lane: c.lane, priority: c.priority, appRef: c.appRef ?? null, tags: c.tags, boardId: c.boardId })),
    // Only for one app. >>> RULE: without an app nothing new is in here, or every linked computer loads its copy again.
    cardsWithoutApp: noAppLine(work.noApp),
    roadmap,
    // What the most recent device said about the repo — a snapshot with its age, not a live read.
    git: latest ? { deviceName: latest.deviceName, at: latest.at, repo: repoIn(latest, app, project.frappeApp) } : null,
    recommendedSkills,
    boards: work.boards,
  };
}

/**
 * A conversation as the copy on a computer lists it: what it is, and nothing that its next piece or time changes.
 * With its last activity in the copy, every piece made a new version, and each linked computer loaded all of it again (#card1568).
 * The account of its person is for the server alone (whoDidIt.ts). It stood here up to release 5, and leaves with the
 * conversations that have it: taken out of those, it would make a new version of every copy too (#card1719).
 */
const listed = ({ id, projectId, userId, deviceId, deviceName, devices, gitBranch, title, model, startedAt }: ClaudeSession) =>
  ({ id, projectId, ...(startedAt < NO_ACCOUNT_SINCE && { userId }), deviceId, deviceName, devices, gitBranch, title, model, startedAt });
/** Later than release 5 (28 Dec 2026), so nothing that a computer has already changes. */
const NO_ACCOUNT_SINCE = "2027-01-01";

/** A computer reports its Git state after each turn. In the copy the report has its day only: with the time, one with nothing new in it made a new version too. */
const dated = <T extends { at: string }>(report: T): T => ({ ...report, at: report.at.slice(0, 10) });

// The revision covers the contents of each section, including deletions. No device
// heartbeat or local checkout path participates in the project revision.
// >>> RULE: what must not count is left out of the copy itself, never only of its version. Every `phd` since 0.3.1
// works the version out again from the copy it was sent, and refuses a copy that does not fit.
// `known` = the project's pages when the caller has read them.
export async function contextSnapshot(id:string, known?:DocInfo[]) {
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) return null;
  const reported = getFrappeFacet(id), place = textScope(project, null, reported);
  const [ctx, pages, notes, assets, folders, cheatsheets, sessions, git, facet, icons, connections] = await Promise.all([
    projectContext(id,null,{project}), known ?? store.listDocInfo(id),
    place.then((p) => entriesOf(p, (app) => store.listNotes(id, app))), place.then((p) => entriesOf(p, (app) => store.listAssets(id, undefined, app), newestFirst)),
    store.listFolders(id), store.listCheatsheets(id), listSessions({projectId:id,limit:500}),
    listGitSnapshots(id), reported, store.listIconConfig(id),store.listAppConnections(id),
  ]);
  if (!ctx) return null;
  // An error, as for an app of a bench below: the computer keeps the copy it has, and Claude goes on with the project's own rules there.
  if (!ctx.workPrompt) throw new Error("The project's own prompt could not be read, so no copy of the project was made.");
  const own = (facet?.apps ?? []).filter((a) => !a.core && /^[a-z][a-z0-9_]*$/i.test(a.name));
  const bench = {...ctx.project,forgeCredentialId:null,appAccounts:{}};
  // Read once for every app, and only when there is one.
  const [skills, peers] = own.length ? [promptSkills(bench), groupPeers(bench)] : [];
  // >>> WHY side by side: one after the other, five apps were most of the wait for a sync check (#card1369).
  const apps = await Promise.all(own.map(async ({name}) => {
    // Its prompt needs the first three as well, together with what holds for the whole bench.
    const steps = store.listSop(id,name).then((s) => joinSop(ctx.sop,s)), remembered = store.listMemory(id,name), refs = connectionsOf(bench,name,peers);
    const [sop, memory, { refs: links }, prompt, notes, docs, assets] = await Promise.all([
      steps, remembered.then((m) => withNames("everybody", m, authored)), refs, getTemplate(id,name,{project,place:Promise.resolve({id,app:name,joined:false}),skills,sop:steps,memory:remembered.then((m) => [...m,...ctx.memory]),connected:refs}),
      store.listNotes(id,name),store.listDocs(id,undefined,name),store.listAssets(id,undefined,name),
    ]);
    return {name,sop,prompt:promptFor(prompt, ctx.project, name),memory,notes,docs,assets,links};
  }));
  const context = {...ctx, notes, assets, folders, cheatsheets, git:ctx.git && dated(ctx.git), gitDevices:git.map(dated), apps, icons, connections,
    // The newest first. By activity, the order would change with every piece.
    sessions:sessions.map(listed).sort((a,b) => a.startedAt === b.startedAt ? (a.id < b.id ? -1 : 1) : a.startedAt < b.startedAt ? 1 : -1),
    pages:pages.map(d=>({id:d.id,kind:d.kind,title:d.title,updatedAt:d.updatedAt})),
    sopMarkdown:sopFile(ctx.project,ctx.sop),sopHash:sopHashOf(ctx.sop, ctx.project)};
  return { context, version:digest(JSON.stringify(context)) };
}
