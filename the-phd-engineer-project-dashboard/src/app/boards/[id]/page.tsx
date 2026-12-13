import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getStore } from "@/lib/store";
import { BoardView } from "@/components/BoardView";
import { boardWorkItems } from "@/lib/boardWork";
import { benchRoot } from "@/lib/projectPaths";

export const dynamic = "force-dynamic";

export default async function BoardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const store = await getStore();
  const board = await store.getBoard(id);
  if (!board) notFound();

  // The board also carries the project's OPEN tasks and bugs, each with its #ref and IN ITS OWN
  // LANE (user directive — "apply this for all columns like working on it, testing"). Derived by
  // `lib/boardWork`, the same function the API and phd_project_context use — so the page, a fetch
  // and the AI never disagree about what is on this board.
  const items = await boardWorkItems(store, board.projectId, board.columns);

  /*
    >>> Back goes to the PROJECT you came from, not the boards list. A board is opened from its
    project ("Board" button), so a back arrow to /boards dumped you out of the project entirely and
    you had to navigate back in — the reported frustration. When the board belongs to a project we
    return there (named, so it's obvious where back goes) and offer "All boards" as the secondary.
  */
  const project = board.projectId ? await store.getProject(board.projectId) : null;
  const backHref = project ? `/projects/${project.id}` : "/boards";
  const backLabel = project ? project.name : "Boards";

  return (
    <div>
      <header style={{ display: "flex", alignItems: "center", gap: ".75rem", marginBottom: "1.25rem", flexWrap: "wrap" }}>
        <Link href={backHref} className="btn btn-ghost" title={`Back to ${backLabel}`} style={{ gap: ".4rem" }}>
          <ArrowLeft size={16} /> <span style={{ fontSize: ".82rem", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{backLabel}</span>
        </Link>
        <h1 style={{ fontSize: "1.4rem", fontWeight: 700 }}>{board.title}</h1>
        {project && <Link href="/boards" className="muted" style={{ fontSize: ".76rem", marginLeft: "auto" }}>All boards →</Link>}
      </header>
      <BoardView initial={{
        id: board.id, title: board.title, projectId: board.projectId,
        columns: board.columns.map((c) => ({ id: c.id, title: c.title, color: c.color, kind: c.kind })),
        cards: board.cards.map((c) => ({ id: c.id, ref: c.ref, columnId: c.columnId, appRef: c.appRef, title: c.title, body: c.body, tags: c.tags, priority: c.priority, moveCount: c.moveCount, createdAt: c.createdAt, updatedAt: c.updatedAt })),
      }} items={items} projectName={project?.name ?? null} isBench={!!(project && benchRoot(project))} />
    </div>
  );
}
