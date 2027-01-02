import { caller, json } from "@/lib/api";
import { getStore } from "@/lib/store";
import { isSafeDocKey } from "@/lib/store/docs";
import { listSessions, MOST_BY_ID, marked, sessionsById } from "@/lib/claude/sessions";

/**
 * Claude Code sessions from every device, most recently active first.
 * `?project=` · `?device=` · `?q=` (matches the title, the name you gave it, the folder, the beginning of the id) · `?limit=`
 * `?ids=` (with commas) only these · `?starred=1` only those with a star
 *
 * >>> WHY the starred ones are read by their ids: a list goes back `limit` sessions, and a star is for finding an old one again.
 */
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const q = new URL(req.url).searchParams;
  const projectId = q.get("project"), deviceId = q.get("device"), ids = q.get("ids")?.split(",").filter(isSafeDocKey).slice(0, MOST_BY_ID), starred = q.get("starred") === "1";
  const store = await getStore();
  const marks = new Map((await store.listClaudeSessionMarks(ids)).map((m) => [m.sessionId, m]));
  const wanted = starred ? [...marks.values()].filter((m) => m.starred).map((m) => m.sessionId) : ids;
  const sessions = wanted
    ? (await sessionsById(wanted)).filter((s) => (!projectId || s.projectId === projectId) && (!deviceId || s.deviceId === deviceId))
    : await listSessions({ projectId, deviceId, limit: Number(q.get("limit")) || 100 });
  const needle = (q.get("q") || "").trim().toLowerCase();
  const out = sessions
    .map((s) => ({ ...s, ...marked(marks.get(s.id)) }))
    .filter((s) => !needle || s.id.startsWith(needle) || [s.title, s.name, s.cwd, s.gitBranch, s.deviceName].some((v) => v?.toLowerCase().includes(needle)));
  return json({ sessions: out });
}
