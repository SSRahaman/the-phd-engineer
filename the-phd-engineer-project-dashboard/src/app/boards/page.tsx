import Link from "next/link";
import { KanbanSquare } from "lucide-react";
import { getStore } from "@/lib/store";
import { fmtTs } from "@/lib/fmt";

export const dynamic = "force-dynamic";

/*
  >>> RULE (user directive): a board is NOT hand-created. Every project auto-gets ONE board on
  creation (createBoardFor in createProject), and it dies with the project (deleteProject). So
  this page only LISTS + opens them — no "New board", and no standalone delete: with no way to
  add one back, deleting a board would strand its project with no board. Board lifecycle = project
  lifecycle.
*/

export default async function BoardsList() {
  const boards = await (await getStore()).listBoards();
  return (
    <div>
      <header style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Boards</h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>
          One board per project, created automatically with it. Open a board to work its cards — Claude works the same boards through the API/MCP.
        </p>
      </header>
      {boards.length === 0 ? (
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <KanbanSquare size={28} color="var(--muted)" />
          <p className="muted" style={{ marginTop: ".5rem" }}>No boards yet — create a project and its board appears here automatically.</p>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: "1rem" }}>
          {boards.map((b) => (
            <Link key={b.id} href={`/boards/${b.id}`} className="card phd-drive-card" style={{ padding: "1rem", display: "block" }}>
              <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
                <KanbanSquare size={18} color="var(--accent)" />
                <span style={{ fontWeight: 600, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{b.title}</span>
              </div>
              <div className="muted" style={{ fontSize: ".75rem", marginTop: ".5rem" }}>updated {fmtTs(b.updatedAt)}</div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
