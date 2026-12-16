import { shortFolder } from "./parse";
import type { HostClaude, HostSessionLink } from "./types";

/**
 * Which stored Claude session goes with a running Claude Code program?
 *
 * >>> What this can and cannot know: the system says which FOLDER a program works in, not which
 * session it has open. So the link is "the latest session synced from this machine in the same
 * folder", and the screen says exactly that. Two programs in one folder get the same link.
 *
 * >>> RULE: only sessions synced from THIS machine count (`deviceIds`: the devices whose host
 * name is this machine's). Another computer with the same folder path is another computer.
 */
export interface SessionLite {
  id: string;
  title: string | null;
  cwd: string | null;
  status: "active" | "idle" | "ended";
  lastActivityAt: string;
  deviceId: string | null;
  devices?: string[];
}

const TITLE_MAX = 120;

export function linkSessions(
  claude: readonly HostClaude[],
  sessions: readonly SessionLite[],
  here: { home: string; deviceIds: ReadonlySet<string> },
): Record<string, HostSessionLink> {
  const out: Record<string, HostSessionLink> = {};
  if (!here.deviceIds.size) return out;
  const newest = new Map<string, SessionLite>();
  for (const s of sessions) {
    if (!s.cwd) continue;
    const onThisMachine = (s.deviceId !== null && here.deviceIds.has(s.deviceId)) || (s.devices ?? []).some((d) => here.deviceIds.has(d));
    if (!onThisMachine) continue;
    const folder = shortFolder(s.cwd.replace(/\/+$/, "") || "/", here.home);
    const had = newest.get(folder);
    if (!had || s.lastActivityAt > had.lastActivityAt) newest.set(folder, s);
  }
  for (const c of claude) {
    const s = c.folder ? newest.get(c.folder) : undefined;
    if (!s) continue;
    const title = (s.title ?? "").replace(/\s+/g, " ").trim();
    out[String(c.pid)] = {
      id: s.id,
      title: title ? (title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title) : "Untitled session",
      status: s.status,
      lastActivityAt: s.lastActivityAt,
    };
  }
  return out;
}
