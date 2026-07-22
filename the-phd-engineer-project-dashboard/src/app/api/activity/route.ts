import { activitySince } from "@/lib/activity";
import { json } from "@/lib/api";

/** Live-change feed for the browser watcher. ?since=<lastId>; 0 = just get lastId. */
export async function GET(req: Request) {
  const since = Number(new URL(req.url).searchParams.get("since") || 0);
  return json(activitySince(since));
}
