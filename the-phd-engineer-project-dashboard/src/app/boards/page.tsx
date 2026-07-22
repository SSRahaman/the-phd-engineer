import Link from "next/link";
import { KanbanSquare, Bot } from "lucide-react";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function BoardsList() {
  const boards = await (await getStore()).listBoards();
  return (
    <div>
      <header style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Boards</h1>
        <p className="muted" style={{ fontSize: ".85rem", display: "flex", alignItems: "center", gap: ".4rem" }}>
          <Bot size={14} /> Boards are created automatically with each project and managed by Claude — read-only here.
        </p>
      </header>
      {boards.length === 0 ? (
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <KanbanSquare size={28} color="var(--muted)" />
          <p className="muted" style={{ marginTop: ".5rem" }}>No boards yet — create a project and its board appears here.</p>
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
