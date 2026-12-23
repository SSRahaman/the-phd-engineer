"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Search, Star, X } from "lucide-react";
import type { ClaudeSession } from "@/lib/claude/sessions";
import { useLive } from "@/lib/useLive";
import { useRuntime } from "@/components/RuntimeProvider";
import { EmptyState } from "@/components/ui/EmptyState";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Spinner } from "@/components/ui/Spinner";
import { StatusDot } from "@/components/ui/StatusDot";

/*
  Claude Code sessions from every device, most recently active first. With `projectId` it is that
  project's sessions only (and the rows stop repeating the project's name).

  >>> A session's title is the name the person gave it, else the first thing they asked.
  >>> The list is read again when the reader comes back to the page. With live updates on, a sync from
  any device re-reads it too. "Active" is derived on the server from the last upload, so there it is
  also re-read once a minute while a row says Active — otherwise a session whose machine went to
  sleep would stay Active until the next event.
*/

export type SessionRow = ClaudeSession & { name: string | null; starred: boolean };
interface Loaded { query: string; sessions: SessionRow[] }

export const sessionTitle = (s: { name: string | null; title: string | null }): string => s.name || s.title || "Untitled session";

async function fetchSessions(query: string): Promise<SessionRow[] | null> {
  const res = await fetch(`/api/claude/sessions?${query}`, { cache: "no-store" }).catch(() => null);
  const body = res?.ok ? ((await res.json().catch(() => null)) as { sessions?: SessionRow[] } | null) : null;
  return body?.sessions ?? null;
}

export function SessionList({ projectId }: { projectId?: string }) {
  const { live } = useRuntime();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [projects, setProjects] = useState<ReadonlyMap<string, string>>(new Map());
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const query = new URLSearchParams({ ...(projectId ? { project: projectId } : {}), ...(q ? { q } : {}) }).toString();
  // Read again whenever the search changes or `tick` moves (the reader came back, a live event, the once-a-minute check).
  const load = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let current = true;
    void fetchSessions(query).then((list) => {
      if (!current) return;
      setFailed(!list);
      if (list) setData({ query, sessions: list });
    });
    return () => { current = false; };
  }, [query, tick]);
  useLive({ areas: ["claude", "devices"], projectId }, load);

  const anyActive = data?.sessions.some((s) => s.status === "active") ?? false;
  useEffect(() => {
    if (!live || !anyActive) return;
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [live, anyActive, load]);

  useEffect(() => {
    if (projectId) return;
    fetch("/api/projects").then((r) => (r.ok ? r.json() : []))
      .then((list: { id: string; name: string }[]) => setProjects(new Map((Array.isArray(list) ? list : []).map((p) => [p.id, p.name]))))
      .catch(() => {});
  }, [projectId]);

  const sessions = data?.sessions ?? [];
  const loading = data?.query !== query && !failed;

  return (
    <div>
      <div className="filter-bar">
        <div className="input-icon filter-search filter-search-start">
          <Search size={14} aria-hidden />
          <input className="input" type="search" placeholder="Search sessions" aria-label="Search sessions" value={text}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && text) { e.stopPropagation(); setText(""); } }} />
          {text && <button type="button" className="icon-btn icon-btn-sm" aria-label="Clear search" onClick={() => setText("")}><X size={14} /></button>}
        </div>
        {loading && data && <Spinner label="Updating the list" />}
      </div>

      {!data ? (
        failed ? (
          <div className="panel">
            <EmptyState title="The sessions could not be loaded." body="Check the connection and try again."
              action={<button type="button" className="btn" onClick={() => { setFailed(false); load(); }}>Try again</button>} />
          </div>
        ) : (
          <ul className="list card" aria-busy="true" aria-label="Loading sessions">
            {[0, 1, 2].map((i) => <li key={i} className="row"><span className="row-main"><span className="skeleton">Loading</span></span></li>)}
          </ul>
        )
      ) : sessions.length === 0 ? (
        <div className="panel">
          {q
            ? <EmptyState title={`No sessions match “${q}”.`} action={<button type="button" className="btn" onClick={() => setText("")}>Clear search</button>} />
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
                  {!projectId && <span>{(s.projectId && projects.get(s.projectId)) || (s.projectId ? "Project" : "No project")}</span>}
                  {s.deviceName && <span>{s.deviceName}</span>}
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
