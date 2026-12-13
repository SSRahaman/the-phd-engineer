import { caller, json } from "@/lib/api";
import { getStore } from "@/lib/store";
import { listSessions } from "@/lib/claude/sessions";

/**
 * Claude Code sessions from every device, most recently active first.
 * `?project=` · `?device=` · `?q=` (matches the title, the name you gave it, the folder) · `?limit=`
 */
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const q = new URL(req.url).searchParams;
  const sessions = await listSessions({ projectId: q.get("project"), deviceId: q.get("device"), limit: Number(q.get("limit")) || 100 });
  const marks = new Map((await (await getStore()).listClaudeSessionMarks()).map((m) => [m.sessionId, m]));
  const needle = (q.get("q") || "").trim().toLowerCase();
  const out = sessions
    .map((s) => ({ ...s, name: marks.get(s.id)?.name ?? null, starred: marks.get(s.id)?.starred ?? false }))
    .filter((s) => !needle || [s.title, s.name, s.cwd, s.gitBranch, s.deviceName].some((v) => v?.toLowerCase().includes(needle)));
  return json({ sessions: out });
}
