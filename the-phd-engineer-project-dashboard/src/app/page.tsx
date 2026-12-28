import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@/lib/store";
import { currentWork } from "@/lib/boardWork";
import { recentSessions } from "@/lib/claude/sessions";
import { NO_PROJECT, plural, sessionTitle } from "@/lib/fmt";
import type { CardInfo, LogEntry, Project } from "@/lib/store/types";
import { currentPrincipal } from "@/lib/auth/current";
import { withNames } from "@/lib/whoDidIt";
import { words } from "@/lib/search/words";
import { actorName } from "@/components/board/model";
import { NewProject } from "@/components/NewProject";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LiveRefresh } from "@/components/ui/LiveRefresh";
import { PartFailed } from "@/components/ui/PartFailed";
import { PageHeader } from "@/components/ui/PageHeader";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { StatusDot, type DotTone } from "@/components/ui/StatusDot";
import { Swatch } from "@/components/ui/Swatch";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Home" };

/*
  Home — what needs attention, not counts. Four sections, in the order someone checking in from a
  phone needs them: what is waiting for a decision, what Claude is doing right now, what happened,
  and the projects themselves.

  >>> RULE: the reads are BOUNDED. Home looks at the PROJECT_LIMIT most recently touched projects
  and nothing else — one read for the project list, one for the sessions, one for the names of those
  that are shown, then a board and a few log lines per project in that window. An account with 300
  projects costs the same as one with 12. Never loop over every project here; the full list is the
  Projects page.

  >>> "Recently touched" is the later of the project's own last change and its last Claude session
  — both already in hand, so ranking costs no extra read.

  >>> The page is server-rendered and read again when the person comes back to it, to the tab or with the
  browser's Back (LiveRefresh) — no polling. With live updates on, it also follows each change.
*/
const PROJECT_LIMIT = 12;
const LOG_PER_PROJECT = 6;
const WAITING_ROWS = 8;
const SESSION_ROWS = 6;
const ACTIVITY_ROWS = 10;

const SESSION_STATE: Record<string, { tone: DotTone; label: string }> = {
  active: { tone: "ok", label: "Active" },
  idle: { tone: "muted", label: "Idle" },
  ended: { tone: "muted", label: "Ended" },
};

const later = (a: string, b: string | undefined | null): string => (b && b > a ? b : a);

