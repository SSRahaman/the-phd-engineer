import { hasFramework } from "@/lib/frameworks";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getStore } from "@/lib/store";
import { getBoardView } from "@/lib/boardWork";
import { StandaloneBoard } from "@/components/board/BoardView";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

// >>> WHY: the tab title and the page both need the board. Without this it was read twice for one opening.
const readBoard = cache(async (id: string) => getBoardView(await getStore(), id));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const board = await readBoard((await params).id);
  return { title: board?.title ?? "Board" };
}

export default async function BoardPage({ params }: Props) {
  const { id } = await params;
  const store = await getStore();
  const board = await readBoard(id);
  if (!board) notFound();

  /*
    >>> Back goes to the PROJECT the board belongs to, not to the boards list: a board is opened
    from its project, and a back link to /boards dropped you out of the project altogether. The
    link names where it goes. A board with no project goes back to Boards.
  */
  const project = board.projectId ? await store.getProject(board.projectId) : null;

  return (
    // The page fills the viewport and the lanes scroll inside it, so lane titles stay on screen.
    <div className="page page-fill">
      {/* >>> A bench (Frappe) project holds many apps behind one board, so its cards can name their app. */}
      <StandaloneBoard key={board.id}
        back={project ? { href: `/projects/${project.id}`, label: project.name } : { href: "/boards", label: "Boards" }}
        initial={{ id: board.id, projectId: board.projectId, title: board.title, createdAt: board.createdAt, updatedAt: board.updatedAt, columns: board.columns, cards: board.cards }}
        isBench={hasFramework(project?.framework, "frappe")}
      />
    </div>
  );
}
