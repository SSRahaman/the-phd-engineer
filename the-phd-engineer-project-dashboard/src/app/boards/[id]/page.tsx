import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getStore } from "@/lib/store";
import { BoardView } from "@/components/BoardView";

export const dynamic = "force-dynamic";

export default async function BoardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const board = await (await getStore()).getBoard(id);
  if (!board) notFound();

  return (
    <div>
      <header style={{ display: "flex", alignItems: "center", gap: ".75rem", marginBottom: "1.25rem" }}>
        <Link href="/boards" className="btn btn-ghost"><ArrowLeft size={16} /></Link>
        <h1 style={{ fontSize: "1.4rem", fontWeight: 700 }}>{board.title}</h1>
      </header>
      <BoardView board={{ id: board.id, title: board.title, columns: board.columns, cards: board.cards.map((c) => ({ id: c.id, columnId: c.columnId, title: c.title, tags: c.tags })) }} />
    </div>
  );
}
