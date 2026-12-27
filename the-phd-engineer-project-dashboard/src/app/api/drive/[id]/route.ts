import { getStore, getObjectStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { MAX_DRIVE_TEXT } from "@/lib/auth/policy";

type Ctx = { params: Promise<{ id: string }> };
const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** Get a node; for a markdown/text file, include its content (for the viewer/editor). `cut`: only the beginning of it. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  const node = await store.getDriveNode(id);
  if (!node) return fail("not found", 404);
  let content: string | undefined, cut: true | undefined;
  if (node.kind === "file" && node.objectKey && /^(text\/|application\/json)/.test(node.contentType || "")) {
    const buf = await getObjectStore().get(node.objectKey);
    const text = buf?.toString("utf8");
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
  const patch: { name?: string; color?: string | null; parentId?: string | null } = {};
  if (b.name !== undefined) patch.name = b.name.trim().slice(0, 160);
  if (b.color !== undefined) patch.color = b.color && HEX.test(b.color) ? b.color : null;
  if (b.parentId !== undefined) { if (b.parentId === id) return fail("a folder can't be its own parent"); patch.parentId = b.parentId; }
  const node = await (await getStore()).updateDriveNode(id, patch);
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
