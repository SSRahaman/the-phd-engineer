import { getStore } from "@/lib/store";
import { json } from "@/lib/api";
import { readPrincipal } from "@/lib/auth/principal";
import { withAdders } from "@/lib/whoDidIt";

/** Search the whole Drive by name. ?q=<query>. Type filter + sort happen client-side. */
export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") || "").trim();
  if (q.length < 1) return json({ nodes: [] });
  return json({ nodes: await withAdders(readPrincipal(req), await (await getStore()).searchDrive(q)) });
}
