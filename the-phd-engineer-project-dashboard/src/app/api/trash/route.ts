import { json, fail, guard } from "@/lib/api";
import { readPrincipal } from "@/lib/auth/principal";
import { binEntries, emptyBin } from "@/lib/bin";
import { isRestoreBlocked } from "@/lib/store/trashErrors";

/** The BIN — what was deleted, newest first. Restore puts an entry back where it was. */
export async function GET(req: Request) {
  return json(await binEntries(readPrincipal(req)));
}

/** Empty the bin — permanent, and this is where all held asset/drive BYTES are removed. `left`: entries that stay, because their thing is still being deleted or is there in part. */
export async function DELETE(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  try {
    const { files, left } = await emptyBin();
    return json({ ok: true, objectsRemoved: files, left });
  } catch (e) { if (isRestoreBlocked(e)) return fail(e.message, e.status); throw e; }
}
