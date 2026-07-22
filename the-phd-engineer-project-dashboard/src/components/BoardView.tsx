import { Bot } from "lucide-react";

/*
  Kanban board — READ-ONLY to humans (user directive).
  >>> RULE: the board auto-populates; a person never adds, edits, or drags a card.
  Claude is the ONLY writer, via the REST API / MCP tools (phd_add_card,
  phd_move_card, phd_create_board). Humans "raise" tasks & issues elsewhere (the
  rich-text task/issue form — see ROADMAP.md); the AI then organises them here.
  So this component renders; it never mutates. Do not re-add inputs or drag.
*/

interface Card { id: string; columnId: string; title: string; tags: string[] }
interface Col { id: string; title: string; color: string | null }
interface Data { id: string; title: string; columns: Col[]; cards: Card[] }

export function BoardView({ board }: { board: Data }) {
  const byCol = new Map<string, Card[]>();
  board.columns.forEach((c) => byCol.set(c.id, []));
  board.cards.forEach((c) => { if (!byCol.has(c.columnId)) byCol.set(c.columnId, []); byCol.get(c.columnId)!.push(c); });

  return (
    <div>
      <div className="muted" style={{ display: "flex", alignItems: "center", gap: ".4rem", fontSize: ".78rem", marginBottom: ".75rem" }}>
        <Bot size={14} /> Auto-managed by Claude via the API / MCP — this board is read-only.
      </div>
      <div style={{ display: "flex", gap: "1rem", alignItems: "flex-start", overflowX: "auto", paddingBottom: "1rem" }}>
        {board.columns.map((col) => {
          const cards = byCol.get(col.id) ?? [];
          const accent = col.color || "var(--accent)";
          return (
            <div key={col.id} className="card" style={{ width: 280, flexShrink: 0, padding: ".6rem", background: "var(--surface)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: ".2rem .3rem .5rem", fontWeight: 650 }}>
                <span style={{ width: 8, height: 8, borderRadius: 999, background: accent }} /> {col.title}
                <span className="muted" style={{ fontSize: ".75rem", marginLeft: "auto" }}>{cards.length}</span>
              </div>
              <div style={{ display: "grid", gap: ".4rem", minHeight: 8 }}>
                {cards.map((c) => (
                  <div key={c.id} className="card" style={{ padding: ".55rem .6rem", background: "var(--surface)" }}>
                    <div style={{ fontSize: ".85rem", fontWeight: 550 }}>{c.title}</div>
                    {c.tags?.length > 0 && (
                      <div style={{ display: "flex", gap: ".25rem", flexWrap: "wrap", marginTop: ".3rem" }}>
                        {c.tags.map((t) => <span key={t} className="chip">{t}</span>)}
                      </div>
                    )}
                  </div>
                ))}
                {cards.length === 0 && <div className="muted" style={{ fontSize: ".75rem", padding: ".4rem .3rem" }}>—</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
