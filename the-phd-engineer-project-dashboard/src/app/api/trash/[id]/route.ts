import { getStore, getObjectStore } from "@/lib/store";
import { tell } from "@/lib/live";
import { json, fail, guard } from "@/lib/api";
import { forgetPurgedProjects } from "@/lib/deviceData";
import { isRestoreBlocked } from "@/lib/store/trashErrors";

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
    if (isRestoreBlocked(e)) return fail(e.message, e.status);
    throw e;
  }
  if (!entry) return fail("nothing to restore", 404);
  tell({ by: "you", text: `restored ${entry.kind} “${entry.label}”`, area: "trash", projectId: entry.projectId ?? undefined });
  return json({ ok: true, restored: entry });
}

/** Purge ONE entry — permanent. This is where an asset/drive file's BYTES are finally removed. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const entry = (await store.listTrash(2000)).filter((t) => t.id === id);
  const keys = await store.purgeTrash(id);
  await forgetPurgedProjects(entry);
  for (const k of keys) await getObjectStore().delete(k).catch(() => {});
  return json({ ok: true, objectsRemoved: keys.length });
}
