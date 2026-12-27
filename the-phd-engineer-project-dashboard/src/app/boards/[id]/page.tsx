import { hasFramework } from "@/lib/frameworks";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getStore } from "@/lib/store";
import { StandaloneBoard } from "@/components/board/BoardView";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

// >>> RESTRICTION: read no cards for the title. Next asks for it for every link to this page that comes
// into view, and Home links to up to eight cards: each one read the whole board (#card1363).
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const board = await (await getStore()).getBoardInfo((await params).id, () => []);
  return { title: board?.title ?? "Board" };
}

export default async function BoardPage({ params }: Props) {
  const { id } = await params;
  const store = await getStore();
  const board = await store.getBoardInfo(id);
  if (!board) notFound();

  /*
    >>> Back goes to the PROJECT the board belongs to, not to the boards list: a board is opened
    from its project, and a back link to /boards dropped you out of the project altogether. The
    link names where it goes. A board with no project goes back to Boards.
  */
  const project = board.projectId ? await store.getProjectInfo(board.projectId) : null;

  return (
    // The page fills the viewport and the lanes scroll inside it, so lane titles stay on screen.
    <div className="page page-fill">
      {/* >>> A bench (Frappe) project holds many apps behind one board, so its cards can name their app. */}
      <StandaloneBoard key={board.id}
        back={project ? { href: `/projects/${project.id}`, label: project.name } : { href: "/boards", label: "Boards" }}
        initial={board}
        isBench={hasFramework(project?.framework, "frappe")}
      />
    </div>
  );
}
