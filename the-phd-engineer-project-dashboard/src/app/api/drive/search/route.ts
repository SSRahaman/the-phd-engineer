import { getStore } from "@/lib/store";
import { json } from "@/lib/api";

/** Search the whole Drive by name. ?q=<query>. Type filter + sort happen client-side. */
export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") || "").trim();
  if (q.length < 1) return json({ nodes: [] });
  return json({ nodes: await (await getStore()).searchDrive(q) });
}
