import { getStore } from "@/lib/store";
import { json } from "@/lib/api";
import { readPrincipal } from "@/lib/auth/principal";
import { withAdders } from "@/lib/whoDidIt";

/** List a folder's children + its breadcrumb. ?parent=<id> (omit for root). `person` names who added one when that is not the reader. */
export async function GET(req: Request) {
  const store = await getStore();
  const parentId = new URL(req.url).searchParams.get("parent") || null;
  const [nodes, path] = await Promise.all([store.listDrive(parentId), parentId ? store.drivePath(parentId) : Promise.resolve([])]);
  const [named, way] = await Promise.all([nodes, path].map((list) => withAdders(readPrincipal(req), list)));
  return json({ nodes: named, path: way });
}
