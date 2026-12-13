import { caller, fail, json } from "@/lib/api";
import { agentBriefing, type BriefEvent } from "@/lib/agentBriefing";

/**
 * The standing brief for a project, sized for a Claude Code hook (see lib/agentBriefing.ts).
 * `?project=<id>&app=&session=&event=start|resume|compact|prompt`
 * → `{ project, sopHash, text, digest, feedback, sopMarkdown }`
 */
const EVENTS: readonly BriefEvent[] = ["start", "resume", "compact", "prompt"];

export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const q = new URL(req.url).searchParams;
  const app = q.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name");
  const b = await agentBriefing(q.get("project") || "", { app, sessionId: q.get("session"), event: EVENTS.find((e) => e === q.get("event")) ?? "start" });
  if (!b) return fail("no such project", 404);
  return json(b);
}
