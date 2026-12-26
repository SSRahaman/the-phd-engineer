import { DOC_RULE } from "@/lib/docs/rules";
import { benchRule, withStandingRules } from "@/lib/standingRules";
import { hasFramework } from "@/lib/frameworks";
import { getStore } from "@/lib/store";
import { getBoardView, openWork, projectWork, type OpenWork } from "@/lib/boardWork";
import { servedProject } from "./projectIndex";
import { connectedRefs } from "@/lib/connections";
import { recommendSkills } from "@/lib/stackSkills";
import { getTemplate, promptSkills, type PromptTemplate } from "@/lib/promptTemplate";
import { skillsToLoad, withSkillUpdate } from "@/lib/skills/refs";
import { getFrappeFacet, getIndexStamp, getRustFacet, listGitSnapshots, repoIn } from "@/lib/deviceData";


import { listSessions } from "./claude/sessions";
import { sopFile, sopHashOf } from "./agentBriefing";
import { memoryInForce } from "./projectMemory";
import { joinSop, sopInForce } from "./projectSop";
import { digest } from "./docs/projectSync";
import type { DocInfo } from "./store/types";


/**
 * A project's or an app's prompt, as a session gets it.
 * >>> WHY `skills` stands beside `before` and not in it: `before` can be saved back as part 1, and
 * the list would then stay as it was on that day.
 */
function promptFor(t: PromptTemplate, project: Parameters<typeof withStandingRules>[1]) {
  const skills = skillsToLoad(`${t.before}\n${t.after}`, t.skills);
  return { before: t.before, skills, after: withSkillUpdate(withStandingRules(t.after, project), skills) };
}

/** `list`: the boards come without the cards' descriptions, which costs a few reads in place of one for each card. */
export async function projectContext(id:string, app:string|null = null, { list = false } = {}) {
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) return null;

  // >>> WHY one read of the boards for everything below: each card is a billed read (#card1354).
  // The snapshot on a computer holds whole cards, so it alone needs the descriptions. It is asked for again
  // and again by every linked computer, so they are kept between two checks (#card1369).
  const wholeBoards = async () => openWork((await Promise.all((await store.listBoards(id)).map((b) => getBoardView(store, b.id, { keep: true })))).filter((b) => b !== null));
  const allWork: Promise<OpenWork> = list ? projectWork(store, id) : wholeBoards();
  const [sop, workPrompt, recentLog, memory, roadmap, all, humanFeedback, snapshots, frappe, rust, indexStamp] = await Promise.all([
    sopInForce(store, id, app).then((s) => s.all),
    getTemplate(id, app).then((t) => promptFor(t, project)).catch(() => null),
    store.listLog(id, 25),
    memoryInForce(store, id, app).then((m) => [...m.own, ...m.shared]),
    store.listRoadmap(id),
    allWork,
    allWork.then((w) => store.listHumanFeedback(id, 20, w.boards)),
    listGitSnapshots(id).catch(() => []),
    getFrappeFacet(id).catch(() => null),
    getRustFacet(id).catch(() => null),
    getIndexStamp(id).catch(() => null),
  ]);
  /*
    >>> The SUMMARY counts every app's open work, not just the scope in `app`. `openWork` is
    deliberately scoped (that is what the app picker means), but a count of 0 beside a board
    plainly showing five open bugs is a contradiction inside one response.
  */
  const work = openWork(all.boards, app);
  const recommendedSkills = recommendSkills([...project.techStack.map((t) => t.name), ...project.libraries.map((l) => l.name)]);

  const groupFull = project.groupId ? await store.getGroup(project.groupId) : null;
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
      memory: benchRule(project),
      note: "Core apps (their git remote is under github.com/frappe, or they are stock Frappe apps) are READ-ONLY — read them to understand the platform, never edit them. Only 'owned' apps are yours to change.",
    };
  }

  // >>> Connected projects/apps — the same resolver the prompt and the briefing use, so all three agree.
  const connected = await connectedRefs(project, app).catch(() => []);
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
    roadmap,
    // What the most recent device said about the repo — a snapshot with its age, not a live read.
    git: latest ? { deviceName: latest.deviceName, at: latest.at, repo: repoIn(latest, app) } : null,
    recommendedSkills,
    boards: work.boards,
  };
}

// The revision covers the contents of each section, including deletions. No device
// heartbeat or local checkout path participates in the project revision.
// `known` = the project's pages when the caller has read them.
export async function contextSnapshot(id:string, known?:DocInfo[]) {
  const store = await getStore();
  const [ctx, pages, notes, assets, folders, cheatsheets, sessions, git, steps, facet, icons, connections] = await Promise.all([
    projectContext(id), known ?? store.listDocInfo(id), store.listNotes(id), store.listAssets(id),
    store.listFolders(id), store.listCheatsheets(id), listSessions({projectId:id,limit:500}),
    listGitSnapshots(id), store.listSop(id), getFrappeFacet(id), store.listIconConfig(id),store.listAppConnections(id),
  ]);
  if (!ctx) return null;
  const apps = [];
  let skills: ReturnType<typeof promptSkills> | undefined;   // read once for every app, and only when there is one
  for (const app of facet?.apps ?? []) {
    if (app.core || !/^[a-z][a-z0-9_]*$/i.test(app.name)) continue;
    skills ??= promptSkills(ctx.project);
    const [sop, prompt, memory, notes, docs, assets, links] = await Promise.all([
      store.listSop(id,app.name),getTemplate(id,app.name,skills),store.listMemory(id,app.name),store.listNotes(id,app.name),
      store.listDocs(id,undefined,app.name),store.listAssets(id,undefined,app.name),connectedRefs({...ctx.project,forgeCredentialId:null},app.name),
    ]);
    apps.push({name:app.name,sop:joinSop(steps,sop),prompt:prompt && promptFor(prompt, ctx.project),memory,notes,docs,assets,links});
  }
  const context = {...ctx, notes, assets, folders, cheatsheets, sessions, gitDevices:git, apps, icons, connections,
    pages:pages.map(d=>({id:d.id,kind:d.kind,title:d.title,updatedAt:d.updatedAt})),
    sopMarkdown:sopFile(ctx.project,steps),sopHash:sopHashOf(steps, ctx.project)};
  return { context, version:digest(JSON.stringify(context)) };
}
