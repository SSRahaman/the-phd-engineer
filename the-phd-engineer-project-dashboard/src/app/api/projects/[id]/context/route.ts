import { getStore } from "@/lib/store";
import { getBoardWithWork } from "@/lib/boardWork";
import { json, fail } from "@/lib/api";
import { recentActivity } from "@/lib/activity";
import { gitStatus } from "@/lib/git";
import { codeRoot, benchRoot } from "@/lib/projectPaths";
import { connectedRefs } from "@/lib/connections";
import { scanBench } from "@/lib/frappeScan";
import { recommendSkills } from "@/lib/stackSkills";
import { getTemplate } from "@/lib/promptTemplate";

type Ctx = { params: Promise<{ id: string }> };

/**
 * One-call situational awareness for a project — "what's going on here".
 *
 * The AI hits this at the START of any session/task so it can resume cold: the
 * project's identity + philosophies, the SOP to read before touching code, the
 * BEFORE/AFTER work prompt (§1 run first, §3 run when done), the recent working
 * log (session-stamped), cloud memory, open work, the boards (with each card's
 * shift count), any human UAT feedback awaiting it, roadmap, and recent activity.
 * Read-only — a single GET that replaces a dozen calls.
 *
 * `?app=<name>` scopes the SOP + work prompt to a Frappe bench's app (each app keeps its own),
 * and flags whether THAT app is editable or a read-only Frappe default.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) return fail("project not found", 404);

  const [sop, workPrompt, recentLog, memory, tasks, issues, roadmap, boardList, humanFeedback] = await Promise.all([
    store.listSop(id, app),
    getTemplate(id, app).then((t) => ({ before: t.before, after: t.after })).catch(() => null),
    store.listLog(id, 25),
    store.listMemory(id, app),
    store.listProjectItems(id, { kind: "task", app }),
    store.listProjectItems(id, { kind: "issue", app }),
    store.listRoadmap(id),
    store.listBoards(id),
    store.listHumanFeedback(id, 20),
  ]);
  /*
    >>> Boards arrive COMPLETE — columns, cards, the mirrored open tasks/bugs (`items`, lane by lane) and
    the per-lane `counts` — through the same `lib/boardWork` every other reader uses. This call is
    the FIRST thing an AI makes, and it used to hand back a board holding only cards: the tasks and
    bugs plainly on that board were missing, so the one response that promises "here is everything"
    was the one place they could not be seen (user directive, 18-Aug-2026).
  */
  const boards = (await Promise.all(boardList.map((b) => getBoardWithWork(store, b.id)))).filter((b) => b !== null);
  const git = await gitStatus(codeRoot(project) ?? project.rootPath); // Frappe → app repo; local-only (fast) — call phd_git_fetch for the real `behind`
  // Companion skills for this project's detected stack — consult these while working here.
  const recommendedSkills = recommendSkills([...project.techStack.map((t) => t.name), ...project.libraries.map((l) => l.name)]);

  const openTasks = tasks.filter((t) => t.status === "open");
  const openIssues = issues.filter((t) => t.status === "open");
  /*
    >>> The SUMMARY counts every app's open work, not just the scope in `app`. `tasks`/`issues`
    above are deliberately scoped (that is what the app picker means), but a bench-wide count of 0
    beside a board plainly showing five open bugs is a contradiction inside one response — and the
    summary is what a reader trusts for "is there anything to do here?".
  */
  const [allTasks, allIssues] = await Promise.all([
    store.listProjectItems(id, { kind: "task", allApps: true }).catch(() => openTasks),
    store.listProjectItems(id, { kind: "issue", allApps: true }).catch(() => openIssues),
  ]);
  const activity = recentActivity(20, id);

  // The project's GROUP — its sibling projects + the shared-service relationship, so the AI
  // understands cross-project context (this project's role, which siblings it shares services
  // with). Null when the project isn't grouped. Siblings exclude the project itself.
  const groupFull = project.groupId ? await store.getGroup(project.groupId) : null;
  const group = groupFull ? {
    id: groupFull.id, ref: groupFull.ref, name: groupFull.name, description: groupFull.description,
    role: project.groupRole,
    siblings: groupFull.members.filter((m) => m.id !== project.id),
  } : null;

  // For a Frappe bench, tell the AI which apps are the user's (editable) vs. the default/core
  // apps that are READ-ONLY (explore, never edit) — so it respects that boundary from the start.
  // >>> Scan the BENCH (benchRoot), not project.rootPath, which for a Frappe project is the APP dir.
  let frappeApps = null;
  const bench = benchRoot(project);
  if (project.framework === "frappe" && bench) {
    const scan = await scanBench(bench).catch(() => null);
    if (scan?.isBench) {
      const core = scan.apps.filter((a) => a.core).map((a) => a.name);
      const owned = scan.apps.filter((a) => !a.core).map((a) => a.name);
      const activeApp = app ?? project.frappeApp ?? null;
      frappeApps = {
        projectApp: project.frappeApp,
        activeApp,
        // Is the app currently in scope editable, or a read-only Frappe default?
        activeAppReadOnly: activeApp ? core.includes(activeApp) : null,
        owned, core,
        rule: "An app is a Frappe DEFAULT (READ-ONLY) if its git remote is under the Frappe org (github.com/frappe/*) OR it's a known core app. Detected on-disk from each app's .git/config — never assume from the name alone.",
        note: "Core apps are READ-ONLY — explore them to understand the platform, NEVER edit or set them as the project. Only 'owned' apps are yours to change.",
      };
    }
  }

  /*
    >>> Connected projects/apps with REAL PATHS — the same resolver the prompt and the briefing
    use, so all three agree. This is what lets the AI open the thing on the other end of a shared
    service, and say when a change here needs a matching change there.
  */
  const connected = await connectedRefs(project, app).catch(() => []);

  return json({
    project,
    group,
    connected,
    frappeApps,
    summary: {
      // Across every app of a bench — see the note above; `tasks`/`issues` below stay app-scoped.
      openTasks: allTasks.filter((t) => t.status === "open").length,
      openIssues: allIssues.filter((t) => t.status === "open").length,
      cards: boards.reduce((n, b) => n + (b?.cards.length ?? 0), 0),
      pendingHumanFeedback: humanFeedback.length,
      lastLog: recentLog[0] ?? null,
    },
    sop,
    workPrompt,   // §1 (run BEFORE work) + §3 (run when done) — app-scoped for a Frappe bench
    recentLog,
    memory,
    tasks: openTasks,
    issues: openIssues,
    roadmap,
    boards,
    git,
    recommendedSkills,
    humanFeedback,
    activity,
  });
}
