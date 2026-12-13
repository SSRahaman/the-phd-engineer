import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { recordActivity } from "@/lib/activity";
import { buildBriefing } from "@/lib/briefing";
import type { ProjectItem } from "@/lib/store/types";

type Ctx = { params: Promise<{ id: string }> };
const STATUS = ["open", "closed", "resolved"] as const;

/** A lane's title, for the log line — ids mean nothing to a person reading the trail. */
async function laneTitle(store: Awaited<ReturnType<typeof getStore>>, projectId: string, columnId: string): Promise<string> {
  const boards = await store.listBoards(projectId).catch(() => []);
  for (const b of boards) {
    const full = await store.getBoard(b.id).catch(() => null);
    const col = full?.columns.find((c) => c.id === columnId);
    if (col) return col.title;
  }
  return "another lane";
}


/**
 * Set a task/issue STATUS — `{ status: 'open'|'closed'|'resolved' }` — or MOVE it to a board lane
 * — `{ toColumnId }` — or RE-FILE it under a different app of a Frappe bench — `{ app: 'yoddha' }`
 * (`""` = the bench itself).
 *
 * >>> Re-filing exists because an item is raised under whatever app scope the tab happened to be
 * showing, so a wrong app is easy to create and was, until now, impossible to correct outside SQL —
 * and a mis-filed item points the next session at the wrong codebase. Same rule as a card's app.
 *
 * >>> Moving exists because a task or bug was pinned to the backlog until it was closed, so the
 * board could not show that one was being worked on — "apply this for all columns like working on
 * it, testing". The lane is independent of `status`: a lane says where the work IS, the status says
 * whether it is still open. Nothing here changes the status, so the two can never silently
 * contradict each other.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const b = await readJson<{ status?: string; app?: string; toColumnId?: string | null }>(req);
  if (b.toColumnId !== undefined) {
    const it = await store.getProjectItem(id).catch(() => null);
    if (!it) return fail("item not found", 404);
    const target = (b.toColumnId ?? "").trim() || null;
    /*
      >>> The lane must belong to THIS item's own project board. Without the check an item could be
      parked on another project's board, where it would render nowhere and read as deleted.
    */
    let lane: string | null = null;
    if (target) {
      const boards = await store.listBoards(it.projectId).catch(() => []);
      for (const bd of boards) {
        const full = await store.getBoard(bd.id).catch(() => null);
        if (full?.columns.some((c) => c.id === target)) { lane = target; break; }
      }
      if (!lane) return fail("that lane is not on this project's board", 400);
    }
    const moved = await store.setProjectItemColumn(id, lane);
    if (!moved) return fail("item not found", 404);
    const actor = req.headers.get("authorization") ? "ai" : "you";
    const who = actor === "ai" ? "Claude" : "You";
    const laneName = lane ? (await laneTitle(store, it.projectId, lane)) : "To do";
    await store.addLog({ projectId: it.projectId, actor, action: `moved #${moved.ref} to ${laneName}: ${moved.title}`, sessionId: null }).catch(() => {});
    recordActivity({ actor, action: `${who} moved #${moved.ref} to ${laneName}`, kind: moved.kind, projectId: moved.projectId });
    // Picking work up hands back the mission with it — the same rule a card move follows.
    const briefing = actor === "ai" ? await buildBriefing(it.projectId, moved.appRef ?? null).catch(() => null) : null;
    return json({ ...moved, ...(briefing ? { briefing } : {}) });
  }
  if (b.app !== undefined) {
    // The app becomes a `<bench>/apps/<app>` path segment in this item's briefing — format-check it.
    const app = b.app.trim() || null;
    if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
    const moved = await store.setProjectItemApp(id, app);
    if (!moved) return fail("item not found", 404);
    const who = req.headers.get("authorization") ? "Claude" : "You";
    recordActivity({ actor: req.headers.get("authorization") ? "ai" : "you", action: `${who} filed #${moved.ref} under ${app ?? "the bench itself"}`, kind: moved.kind, projectId: moved.projectId });
    return json(moved);
  }
  if (!STATUS.includes(b.status as typeof STATUS[number])) return fail("status must be open, closed, or resolved");
  const it = await store.setProjectItemStatus(id, b.status as typeof STATUS[number]);
  if (it) {
    const who = req.headers.get("authorization") ? "Claude" : "You";
    const verb = it.status === "open" ? "reopened" : it.status === "resolved" ? "resolved" : "closed";
    recordActivity({ actor: req.headers.get("authorization") ? "ai" : "you", action: `${who} ${verb} #${it.ref}: ${it.title}`, kind: it.kind, projectId: it.projectId });
  }
  // Taking a task on (reopening it) hands back the mission with it — same rule as a card move.
  if (it && req.headers.get("authorization")) {
    const briefing = await buildBriefing(it.projectId, it.appRef).catch(() => null);
    return json({ ...it, ...(briefing ? { briefing } : {}) });
  }
  return it ? json(it) : fail("item not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteProjectItem(id);
  return json({ ok: true });
}

/**
 * One task / issue, WITH its mission — the project's SOP, connected project paths and §1/§3,
 * scoped to the item's own app when it has one.
 *
 * >>> So fetching work and starting work both carry the rules. There is no path that hands the
 * AI a ticket without the standing method that governs it.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  // By id first — the path says {id}. A #ref is still accepted, because that is what this route
  // used to require and callers may hold one; before, a real id simply 404ed.
  const it = await store.getProjectItem(id).catch(() => null)
    ?? await store.resolveRef(id).then((h) => (h && h.type !== "project" ? (h.entity as ProjectItem) : null)).catch(() => null);
  if (!it) return fail("item not found", 404);
  const briefing = await buildBriefing(it.projectId, it.appRef).catch(() => null);
  return json({ ...it, briefing });
}
