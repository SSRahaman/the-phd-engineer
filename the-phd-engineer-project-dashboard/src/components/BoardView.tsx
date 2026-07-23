"use client";
import { useEffect, useState } from "react";
import { Bot, User, X, ArrowRight, MessageSquare, RotateCcw, History, Repeat, FileText, AlignLeft } from "lucide-react";
import { RichEditor } from "./RichEditor";
import { Dropdown } from "./Dropdown";
import { toast } from "./Toaster";
import { fmtTs } from "@/lib/fmt";

/*
  Kanban board — lanes To do → Working on it → Testing → UAT → Done.
  >>> RULE: the board auto-populates and Claude is the ONLY writer of cards and
  moves (phd_add_card / phd_move_card / phd_create_board). A person never adds or
  drags a card — with ONE carve-out: on the UAT lane (column kind="uat") a human
  may leave rich-text feedback and "Request rework", which moves the card back
  and records the reason. That single human write is intentional; everything else
  here renders only. Do not re-add generic inputs or drag.
*/

interface Card { id: string; columnId: string; title: string; body?: string | null; tags: string[]; moveCount?: number }
interface Col { id: string; title: string; color: string | null; kind: string | null }
interface Data { id: string; title: string; columns: Col[]; cards: Card[] }
interface Move { id: string; cardId: string; kind: "move" | "feedback"; fromCol: string | null; toCol: string | null; note: string | null; by: string; createdAt: string }

const who = (by: string) => by === "you"
  ? <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: ".2rem", fontSize: ".68rem" }}><User size={10} /> You</span>
  : <span className="chip" style={{ fontSize: ".64rem" }}><Bot size={10} /> Claude</span>;

