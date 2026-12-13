import { getStore, getObjectStore } from "@/lib/store";
import { json, guard } from "@/lib/api";

/** The BIN — everything deleted, newest first. Restore puts an entry back where it was. */
export async function GET() {
  return json(await (await getStore()).listTrash());
}

/** Empty the bin — permanent, and this is where all held asset/drive BYTES are removed. */
export async function DELETE(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const keys = await (await getStore()).emptyTrash();
  for (const k of keys) await getObjectStore().delete(k).catch(() => {});
  return json({ ok: true, objectsRemoved: keys.length });
}
