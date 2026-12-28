import { getStore, getObjectStore } from "@/lib/store";
import { json, fail, guard, intoFolder, notText, readJson } from "@/lib/api";
import { MAX_DRIVE_TEXT } from "@/lib/auth/policy";
import { asSeen, short } from "@/lib/fileName";
import { readDriveFile } from "@/lib/storeFile";

type Ctx = { params: Promise<{ id: string }> };
const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** Get a node; for a markdown/text file, include its content (for the viewer/editor). `cut`: only the beginning of it. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  let node = await store.getDriveNode(id);
  if (!node) return fail("not found", 404);
  let content: string | undefined, cut: true | undefined;
  if (node.kind === "file" && node.objectKey && /^(text\/|application\/json)/.test(node.contentType || "")) {
    const now = await readDriveFile(node, (key) => getObjectStore().get(key)), text = now?.got.toString("utf8");
    node = now?.file ?? node;
    content = text?.slice(0, MAX_DRIVE_TEXT);
    if (text && text.length > MAX_DRIVE_TEXT) cut = true;
  }
  return json({ node, content, cut });
}

/** Rename / recolour / move. Body: { name?, color?, parentId? }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ name?: string; color?: string | null; parentId?: string | null }>(req);
  const wrong = notText(b, "name", "parentId", "color"); if (wrong) return wrong;
  const patch: { name?: string; color?: string | null; parentId?: string | null } = {};
  // Every sign may stand in it, but in the form that an upload stores (#card1606). Under a name that only looks the same, the
  // next upload of that file would be a second one, and nobody is asked.
  const name = short(asSeen(b.name ?? ""), 160);
  if (name) patch.name = name;
  if (b.color !== undefined) patch.color = b.color && HEX.test(b.color) ? b.color : null;
  const store = await getStore();
  if (b.parentId !== undefined) {
    // In itself, or in a folder that is somewhere inside it, it would be on no page.
    if (b.parentId && (await store.drivePath(b.parentId)).some((folder) => folder.id === id)) return fail("A folder cannot go into itself or into a folder inside it.");
    patch.parentId = b.parentId;
  }
  const node = await intoFolder(() => store.updateDriveNode(id, patch));
  if (node instanceof Response) return node;
  // The page shows this as it is.
  return node ? json(node) : fail("This was deleted meanwhile. Load the page again.", 404);
}

/** Delete a node recursively — removes every descendant's object + rows. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const subtree = await store.driveSubtree(id);
  // >>> Bytes stay until the bin entry is purged, so a restored file still resolves. The store
  // snapshots the whole subtree (root first) before removing the rows.
  await store.deleteDriveNode(id); // FK ON DELETE CASCADE removes descendant rows
  return json({ ok: true, removed: subtree.length, binned: true });
}
