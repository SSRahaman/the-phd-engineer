import { DOC_RULE } from "@/lib/docs/rules";
import { hasFramework } from "@/lib/frameworks";
import { getStore } from "@/lib/store";
import { projectWork } from "@/lib/boardWork";
import { json, fail } from "@/lib/api";
import { connectedRefs } from "@/lib/connections";
import { recommendSkills } from "@/lib/stackSkills";
import { getTemplate } from "@/lib/promptTemplate";
import { getFrappeFacet, getIndexStamp, getRustFacet, listGitSnapshots, repoIn } from "@/lib/deviceData";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Everything an AI needs to start work on a project, in ONE call: the project, its SOP, memory,
 * recent log, roadmap, boards (complete), open work, connected projects, and what the devices
 * last reported about the code (git, Frappe apps, Rust workspace). `?app=` scopes the per-app
 * parts to one app of a Frappe bench.
 *
 * >>> `openWork` is the cards that are not in a board's last lane — the only definition of "open"
 * (`lib/boardLanes`). There is no separate task or bug list: a card says which it is with `kind`.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) return fail("project not found", 404);

  const [sop, workPrompt, recentLog, memory, roadmap, work, humanFeedback, snapshots, frappe, rust, indexStamp] = await Promise.all([
    store.listSop(id, app),
    getTemplate(id, app).then((t) => ({ before: t.before, after: t.after })).catch(() => null),
    store.listLog(id, 25),
    store.listMemory(id, app),
    store.listRoadmap(id),
    projectWork(store, id, app),
    store.listHumanFeedback(id, 20),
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
  const all = app ? await projectWork(store, id) : work;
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
      note: "Core apps (their git remote is under github.com/frappe, or they are stock Frappe apps) are READ-ONLY — read them to understand the platform, never edit them. Only 'owned' apps are yours to change.",
    };
  }

  // >>> Connected projects/apps — the same resolver the prompt and the briefing use, so all three agree.
  const connected = await connectedRefs(project, app).catch(() => []);
  const latest = snapshots[0] ?? null;

  return json({
    documentationInstruction: DOC_RULE,
    project,
    group,
    connected,
    frappeApps,
    rust,
    summary: {
      open: all.open.length,
      openTasks: all.tasks,
      openBugs: all.bugs,
      cards: all.boards.reduce((n, b) => n + b.cards.length, 0),
      pendingHumanFeedback: humanFeedback.length,
      lastLog: recentLog[0] ?? null,
      indexedAt: indexStamp?.at ?? null,
    },
    sop,
    workPrompt,   // §1 (run BEFORE work) + §3 (run when done) — app-scoped for a Frappe bench
    recentLog,
    memory,
    openWork: work.open.map((c) => ({ id: c.id, ref: c.ref, kind: c.kind, title: c.title, lane: c.lane, priority: c.priority, appRef: c.appRef ?? null, tags: c.tags, boardId: c.boardId })),
    roadmap,
    boards: work.boards,
    // What the most recent device said about the repo — a snapshot with its age, not a live read.
    git: latest ? { deviceName: latest.deviceName, at: latest.at, repo: repoIn(latest, app) } : null,
    recommendedSkills,
    humanFeedback,
  });
}