export function BoardView({ initial }: { initial: Data }) {
  const [board, setBoard] = useState<Data>(initial);
  const [openId, setOpenId] = useState<string | null>(null);
  const reload = () => fetch(`/api/boards/${board.id}`).then((r) => r.json()).then(setBoard).catch(() => {});

  const byCol = new Map<string, Card[]>();
  board.columns.forEach((c) => byCol.set(c.id, []));
  board.cards.forEach((c) => { if (!byCol.has(c.columnId)) byCol.set(c.columnId, []); byCol.get(c.columnId)!.push(c); });

  const openCard = openId ? board.cards.find((c) => c.id === openId) ?? null : null;
  const openCol = openCard ? board.columns.find((c) => c.id === openCard.columnId) ?? null : null;

  return (
    <div>
      <div className="muted" style={{ display: "flex", alignItems: "center", gap: ".4rem", fontSize: ".78rem", marginBottom: ".75rem", flexWrap: "wrap" }}>
        <Bot size={14} /> Auto-managed by Claude via the API / MCP.
        <span style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", marginLeft: ".2rem" }}>
          <MessageSquare size={13} color="var(--accent)" /> On <strong style={{ color: "var(--fg)" }}>UAT</strong> you can leave feedback &amp; request rework.
        </span>
      </div>
      <div style={{ display: "flex", gap: "1rem", alignItems: "flex-start", overflowX: "auto", paddingBottom: "1rem" }}>
        {board.columns.map((col) => {
          const cards = byCol.get(col.id) ?? [];
          const isUat = col.kind === "uat";
          const accent = col.color || (isUat ? "var(--accent)" : "var(--muted)");
          return (
            <div key={col.id} className="card" style={{ width: 288, flexShrink: 0, padding: ".6rem", background: "var(--surface)", border: isUat ? "1px solid color-mix(in srgb, var(--accent) 40%, var(--line))" : undefined }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: ".2rem .3rem .5rem", fontWeight: 650 }}>
                <span style={{ width: 8, height: 8, borderRadius: 999, background: accent }} /> {col.title}
                {isUat && <MessageSquare size={12} color="var(--accent)" />}
                <span className="muted" style={{ fontSize: ".75rem", marginLeft: "auto" }}>{cards.length}</span>
              </div>
              <div style={{ display: "grid", gap: ".4rem", minHeight: 8 }}>
                {cards.map((c) => (
                  <button key={c.id} className="card phd-drive-card" onClick={() => setOpenId(c.id)}
                    style={{ padding: ".55rem .6rem", background: openId === c.id ? "var(--sunken)" : "var(--surface)", textAlign: "left", cursor: "pointer", width: "100%" }}>
                    <div style={{ fontSize: ".85rem", fontWeight: 550 }}>{c.title}</div>
                    <div style={{ display: "flex", gap: ".3rem", flexWrap: "wrap", marginTop: c.tags?.length || c.moveCount || c.body ? ".35rem" : 0, alignItems: "center" }}>
                      {c.tags?.map((t) => <span key={t} className="chip">{t}</span>)}
                      {c.body && <FileText size={11} className="muted" style={{ opacity: .8 }} />}
                      {!!c.moveCount && c.moveCount > 0 && (
                        <span className="muted" title={`shifted ${c.moveCount}×`} style={{ display: "inline-flex", alignItems: "center", gap: ".2rem", fontSize: ".64rem", marginLeft: "auto" }}>
                          <Repeat size={10} /> {c.moveCount}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
                {cards.length === 0 && <div className="muted" style={{ fontSize: ".75rem", padding: ".4rem .3rem" }}>—</div>}
              </div>
            </div>
          );
        })}
      </div>

      {openCard && openCol && (
        <CardDrawer card={openCard} col={openCol} columns={board.columns} onClose={() => setOpenId(null)} onChanged={reload} />
      )}
    </div>
  );
}

function CardDrawer({ card, col, columns, onClose, onChanged }: { card: Card; col: Col; columns: Col[]; onClose: () => void; onChanged: () => void }) {
  const [moves, setMoves] = useState<Move[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // Default rework target: the "Working on it" lane (else the first non-UAT/Done lane).
  const defaultTarget = columns.find((c) => /working/i.test(c.title))?.id
    ?? columns.find((c) => c.kind !== "uat" && !/done/i.test(c.title))?.id ?? columns[0]?.id ?? "";
  const [target, setTarget] = useState(defaultTarget);
  const isUat = col.kind === "uat";

  const loadHist = () => fetch(`/api/cards/${card.id}/history`).then((r) => r.json()).then((d) => setMoves(d.moves || [])).catch(() => {});
  useEffect(() => { loadHist(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [card.id]);

  const empty = !note.replace(/<[^>]*>/g, "").trim();
  async function submit(rework: boolean) {
    if (empty) { toast("Write some feedback first.", "error"); return; }
    setBusy(true);
    const res = await fetch(`/api/cards/${card.id}/feedback`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ note, rework, toColumnId: rework ? target : undefined }),
    });
    setBusy(false);
    if (res.ok) { setNote(""); toast(rework ? "Rework requested — card moved back." : "Feedback saved.", "success"); loadHist(); onChanged(); }
    else toast((await res.json().catch(() => ({}))).error || "Could not submit.", "error");
  }

  return (
    <>
      <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.28)", zIndex: 40 }} className="phd-fade-in" />
      <div className="phd-fade-in" style={{ position: "fixed", top: 0, right: 0, bottom: 0, width: "min(460px, 94vw)", background: "var(--bg)", borderLeft: "1px solid var(--line)", zIndex: 41, overflowY: "auto", boxShadow: "-8px 0 30px rgba(0,0,0,.16)" }}>
        <div style={{ padding: "1.1rem 1.2rem" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: ".5rem", marginBottom: ".5rem" }}>
            <div style={{ flex: 1 }}>
              <div className="muted" style={{ fontSize: ".7rem", display: "flex", alignItems: "center", gap: ".35rem" }}>
                <span style={{ width: 7, height: 7, borderRadius: 999, background: col.color || "var(--accent)" }} /> {col.title}
                {!!card.moveCount && <span style={{ display: "inline-flex", alignItems: "center", gap: ".2rem", marginLeft: ".2rem" }}><Repeat size={10} /> shifted {card.moveCount}×</span>}
              </div>
              <h2 style={{ fontSize: "1.05rem", fontWeight: 700, marginTop: ".25rem" }}>{card.title}</h2>
            </div>
            <button className="btn btn-ghost" style={{ padding: 4 }} onClick={onClose}><X size={17} className="muted" /></button>
          </div>

          {card.tags?.length > 0 && (
            <div style={{ display: "flex", gap: ".25rem", flexWrap: "wrap", marginBottom: ".7rem" }}>
              {card.tags.map((t) => <span key={t} className="chip">{t}</span>)}
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".82rem", margin: ".2rem 0 .5rem" }}>
            <AlignLeft size={14} className="muted" /> Description
          </div>
          {card.body
            ? <div className="phd-rich" style={{ marginBottom: "1.1rem", fontSize: ".88rem" }} dangerouslySetInnerHTML={{ __html: card.body }} />
            : <p className="muted" style={{ fontSize: ".8rem", marginBottom: "1.1rem" }}>No description yet.</p>}

          {isUat && (
            <div className="card" style={{ padding: ".8rem", marginBottom: "1.1rem", background: "var(--surface)", border: "1px solid color-mix(in srgb, var(--accent) 35%, var(--line))" }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".85rem", marginBottom: ".5rem" }}>
                <MessageSquare size={14} color="var(--accent)" /> Your feedback
              </div>
              <RichEditor value={note} onChange={setNote} placeholder="What did you find in review? Be specific — this reaches Claude." />
              <div style={{ display: "flex", gap: ".4rem", alignItems: "center", marginTop: ".6rem", flexWrap: "wrap" }}>
                <button className="btn" disabled={busy || empty} onClick={() => submit(false)}><MessageSquare size={14} /> Save feedback</button>
                <span style={{ display: "flex", alignItems: "center", gap: ".35rem", marginLeft: "auto" }}>
                  <label className="muted" style={{ fontSize: ".72rem" }}>rework →</label>
                  <Dropdown size="sm" align="right" width={140} ariaLabel="Rework target lane" value={target} onChange={setTarget}
                    options={columns.filter((c) => c.id !== col.id).map((c) => ({ value: c.id, label: c.title }))} />
                  <button className="btn btn-accent" disabled={busy || empty} onClick={() => submit(true)}><RotateCcw size={14} /> Request rework</button>
                </span>
              </div>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".82rem", margin: ".2rem 0 .6rem" }}>
            <History size={14} className="muted" /> History <span className="muted" style={{ fontWeight: 400 }}>({moves.length})</span>
          </div>
          {moves.length === 0 ? <p className="muted" style={{ fontSize: ".78rem" }}>No shifts or feedback yet.</p> : (
            <div style={{ display: "grid", gap: ".55rem" }}>
              {moves.map((m) => (
                <div key={m.id} className="card phd-fade-in" style={{ padding: ".55rem .65rem", background: "var(--surface)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontSize: ".76rem", flexWrap: "wrap" }}>
                    {m.kind === "move" ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", fontWeight: 550 }}>
                        {m.fromCol || "—"} <ArrowRight size={12} className="muted" /> {m.toCol || "—"}
                      </span>
                    ) : (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", fontWeight: 550, color: "var(--accent)" }}>
                        <MessageSquare size={12} /> Feedback
                      </span>
                    )}
                    <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: ".4rem" }}>{who(m.by)}</span>
                  </div>
                  {m.note && <div className="phd-rich" style={{ fontSize: ".82rem", marginTop: ".35rem" }} dangerouslySetInnerHTML={{ __html: m.note }} />}
                  <div className="muted" style={{ fontSize: ".66rem", marginTop: ".3rem" }}>{fmtTs(m.createdAt)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
