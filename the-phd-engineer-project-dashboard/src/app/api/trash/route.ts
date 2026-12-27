import { getStore } from "@/lib/store";
import { json, guard } from "@/lib/api";
import { BIN_SHOWN, emptyBin } from "@/lib/bin";

/** The BIN — what was deleted, newest first. Restore puts an entry back where it was. */
export async function GET() {
  return json(await (await getStore()).listTrash(BIN_SHOWN));
}

/** Empty the bin — permanent, and this is where all held asset/drive BYTES are removed. */
export async function DELETE(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  return json({ ok: true, objectsRemoved: await emptyBin() });
}
