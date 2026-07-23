import { getStore } from "@/lib/store";
import { json } from "@/lib/api";

/** List a folder's children + its breadcrumb. ?parent=<id> (omit for root). */
export async function GET(req: Request) {
  const store = await getStore();
  const parentId = new URL(req.url).searchParams.get("parent") || null;
  const [nodes, path] = await Promise.all([store.listDrive(parentId), parentId ? store.drivePath(parentId) : Promise.resolve([])]);
  return json({ nodes, path });
}
