import { getStore, getObjectStore } from "@/lib/store";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard } from "@/lib/api";
import { RestoreBlocked } from "@/lib/store/trashErrors";

type Ctx = { params: Promise<{ id: string }> };

/**
 * RESTORE a binned entry — re-inserts its snapshotted rows with their original ids, so it
 * reappears exactly where it was (same lane + position, same parent, same project).
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  /*
    A restore can be BLOCKED rather than broken — the board it lived on was purged, something
    newer took its place, or the kind of thing it was has been removed from the app. That is a
    409 with a sentence the person can act on, not a 500.
  */
  let entry;
  try {
    entry = await (await getStore()).restoreTrash(id);
  } catch (e) {
    if (e instanceof RestoreBlocked) return fail(e.message, e.status);
    throw e;
  }
  if (!entry) return fail("nothing to restore", 404);
  recordActivity({ actor: "you", action: `restored ${entry.kind} “${entry.label}”`, kind: "trash", projectId: entry.projectId ?? undefined });
  return json({ ok: true, restored: entry });
}

/** Purge ONE entry — permanent. This is where an asset/drive file's BYTES are finally removed. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const keys = await (await getStore()).purgeTrash(id);
  for (const k of keys) await getObjectStore().delete(k).catch(() => {});
  return json({ ok: true, objectsRemoved: keys.length });
}
