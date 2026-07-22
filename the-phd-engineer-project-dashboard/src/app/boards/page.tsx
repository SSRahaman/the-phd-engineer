import Link from "next/link";
import { KanbanSquare } from "lucide-react";
import { getStore } from "@/lib/store";
import { NewBoard } from "@/components/NewBoard";

export const dynamic = "force-dynamic";

export default async function BoardsList() {
  const boards = await (await getStore()).listBoards();
  return (
    <div>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1.25rem" }}>
        <div>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Boards</h1>
          <p className="muted" style={{ fontSize: ".85rem" }}>Plan work as kanban — cards carry the same feature tags as the mind-map.</p>
        </div>
        <NewBoard />
      </header>
      {boards.length === 0 ? (
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <KanbanSquare size={28} color="var(--muted)" />
          <p className="muted" style={{ marginTop: ".5rem" }}>No boards yet.</p>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: "1rem" }}>
          {boards.map((b) => (
            <Link key={b.id} href={`/boards/${b.id}`} className="card" style={{ padding: "1rem", display: "block" }}>
              <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
                <KanbanSquare size={18} color="var(--accent)" />
                <span style={{ fontWeight: 600 }}>{b.title}</span>
              </div>
              <div className="muted" style={{ fontSize: ".75rem", marginTop: ".5rem" }}>updated {new Date(b.updatedAt).toLocaleDateString()}</div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
