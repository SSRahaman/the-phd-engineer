import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@/lib/store";
import { getBoardView } from "@/lib/boardWork";
import { isOpen } from "@/lib/boardLanes";
import { plural } from "@/lib/fmt";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LiveRefresh } from "@/components/ui/LiveRefresh";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pager } from "@/components/ui/Pager";
import { RelativeTime } from "@/components/ui/RelativeTime";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Boards" };

/*
  >>> RULE: a board is NOT hand-created. Every project gets ONE board when it is created, and the
  board goes with the project when it is deleted. So this page only lists and opens boards — no
  "New board", and no delete: with no way to add one back, deleting a board would leave its
  project without one.

  >>> The per-lane counts need each board's cards, so the list is read a PAGE at a time (PER_PAGE
  boards, most recently changed first). The cost of opening this page does not grow with the
  number of projects.
*/
const PER_PAGE = 24;

export default async function BoardsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const store = await getStore();
  const [all, projects] = await Promise.all([store.listBoards(), store.listProjects()]);
  const boards = [...all].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pages = Math.max(1, Math.ceil(boards.length / PER_PAGE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number((await searchParams).page)) || 1));
  const shown = (await Promise.all(boards.slice((page - 1) * PER_PAGE, page * PER_PAGE).map((b) => getBoardView(store, b.id))))
    .filter((b) => b !== null);
  const projectName = new Map(projects.map((p) => [p.id, p.name]));

  return (
    <div className="page">
      <LiveRefresh areas={["boards", "cards", "projects"]} />
      <PageHeader title="Boards" meta={boards.length > 0 ? plural(boards.length, "board") : undefined} />
      {boards.length === 0 ? (
        <div className="panel">
          <EmptyState title="No boards yet." body="A board is created with its project." action={<Link className="btn" href="/projects">Go to projects</Link>} />
        </div>
      ) : (
        <div className="stack">
          <ul className="list card">
            {shown.map((b) => {
              const open = b.cards.filter((c) => isOpen(b.columns, c.columnId));
              const bugs = open.filter((c) => c.kind === "bug").length;
              const project = b.projectId ? projectName.get(b.projectId) : null;
              return (
                <li key={b.id}>
                  <Link className="row" href={`/boards/${b.id}`}>
                    <span className="row-main">
                      <span className="row-title">{b.title}</span>
                      <span className="row-meta">
                        {project && project !== b.title && <span>{project}</span>}
                        {b.counts.map((l) => <span key={l.columnId}>{l.title} {l.total}</span>)}
                      </span>
                    </span>
                    <span className="row-end">
                      {bugs > 0 && <Badge tone="danger">{plural(bugs, "open bug")}</Badge>}
                      <span>{open.length} open</span>
                      <RelativeTime iso={b.updatedAt} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <Pager page={page} pages={pages} hrefFor={(n) => (n === 1 ? "/boards" : `/boards?page=${n}`)} />
        </div>
      )}
    </div>
  );
}
