"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Search, Star, X } from "lucide-react";
import type { ClaudeSession } from "@/lib/claude/sessions";
import { NO_PROJECT, sessionTitle } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { useRuntime } from "@/components/RuntimeProvider";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Spinner } from "@/components/ui/Spinner";
import { StatusDot } from "@/components/ui/StatusDot";
import { getJson, useFetched } from "@/components/ui/useFetched";

/*
  Claude Code sessions from every device, most recently active first. With `projectId` it is that
  project's sessions only (and the rows stop repeating the project's name).

  >>> The list is read again when the reader comes back to the page. With live updates on, a sync from
  any device re-reads it too. "Active" is derived on the server from the last upload, so there it is
  also re-read once a minute while a row says Active — otherwise a session whose machine went to
  sleep would stay Active until the next event.
*/

export type SessionRow = ClaudeSession & { name: string | null; starred: boolean };

export function SessionList({ projectId }: { projectId?: string }) {
  const { live } = useRuntime();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [starred, setStarred] = useState(false);
  /** The names, and "" for a project that was deleted. Undefined until they are here: nothing is said about a row's project before that. */
  const [projects, setProjects] = useState<ReadonlyMap<string, string>>();

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const query = new URLSearchParams({ ...(projectId ? { project: projectId } : {}), ...(q ? { q } : {}), ...(starred ? { starred: "1" } : {}) }).toString();
  // Read again whenever the search changes, the reader comes back, on a live event and in the once-a-minute check.
  const { data, failed, reload: load } = useFetched<{ sessions: SessionRow[] }>(`/api/claude/sessions?${query}`);
  useLive({ areas: ["claude", "devices"], projectId }, load);
  // The rows of the search before stay until the new answer is here, and only until then.
  const [before, setBefore] = useState<SessionRow[]>();
  if (data && data.sessions !== before) setBefore(data.sessions);
  const loading = data === undefined;
  const sessions = loading ? before : data?.sessions;

  const anyActive = sessions?.some((s) => s.status === "active") ?? false;
  useEffect(() => {
    if (!live || !anyActive) return;
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [live, anyActive, load]);

  // The names are read once more for projects that are not among them: they can be newer. What is still not there was deleted.
  // >>> RULE: never twice for the same project. That is a read of every project, and each step of a search asked for it (#card1720).
  const unknown = projects && [...new Set(sessions?.flatMap((s) => (s.projectId && !projects.has(s.projectId) ? [s.projectId] : [])))].join(" ");
  useEffect(() => {
    if (projectId || unknown === "") return;
    void getJson<{ id: string; name: string }[]>("/api/projects").then(({ data }) => {
      if (data) setProjects((had) => new Map([...(had ?? []), ...(unknown?.split(" ") ?? []).map((id) => [id, ""] as const), ...data.map((p) => [p.id, p.name] as const)]));
    });
  }, [projectId, unknown]);

  return (
    <div>
      <div className="filter-bar">
        <div className="input-icon filter-search filter-search-start">
          <Search size={14} aria-hidden />
          <input className="input" type="search" placeholder="Search sessions" aria-label="Search sessions" value={text}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && text) { e.stopPropagation(); setText(""); } }} />
          {text && <button type="button" className="icon-btn icon-btn-sm" aria-label="Clear search" onClick={() => setText("")}><X size={14} /></button>}
        </div>
        <label className="check-label">
          <input type="checkbox" className="check" checked={starred} onChange={(e) => setStarred(e.target.checked)} />
          Starred only
        </label>
        {loading && sessions && <Spinner label="Updating the list" />}
      </div>

      {failed && <LoadFailed what="The sessions" {...failed} />}
      {!sessions ? (
        !failed && (
          <ul className="list card" aria-busy="true" aria-label="Loading sessions">
            {[0, 1, 2].map((i) => <li key={i} className="row"><span className="row-main"><span className="skeleton">Loading</span></span></li>)}
          </ul>
        )
      ) : sessions.length === 0 ? (
        <div className="panel">
          {q
            ? <EmptyState title={starred ? `No starred sessions match “${q}”.` : `No sessions match “${q}”.`} action={<button type="button" className="btn" onClick={() => setText("")}>Clear search</button>} />
            : starred
            ? <EmptyState title="No session has a star yet." body="Open a session and click the star at the top. It is then quick to find here."
                action={<button type="button" className="btn" onClick={() => setStarred(false)}>Show all sessions</button>} />
            : <EmptyState title="No sessions yet." body="Claude Code sessions are listed here once a device syncs them."
                action={<Link className="btn" href="/connect">Connect a device</Link>} />}
        </div>
      ) : (
        <ul className="list card">
          {sessions.map((s) => (
            <li key={s.id} className="row">
              <span className="row-main">
                <Link href={`/sessions/${s.id}`} className="row-title row-link clamp-2">{sessionTitle(s)}</Link>
                <span className="row-meta">
                  {!projectId && (projects || !s.projectId) && <span>{(s.projectId && projects?.get(s.projectId)) || NO_PROJECT}</span>}
                  {s.deviceName && <span>{s.deviceName}</span>}
                  {s.cwd && <span className="mono truncate">{s.cwd}</span>}
                  {s.gitBranch && <span className="mono truncate">{s.gitBranch}</span>}
                </span>
              </span>
              <span className="row-end">
                {s.starred && <><Star size={14} className="is-starred" aria-hidden /><span className="sr-only">Starred</span></>}
                {s.status === "active" && <StatusDot tone="ok" label="Active" />}
                <RelativeTime iso={s.lastActivityAt} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