export default async function Home() {
  const store = await getStore();
  // The session list is another service's data: if it cannot be read, Home still shows the rest and says so.
  const [projects, sessions] = await Promise.all([store.listProjects(), recentSessions(24, 12).catch(() => null)]);

  if (projects.length === 0) {
    return (
      <div className="page">
        <PageHeader title="Home" />
        <div className="panel">
          <EmptyState title="No projects yet." body="A project gets its own board. Create one, then connect a device so Claude can work on it." action={<NewProject />} />
        </div>
      </div>
    );
  }

  const lastSession = new Map<string, string>();
  for (const s of sessions ?? []) if (s.projectId) lastSession.set(s.projectId, later(s.lastActivityAt, lastSession.get(s.projectId)));
  const touched = (p: Project) => later(p.updatedAt, lastSession.get(p.id));
  const recent = [...projects].sort((a, b) => touched(b).localeCompare(touched(a))).slice(0, PROJECT_LIMIT);

  const shown = (sessions ?? []).slice(0, SESSION_ROWS);
  const [facts, marks] = await Promise.all([
    Promise.all(recent.map(async (project) => {
      const [work, log] = await Promise.all([currentWork(store, project.id), store.listLog(project.id, LOG_PER_PROJECT)]);
      return { project, work, log };
    })),
    shown.length ? store.listClaudeSessionMarks(shown.map((s) => s.id)) : [],
  ]);
  const called = new Map(marks.map((m) => [m.sessionId, m.name]));

  // 1. Cards sitting in a review (UAT) lane — the longest wait first.
  const waiting: { card: CardInfo; project: Project; boardId: string; lane: string }[] = [];
  for (const { project, work } of facts) {
    for (const board of work.boards) {
      const review = new Map(board.columns.filter((c) => c.kind === "uat").map((c) => [c.id, c.title]));
      for (const card of board.cards) {
        const lane = review.get(card.columnId);
        if (lane) waiting.push({ card, project, boardId: board.id, lane });
      }
    }
  }
  waiting.sort((a, b) => a.card.updatedAt.localeCompare(b.card.updatedAt));

  // 3. The newest log lines of those projects, merged.
  const newest = facts.flatMap(({ log }) => log).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, ACTIVITY_ROWS);
  const ofProject = new Map(recent.map((project) => [project.id, project]));
  const activity: { entry: LogEntry; project: Project }[] = (await withNames(await currentPrincipal(), newest, (e) => [e.actor, e.createdAt]))
    .map((entry) => ({ entry, project: ofProject.get(entry.projectId)! }));

  const nameOf = new Map(projects.map((p) => [p.id, p.name]));

  return (
    <div className="page">
      <LiveRefresh areas={["cards", "boards", "projects", "log", "claude"]} />
      <PageHeader title="Home" />
      <div className="split">
        <section className="panel" aria-labelledby="home-waiting">
          <header className="panel-header">
            <h2 id="home-waiting" className="section-title">Waiting for you</h2>
            {waiting.length > 0 && <span className="count" aria-label={plural(waiting.length, "card")}>{waiting.length}</span>}
          </header>
          {waiting.length === 0 ? <p className="muted">No cards are waiting for review.</p> : (
            <ul className="list">
              {waiting.slice(0, WAITING_ROWS).map(({ card, project, boardId, lane }) => (
                <li key={card.id}>
                  <Link className="row" href={`/boards/${boardId}?card=${card.id}`}>
                    <span className="row-main">
                      <span className="row-title clamp-2">{card.title}</span>
                      <span className="row-meta">
                        <span>{project.name}</span>
                        <span>{lane}</span>
                        <span className="ref">#{card.ref || card.id.slice(0, 8)}</span>
                      </span>
                    </span>
                    <span className="row-end is-inline"><RelativeTime iso={card.updatedAt} /></span>
                  </Link>
                </li>
              ))}
              {waiting.length > WAITING_ROWS && <li className="row meta">{plural(waiting.length - WAITING_ROWS, "more card")} on the boards.</li>}
            </ul>
          )}
        </section>

        <section className="panel" aria-labelledby="home-sessions">
          <header className="panel-header">
            <h2 id="home-sessions" className="section-title">Sessions</h2>
            <Link href="/sessions">All sessions</Link>
          </header>
          {!sessions ? <PartFailed what="The sessions" />
            : sessions.length === 0 ? <p className="muted">No Claude Code sessions in the last 24 hours.</p> : (
            <ul className="list">
              {shown.map((s) => {
                const state = SESSION_STATE[s.status] ?? SESSION_STATE.idle;
                return (
                  <li key={s.id} className="row">
                    <span className="row-main">
                      <span className="row-title truncate">{sessionTitle({ name: called.get(s.id), title: s.title })}</span>
                      <span className="row-meta">
                        <span>{(s.projectId && nameOf.get(s.projectId)) || NO_PROJECT}</span>
                        {s.deviceName && <span>{s.deviceName}</span>}
                      </span>
                    </span>
                    <span className="row-end is-inline">
                      <StatusDot tone={state.tone} label={state.label} />
                      <RelativeTime iso={s.lastActivityAt} />
                    </span>
                  </li>
                );
              })}
              {sessions.length > SESSION_ROWS && <li className="row meta">{plural(sessions.length - SESSION_ROWS, "more session")} in the last 24 hours.</li>}
            </ul>
          )}
        </section>

        <section className="panel" aria-labelledby="home-activity">
          <header className="panel-header">
            <h2 id="home-activity" className="section-title">Recent activity</h2>
          </header>
          {activity.length === 0 ? <p className="muted">Nothing has been logged yet.</p> : (
            <ul className="list">
              {activity.map(({ entry, project }) => (
                <li key={entry.id}>
                  <Link className="row" href={`/projects/${project.id}?tab=activity`}>
                    <span className="row-main">
                      <span className="clamp-2">{words(entry.action, 300)}</span>
                      <span className="row-meta">
                        <span>{actorName(entry.actor, entry.person)}</span>
                        <span>{project.name}</span>
                      </span>
                    </span>
                    <span className="row-end is-inline"><RelativeTime iso={entry.createdAt} /></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel" aria-labelledby="home-projects">
          <header className="panel-header">
            <h2 id="home-projects" className="section-title">Projects</h2>
            <Link href="/projects">{projects.length > facts.length ? `All ${projects.length} projects` : "All projects"}</Link>
          </header>
          <ul className="list">
            {facts.map(({ project, work, log }) => {
              const last = work.boards.flatMap((b) => [b, ...b.cards]).reduce((t, x) => later(t, x.updatedAt), later(touched(project), log[0]?.createdAt));
              return (
                <li key={project.id}>
                  <Link className="row" href={`/projects/${project.id}`}>
                    <Swatch color={project.brandColor} />
                    <span className="row-main"><span className="row-title truncate">{project.name}</span></span>
                    <span className="row-end is-inline">
                      {work.bugs > 0 && <Badge tone="danger">{plural(work.bugs, "bug")}</Badge>}
                      <span>{work.open.length} open</span>
                      <RelativeTime iso={last} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}
