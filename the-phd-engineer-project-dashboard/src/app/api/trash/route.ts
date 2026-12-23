import { getStore, getObjectStore } from "@/lib/store";
import { json, guard } from "@/lib/api";
import { forgetPurgedProjects } from "@/lib/deviceData";

/** The BIN — everything deleted, newest first. Restore puts an entry back where it was. */
export async function GET() {
  return json(await (await getStore()).listTrash());
}

/** Empty the bin — permanent, and this is where all held asset/drive BYTES are removed. */
export async function DELETE(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const store = await getStore();
  const entries = await store.listTrash(2000);
  const keys = await store.emptyTrash();
  await forgetPurgedProjects(entries);
  for (const k of keys) await getObjectStore().delete(k).catch(() => {});
  return json({ ok: true, objectsRemoved: keys.length });
}
