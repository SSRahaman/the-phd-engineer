import { getStore } from "@/lib/store";
import { json, fail } from "@/lib/api";
import { recentActivity } from "@/lib/activity";
import { gitStatus } from "@/lib/git";

type Ctx = { params: Promise<{ id: string }> };

/**
 * One-call situational awareness for a project — "what's going on here".
 *
 * The AI hits this at the START of any session/task so it can resume cold: the
 * project's identity + philosophies, the SOP to read before touching code, the
 * recent working log (session-stamped), cloud memory, open work, the boards
 * (with each card's shift count), any human UAT feedback awaiting it, roadmap,
 * and recent activity. Read-only — a single GET that replaces a dozen calls.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) return fail("project not found", 404);

  const [sop, recentLog, memory, tasks, issues, roadmap, boardList, humanFeedback] = await Promise.all([
    store.listSop(id),
    store.listLog(id, 25),
    store.listMemory(id),
    store.listProjectItems(id, { kind: "task" }),
    store.listProjectItems(id, { kind: "issue" }),
    store.listRoadmap(id),
    store.listBoards(id),
    store.listHumanFeedback(id, 20),
  ]);
  const boards = (await Promise.all(boardList.map((b) => store.getBoard(b.id)))).filter(Boolean);
  const git = await gitStatus(project.rootPath); // local-only (fast) — call phd_git_fetch for the real `behind`

  const openTasks = tasks.filter((t) => t.status === "open");
  const openIssues = issues.filter((t) => t.status === "open");
  const activity = recentActivity(20, id);

  return json({
    project,
    summary: {
      openTasks: openTasks.length,
      openIssues: openIssues.length,
      cards: boards.reduce((n, b) => n + (b?.cards.length ?? 0), 0),
      pendingHumanFeedback: humanFeedback.length,
      lastLog: recentLog[0] ?? null,
    },
    sop,
    recentLog,
    memory,
    tasks: openTasks,
    issues: openIssues,
    roadmap,
    boards,
    git,
    humanFeedback,
    activity,
  });
}
