"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Bot, User, X, ArrowRight, MessageSquare, RotateCcw, History, Repeat, FileText, AlignLeft, Check, ListTodo, Bug, Plus, Pencil, Search, Lightbulb, Trash2, Package } from "lucide-react";
import { RichEditor } from "./RichEditor";
import { Dropdown } from "./Dropdown";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";
import { useBenchApps } from "./AppScope";
import { fmtTs } from "@/lib/fmt";

/*
  Kanban board — lanes To do → Working on it → Testing → UAT → Done.
  >>> RULE: the board is FULLY the user's now (policy change 2026-07-26) — create cards
  ("Add card" on each lane), edit their title/description/priority, MOVE them between lanes
  (the drawer's Lane picker) and DELETE them. Claude works the same board through the
  API/MCP. Every move — yours or Claude's — lands in the same history, attributed, so a
  card's trail stays complete. The UAT lane keeps its extra affordances: rich-text feedback,
  "Request rework", and Accept (the only route to Done). No drag.

  >>> The board ALSO carries the project's OPEN tasks & bugs, each in its own lane, so the whole
  backlog lives in one place. They start in To do and MOVE like cards (the drawer's Lane picker) —
  a bug being worked on shows in *Working on it*, which is the only way the board can tell the
  truth about what is moving. They remain a display of existing items rather than new cards: their
  text is edited on the project's Tasks & Issues tab, not here.

  >>> ON A FRAPPE BENCH every card names the APP it belongs to (user directive) — a bench holds
  many apps behind this ONE board, so a card without its app leaves you (and Claude, reading the
  board over the API) guessing which `apps/<app>` the work is in. The app shows on the card face,
  is set in the drawer, and narrows the board through the "All apps" picker.

  >>> That picker shows EVERYTHING by default — it does not behave like the AppScopePicker on a
  project's tabs, where "no app" strictly means the bench's own records. The board is a UNION view
  (its whole point is that the backlog lives in one place, mirrored items included), so hiding an
  app's work by default would empty it. This is the same shape as AllWork: a chip naming the owner
  on every entry + an "All …" filter above them.
*/

// >>> `appRef` is required-nullable on purpose: the board page hand-picks the card fields it
// passes down, so an optional field there would silently ship a board whose cards lost their app.
interface Card { id: string; ref?: string | null; columnId: string; appRef: string | null; title: string; body?: string | null; tags: string[]; priority?: string | null; moveCount?: number; createdAt: string; updatedAt: string }

/** "Added …" and, when it has changed since, "Modified …" — every card carries its timeline. */
function CardStamps({ createdAt, updatedAt, style }: { createdAt: string; updatedAt: string; style?: React.CSSProperties }) {
  const modified = updatedAt && updatedAt !== createdAt;
  return (
    <div className="muted" style={{ fontSize: ".62rem", display: "flex", gap: ".5rem", flexWrap: "wrap", ...style }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: ".2rem" }}><Plus size={9} /> {fmtTs(createdAt)}</span>
      {modified && <span style={{ display: "inline-flex", alignItems: "center", gap: ".2rem" }}><Pencil size={9} /> {fmtTs(updatedAt)}</span>}
    </div>
  );
}
interface Col { id: string; title: string; color: string | null; kind: string | null }
// A task/bug/improvement mirrored onto the board. `columnId` is ALREADY resolved by
// lib/boardLanes (never a lane that has been deleted), so it can be compared straight to a lane.
interface WorkItem { id: string; ref: string; kind: "task" | "issue" | "improvement"; title: string; body?: string | null; dirRef?: string | null; appRef: string | null; columnId: string | null; createdAt?: string; updatedAt?: string }
// Each item kind's badge look: bugs are critical (red), improvements are the calm "good idea" green, tasks the accent.
const ITEM_KIND = {
  task: { color: "var(--accent)", label: "task", Icon: ListTodo },
  issue: { color: "var(--danger)", label: "bug", Icon: Bug },
  improvement: { color: "var(--ok)", label: "improvement", Icon: Lightbulb },
} as const;
interface Data { id: string; title: string; projectId: string | null; columns: Col[]; cards: Card[]; items?: WorkItem[] }
interface Move { id: string; cardId: string; kind: "move" | "feedback" | "create" | "edit"; fromCol: string | null; toCol: string | null; note: string | null; by: string; createdAt: string }

/** A short, copyable id chip — every card (its #card ref) and every item (#task/#bug) shows one. */
const IdChip = ({ id }: { id: string }) => (
  <span className="muted" title={id} style={{ fontFamily: "ui-monospace, monospace", fontSize: ".66rem", opacity: .85 }}>#{id}</span>
);

/*
  Filter sentinel for "nobody filed this under an app yet" — how you FIND what was missed and
  fix it (user directive: if Claude forgets the app, the person assigns it themselves, in the
  card's drawer). It can never collide with a real app: app names are format-checked
  `^[a-z][a-z0-9_]*$` on write, so they can't start with a bracket.
*/
const NO_APP = "(none)";

/*
  What this piece of work belongs to. On a Frappe bench that is the APP — the label that says which
  `apps/<app>` to open. Everywhere else it is the PROJECT's own name (user directive: "for other
  project type tag for that project name"), so a card always answers "which codebase is this?" —
  the same shape AllWork uses to stamp each item with its project.

  >>> On a bench, a card with no app deliberately shows NOTHING rather than falling back to the
  project name: an empty slot is the signal that it still needs filing.
*/
const OwnerChip = ({ app, project }: { app?: string | null; project?: string | null }) => {
  if (app) return (
    <span className="chip" title={`Belongs to the ${app} app`} style={{ fontSize: ".64rem", padding: ".05rem .4rem" }}>
      <Package size={9} /> {app}
    </span>
  );
  return project ? <span className="chip" title={`Belongs to ${project}`} style={{ fontSize: ".64rem", padding: ".05rem .4rem" }}>{project}</span> : null;
};

/** Priority → colour (high = danger, medium = warn, low = accent). */
const PRIO_COLOR: Record<string, string> = { high: "var(--danger)", medium: "var(--warn)", low: "var(--accent)" };
const PrioBadge = ({ priority }: { priority?: string | null }) =>
  priority && PRIO_COLOR[priority] ? (
    <span className="chip" style={{ background: `color-mix(in srgb, ${PRIO_COLOR[priority]} 16%, transparent)`, color: PRIO_COLOR[priority], fontSize: ".6rem", padding: ".05rem .35rem", fontWeight: 650, textTransform: "uppercase", letterSpacing: ".03em" }}>{priority}</span>
  ) : null;

/*
  The at-a-glance work record: the lane journey a card took, how many moves, and the most
  recent note (usually the "what was done" the AI wrote for UAT) — so a worked card reads
  as a summary without expanding the full trail below or opening the project log.
*/
function WorkSummary({ moves }: { moves: Move[] }) {
  const mv = moves.filter((m) => m.kind === "move");
  if (!mv.length) return null;
  const lanes: string[] = [];
  [...mv].reverse().forEach((m) => {
    if (m.fromCol && !lanes.length) lanes.push(m.fromCol);
    if (m.toCol && lanes[lanes.length - 1] !== m.toCol) lanes.push(m.toCol);
  });
  const latest = moves.find((m) => m.note);
  return (
    <div className="card" style={{ padding: ".6rem .75rem", marginBottom: ".8rem", background: "var(--surface)", borderLeft: "3px solid var(--accent)" }}>
      <div style={{ fontWeight: 650, fontSize: ".76rem", marginBottom: ".35rem", display: "flex", alignItems: "center", gap: ".35rem" }}>
        <FileText size={12} className="muted" /> Work summary
      </div>
      <div className="muted" style={{ fontSize: ".73rem", display: "flex", alignItems: "center", gap: ".2rem", flexWrap: "wrap" }}>
        {lanes.map((l, i) => <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: ".2rem" }}>{i > 0 && <ArrowRight size={10} />}{l}</span>)}
        <span style={{ marginLeft: ".2rem", fontWeight: 600 }}>· {mv.length} move{mv.length === 1 ? "" : "s"}</span>
      </div>
      {latest?.note && <div className="phd-rich" style={{ fontSize: ".78rem", marginTop: ".4rem" }} dangerouslySetInnerHTML={{ __html: latest.note }} />}
    </div>
  );
}

/**
 * Add a card to a lane by hand (the human carve-out for card CREATION — attributed "you").
 * `app` is the board's current app filter: a card added while one app is shown belongs to it,
 * the same way a note or a task inherits the scope it was created under.
 */
function AddCard({ columnId, app, onAdded }: { columnId: string; app: string; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  async function add() {
    if (!title.trim()) return;
    setBusy(true);
    const res = await fetch("/api/cards", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ columnId, title: title.trim(), app: app || undefined }) });
    setBusy(false);
    if (res.ok) { setTitle(""); setOpen(false); onAdded(); toast(app ? `Card added to ${app}.` : "Card added.", "success"); }
    else toast((await res.json().catch(() => ({}))).error || "Couldn't add the card.", "error");
  }
  if (!open) return (
    <button className="btn btn-ghost" style={{ width: "100%", justifyContent: "flex-start", fontSize: ".78rem", color: "var(--muted)", marginTop: ".3rem" }} onClick={() => setOpen(true)}>
      <Plus size={13} /> Add card
    </button>
  );
  return (
    <div className="phd-fade-in" style={{ marginTop: ".3rem", display: "grid", gap: ".35rem" }}>
      <input className="input" autoFocus placeholder="Card title…" value={title} style={{ fontSize: ".82rem" }}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") add(); if (e.key === "Escape") { setOpen(false); setTitle(""); } }} />
      <div style={{ display: "flex", gap: ".3rem" }}>
        <button className="btn btn-accent" style={{ padding: ".25rem .6rem", fontSize: ".76rem" }} disabled={busy || !title.trim()} onClick={add}><Plus size={13} /> Add</button>
        <button className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".76rem" }} onClick={() => { setOpen(false); setTitle(""); }}>Cancel</button>
      </div>
    </div>
  );
}

const who = (by: string) => by === "you"
  ? <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: ".2rem", fontSize: ".68rem" }}><User size={10} /> You</span>
  : <span className="chip" style={{ fontSize: ".64rem" }}><Bot size={10} /> Claude</span>;

export function BoardView({ initial, items = [], projectName = null, isBench = false }: { initial: Data; items?: WorkItem[]; projectName?: string | null; isBench?: boolean }) {
  const [board, setBoard] = useState<Data>(initial);
  const [openId, setOpenId] = useState<string | null>(null);
  const [openItemId, setOpenItemId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // Frappe bench: which app's work is on screen. "" = all of them (see the header comment).
  const apps = useBenchApps(board.projectId);
  const [app, setApp] = useState("");
  /*
    Off a Frappe bench there are no apps to choose between, so the project itself is the owner.
    >>> It reads `isBench` (resolved on the SERVER, from disk) and NOT `apps.length`, because the
    app list arrives from a fetch: deriving it from an empty list painted every card on a bench
    with the project's name for a moment, then swapped them for app chips — a visible lie on load.
  */
  const ownerProject = isBench ? null : projectName;
  const reload = () => fetch(`/api/boards/${board.id}`).then((r) => r.json()).then(setBoard).catch(() => {});

  // Search filters cards and the To-do task/bug items across every column, matching on
  // title, tags, the app AND the id/ref — so "card1", "task14", "yoddha", a partial id, or a
  // "#"-prefixed ref all find it (the leading # is stripped so "#card1" matches "card1").
  const q = query.trim().toLowerCase().replace(/^#/, "");
  const inApp = (a?: string | null) => !app || (app === NO_APP ? !a : a === app);
  const matchCard = (c: Card) => inApp(c.appRef) && (!q || c.title.toLowerCase().includes(q) || (c.tags ?? []).some((t) => t.toLowerCase().includes(q)) || (c.appRef ?? "").toLowerCase().includes(q) || (c.ref ?? "").toLowerCase().includes(q) || c.id.toLowerCase().includes(q));
  const matchItem = (it: WorkItem) => inApp(it.appRef) && (!q || it.title.toLowerCase().includes(q) || (it.appRef ?? "").toLowerCase().includes(q) || it.ref.toLowerCase().includes(q) || it.id.toLowerCase().includes(q));
  // Prefer the board's own items (refreshed on every reload) over the initial server prop, so
  // raising, closing or moving one updates the lane without a full page reload.
  const shownItems = (board.items ?? items).filter(matchItem);

  const byCol = new Map<string, Card[]>();
  board.columns.forEach((c) => byCol.set(c.id, []));
  board.cards.filter(matchCard).forEach((c) => { if (!byCol.has(c.columnId)) byCol.set(c.columnId, []); byCol.get(c.columnId)!.push(c); });

  const openCard = openId ? board.cards.find((c) => c.id === openId) ?? null : null;
  const openCol = openCard ? board.columns.find((c) => c.id === openCard.columnId) ?? null : null;
  const openItem = openItemId ? (board.items ?? items).find((i) => i.id === openItemId) ?? null : null;

  return (
    <div>
      <div className="muted" style={{ display: "flex", alignItems: "center", gap: ".4rem", fontSize: ".78rem", marginBottom: ".75rem", flexWrap: "wrap" }}>
        <Bot size={14} /> Yours to manage — Claude works this board too, via the API / MCP.
        <span style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", marginLeft: ".2rem" }}>
          <MessageSquare size={13} color="var(--accent)" /> On <strong style={{ color: "var(--fg)" }}>UAT</strong> you can leave feedback &amp; request rework.
        </span>
        <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: ".35rem" }}>
          {/* Frappe bench only: narrow the whole board to one app. Renders nothing elsewhere. */}
          {apps.length > 0 && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: ".3rem" }} title="Show one app's work">
              <Package size={13} className="muted" />
              <Dropdown value={app} onChange={setApp} size="sm" width={168}
                options={[{ value: "", label: "All apps" }, ...apps.map((a) => ({ value: a, label: a })), { value: NO_APP, label: "Not filed under an app" }]} />
            </span>
          )}
          <Search size={13} className="muted" />
          <input className="input" placeholder="Search cards, tasks, bugs…" value={query} onChange={(e) => setQuery(e.target.value)}
            style={{ fontSize: ".78rem", padding: ".3rem .55rem", width: 210 }} />
          {q && <button className="btn btn-ghost" style={{ padding: ".2rem .4rem" }} title="Clear" onClick={() => setQuery("")}><X size={13} /></button>}
        </span>
      </div>
      <div style={{ display: "flex", gap: "1rem", alignItems: "flex-start", overflowX: "auto", paddingBottom: "1rem" }}>
        {board.columns.map((col) => {
          const cards = byCol.get(col.id) ?? [];
          const isUat = col.kind === "uat";
          // Each mirrored task/bug shows in the lane it is IN — its `columnId` arrives already
          // resolved, so a lane that was deleted has landed back in the backlog before this point.
          const laneItems = shownItems.filter((it) => it.columnId === col.id);
          const accent = col.color || (isUat ? "var(--accent)" : "var(--muted)");
          return (
            <div key={col.id} className="card" style={{ width: 288, flexShrink: 0, padding: ".6rem", background: "var(--surface)", border: isUat ? "1px solid color-mix(in srgb, var(--accent) 40%, var(--line))" : undefined }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: ".2rem .3rem .5rem", fontWeight: 650 }}>
                <span style={{ width: 8, height: 8, borderRadius: 999, background: accent }} /> {col.title}
                {isUat && <MessageSquare size={12} color="var(--accent)" />}
                <span className="muted" style={{ fontSize: ".75rem", marginLeft: "auto" }}>{cards.length + laneItems.length}</span>
              </div>
              <div style={{ display: "grid", gap: ".4rem", minHeight: 8 }}>
                {cards.map((c) => (
                  <button key={c.id} className="card phd-drive-card" onClick={() => setOpenId(c.id)}
                    style={{ padding: ".55rem .6rem", background: openId === c.id ? "var(--sunken)" : "var(--surface)", textAlign: "left", cursor: "pointer", width: "100%" }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: ".4rem" }}>
                      <div style={{ fontSize: ".85rem", fontWeight: 550, flex: 1, minWidth: 0 }}>{c.title}</div>
                      <PrioBadge priority={c.priority} />
                      <IdChip id={c.ref || c.id.slice(0, 8)} />
                    </div>
                    <div style={{ display: "flex", gap: ".3rem", flexWrap: "wrap", marginTop: c.appRef || ownerProject || c.tags?.length || c.moveCount || c.body ? ".35rem" : 0, alignItems: "center" }}>
                      <OwnerChip app={c.appRef} project={ownerProject} />
                      {c.tags?.map((t) => <span key={t} className="chip">{t}</span>)}
                      {c.body && <FileText size={11} className="muted" style={{ opacity: .8 }} />}
                      {!!c.moveCount && c.moveCount > 0 && (
                        <span className="muted" title={`shifted ${c.moveCount}×`} style={{ display: "inline-flex", alignItems: "center", gap: ".2rem", fontSize: ".64rem", marginLeft: "auto" }}>
                          <Repeat size={10} /> {c.moveCount}
                        </span>
                      )}
                    </div>
                    <CardStamps createdAt={c.createdAt} updatedAt={c.updatedAt} style={{ marginTop: ".4rem" }} />
                  </button>
                ))}
                {/* Open tasks & bugs from this project, badged by kind. Clicking opens the item's
                    description in a drawer — NOT a navigation. (Was a <Link> to the project, which
                    on the cross-project board resolved to "#" and read as a jump home.) */}
                {laneItems.map((it) => {
                  // A BUG reads as critical (red + a breathing halo); an improvement is the calm
                  // green "good idea"; a task the accent.
                  const isBug = it.kind === "issue";
                  const meta = ITEM_KIND[it.kind] ?? ITEM_KIND.task;
                  const tint = meta.color;
                  return (
                    <button key={it.id} onClick={() => setOpenItemId(it.id)}
                      className={`card phd-drive-card${isBug ? " phd-critical" : ""}`}
                      title={isBug ? `Bug #${it.ref} — critical, treat with care. Click to read it.` : `${meta.label} #${it.ref} — click to read it`}
                      style={{
                        padding: ".55rem .6rem", display: "block", textAlign: "left", width: "100%", cursor: "pointer",
                        background: isBug ? "color-mix(in srgb, var(--danger) 8%, var(--surface))" : "var(--surface)",
                        border: isBug ? "1px solid color-mix(in srgb, var(--danger) 55%, var(--line))" : "1px solid var(--line)",
                        borderLeft: `3px solid ${tint}`,
                      }}>
                      <div style={{ display: "flex", alignItems: "center", gap: ".35rem" }}>
                        <span className="chip" style={{ background: `color-mix(in srgb, ${tint} ${isBug ? 20 : 16}%, transparent)`, color: tint, fontWeight: isBug ? 650 : undefined, display: "inline-flex", alignItems: "center", gap: ".2rem" }}>
                          <meta.Icon size={10} /> {meta.label}
                        </span>
                        <IdChip id={it.ref} />
                        <OwnerChip app={it.appRef} project={ownerProject} />
                        {it.body && <FileText size={11} className="muted" style={{ opacity: .8 }} />}
                        {isBug && <span style={{ marginLeft: "auto", fontSize: ".62rem", fontWeight: 700, color: "var(--danger)", letterSpacing: ".04em" }}>CRITICAL</span>}
                      </div>
                      <div style={{ fontSize: ".82rem", fontWeight: isBug ? 600 : 500, marginTop: ".25rem", color: "var(--ink)" }}>{it.title}</div>
                      {it.createdAt && <CardStamps createdAt={it.createdAt} updatedAt={it.updatedAt ?? it.createdAt} style={{ marginTop: ".4rem" }} />}
                    </button>
                  );
                })}
                {cards.length + laneItems.length === 0 && <div className="muted" style={{ fontSize: ".75rem", padding: ".4rem .3rem" }}>—</div>}
                <AddCard columnId={col.id} app={app === NO_APP ? "" : app} onAdded={reload} />
              </div>
            </div>
          );
        })}
      </div>

      {openItem && (
        <ItemDrawer item={openItem} col={board.columns.find((c) => c.id === openItem.columnId) ?? null} columns={board.columns} projectId={board.projectId} apps={apps} onClose={() => setOpenItemId(null)} onChanged={reload} />
      )}
      {openCard && openCol && (
        <CardDrawer card={openCard} col={openCol} columns={board.columns} apps={apps} onClose={() => setOpenId(null)} onChanged={reload} />
      )}
    </div>
  );
}

/*
  The read view for a task/bug/improvement mirrored onto the board. It shows the item's rich-text
  DESCRIPTION — the whole point of the original fix: clicking one used to navigate (or, on the
  cross-project board, jump to "#"). Same side-panel shape as CardDrawer for consistency; the body
  is rendered the way the Items tab renders it (sanitized HTML, verbatim).

  >>> It stays read-only for the item's CONTENT (that belongs to the project's Tasks & Issues tab,
  reachable from the footer link) with exactly two carve-outs — its **lane** and its **app**.
  Neither is content: they are where the work SITS and what it BELONGS to, and both are what you
  notice is wrong while looking at the board. Making you navigate away to fix them is what kept the
  board out of date.
*/
function ItemDrawer({ item, col, columns, projectId, apps, onClose, onChanged }: { item: WorkItem; col: Col | null; columns: Col[]; projectId: string | null; apps: string[]; onClose: () => void; onChanged: () => void }) {
  const meta = ITEM_KIND[item.kind] ?? ITEM_KIND.task;
  const isBug = item.kind === "issue";
  /** Move this task/bug to another lane — the same gesture a card has, recorded in the log. */
  async function moveTo(toColumnId: string) {
    if (!toColumnId || toColumnId === item.columnId) return;
    const to = columns.find((c) => c.id === toColumnId);
    const res = await fetch(`/api/items/${item.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ toColumnId }) });
    if (res.ok) { toast(`Moved to ${to?.title ?? "the lane"}.`, "success"); onChanged(); }
    else toast((await res.json().catch(() => ({}))).error || "Could not move it.", "error");
  }
  /*
    >>> The APP is the one thing this read-only panel lets you change (user directive: "in todo bug
    cards and task cards the tag app option not apearing"). It isn't the item's content — it is
    where the item is FILED, and filing is exactly what you notice is wrong while looking at the
    board. Everything else about an item still belongs to the project's Tasks & issues tab.
  */
  async function setApp(app: string) {
    const res = await fetch(`/api/items/${item.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ app }) });
    if (res.ok) { toast(app ? `Filed under ${app}.` : "App cleared — the bench itself.", "success"); onChanged(); }
    else toast((await res.json().catch(() => ({}))).error || "Couldn't set the app.", "error");
  }
  return (
    <>
      <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.28)", zIndex: 40 }} className="phd-fade-in" />
      <div className="phd-fade-in" style={{ position: "fixed", top: 0, right: 0, bottom: 0, width: "min(460px, 94vw)", background: "var(--bg)", borderLeft: "1px solid var(--line)", zIndex: 41, overflowY: "auto", boxShadow: "-8px 0 30px rgba(0,0,0,.16)" }}>
        <div style={{ padding: "1.1rem 1.2rem" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: ".5rem", marginBottom: ".5rem" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              {col && (
                <div className="muted" style={{ fontSize: ".7rem", display: "flex", alignItems: "center", gap: ".35rem", marginBottom: ".2rem" }}>
                  <span style={{ width: 7, height: 7, borderRadius: 999, background: col.color || "var(--accent)" }} /> {col.title}
                </div>
              )}
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem", flexWrap: "wrap" }}>
                <span className="chip" style={{ background: `color-mix(in srgb, ${meta.color} 16%, transparent)`, color: meta.color, display: "inline-flex", alignItems: "center", gap: ".2rem" }}>
                  <meta.Icon size={11} /> {meta.label}
                </span>
                <IdChip id={item.ref} />
                <OwnerChip app={item.appRef} project={null} />
                {isBug && <span style={{ fontSize: ".62rem", fontWeight: 700, color: "var(--danger)", letterSpacing: ".04em" }}>CRITICAL</span>}
                {item.dirRef && <span className="chip muted" style={{ fontSize: ".62rem" }} title="Where it lives">{item.dirRef}</span>}
              </div>
              <h2 style={{ fontSize: "1.05rem", fontWeight: 700, marginTop: ".35rem" }}>{item.title}</h2>
              {item.createdAt && <CardStamps createdAt={item.createdAt} updatedAt={item.updatedAt ?? item.createdAt} style={{ marginTop: ".3rem" }} />}
            </div>
            <button className="btn btn-ghost" style={{ padding: 4 }} onClick={onClose}><X size={17} className="muted" /></button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: ".5rem", margin: ".7rem 0 .2rem", flexWrap: "wrap" }}>
            <span className="muted" style={{ fontSize: ".78rem", minWidth: 54 }}>Lane</span>
            <Dropdown value={item.columnId ?? ""} onChange={moveTo} size="sm" width={150}
              options={columns.map((c) => ({ value: c.id, label: c.title }))} />
            <span className="muted" style={{ fontSize: ".72rem" }}>Move it as you would a card — the board should show what is actually moving.</span>
          </div>
          {apps.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: ".5rem", margin: ".7rem 0 .2rem", flexWrap: "wrap" }}>
              <span className="muted" style={{ fontSize: ".78rem", minWidth: 54 }}>App</span>
              <Dropdown value={item.appRef || ""} onChange={setApp} size="sm" width={150}
                options={[
                  { value: "", label: "the bench itself" },
                  ...apps.map((a) => ({ value: a, label: a })),
                  ...(item.appRef && !apps.includes(item.appRef) ? [{ value: item.appRef, label: `${item.appRef} (not in this bench)` }] : []),
                ]} />
              <span className="muted" style={{ fontSize: ".72rem" }}>
                {item.appRef ? <>Work happens in <strong>apps/{item.appRef}</strong>.</> : <>Not filed under an app — pick the one this work is in.</>}
              </span>
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".82rem", margin: ".4rem 0 .5rem" }}>
            <AlignLeft size={14} className="muted" /> Description
          </div>
          {item.body
            ? <div className="phd-rich" style={{ fontSize: ".88rem", marginBottom: "1.1rem" }} dangerouslySetInnerHTML={{ __html: item.body }} />
            : <p className="muted" style={{ fontSize: ".8rem", marginBottom: "1.1rem" }}>No description on this {meta.label}.</p>}

          {projectId && (
            <Link href={`/projects/${projectId}`} className="btn btn-ghost" style={{ fontSize: ".78rem" }}>
              Open in project <ArrowRight size={13} />
            </Link>
          )}
        </div>
      </div>
    </>
  );
}

function CardDrawer({ card, col, columns, apps, onClose, onChanged }: { card: Card; col: Col; columns: Col[]; apps: string[]; onClose: () => void; onChanged: () => void }) {
  const [moves, setMoves] = useState<Move[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // A card's description is editable by hand (title-only cards can gain detail).
  const [editDesc, setEditDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  async function saveDesc() {
    setBusy(true);
    const res = await fetch(`/api/cards/${card.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: descDraft }) });
    setBusy(false);
    if (res.ok) { setEditDesc(false); toast("Description saved.", "success"); onChanged(); }
    else toast((await res.json().catch(() => ({}))).error || "Couldn't save the description.", "error");
  }
  async function setPriority(priority: string) {
    const res = await fetch(`/api/cards/${card.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ priority }) });
    if (res.ok) { toast(priority ? `Priority set to ${priority}.` : "Priority cleared.", "success"); onChanged(); }
    else toast("Couldn't set the priority.", "error");
  }
  /**
   * Which app of the bench this card's work belongs to. It rides with the card everywhere —
   * the board, the API, and the briefing Claude gets when it claims the card — so filing it
   * correctly is what stops the wrong app being opened.
   */
  async function setApp(app: string) {
    const res = await fetch(`/api/cards/${card.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ app }) });
    if (res.ok) { toast(app ? `Filed under ${app}.` : "App cleared — the bench itself.", "success"); loadHist(); onChanged(); }
    else toast((await res.json().catch(() => ({}))).error || "Couldn't set the app.", "error");
  }
  /** Move this card to another lane — the user's own move, recorded in the same history. */
  async function moveTo(toColumnId: string) {
    if (!toColumnId || toColumnId === col.id) return;
    const to = columns.find((c) => c.id === toColumnId);
    setBusy(true);
    const res = await fetch(`/api/cards/${card.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ toColumnId, toPosition: 0, note: `Moved to ${to?.title ?? "another lane"}.` }),
    });
    setBusy(false);
    if (res.ok) { toast(`Moved to ${to?.title ?? "the lane"}.`, "success"); loadHist(); onChanged(); }
    else toast("Could not move the card.", "error");
  }
  /** Delete this card outright (with its history) — permanent, so it confirms first. */
  async function deleteCard() {
    setBusy(true);
    const res = await fetch(`/api/cards/${card.id}`, { method: "DELETE" });
    setBusy(false);
    if (res.ok) { toast("Card deleted.", "success"); onChanged(); onClose(); }
    else toast("Could not delete the card.", "error");
  }
  // Rework always returns to the lane where work happens — "Working on it", else the
  // first lane that is neither UAT nor Done. There is no choice to make here.
  const reworkLane = columns.find((c) => /working/i.test(c.title))
    ?? columns.find((c) => c.kind !== "uat" && !/done/i.test(c.title)) ?? columns[0];
  const target = reworkLane?.id ?? "";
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

  /*
    ACCEPT — the other half of the UAT decision.

    >>> WHY it exists: UAT offered "save feedback" and "request rework" but no way to say
    YES, so a card could never leave the lane and Done was unreachable — the reviewer
    could only ever reject. Accepting is the human's call alone (Claude is barred from
    moving anything to Done), so it belongs here and nowhere else.

    It moves the card with the ordinary PATCH used everywhere else rather than a bespoke
    endpoint, so the move lands in the same history with the same shape. A note is
    optional — approval shouldn't be gated behind writing an essay — but if the reviewer
    typed one it is carried along.
  */
  const doneCol = columns.find((c) => /done|complete|shipped/i.test(c.title) && c.kind !== "uat");
  const isDone = !!doneCol && col.id === doneCol.id;

  /*
    REOPEN — finished work is not a dead end.

    >>> WHY: Done was terminal, so continuing a shipped feature meant raising a NEW card,
    which orphans everything already learned — the history, the feedback, the reasoning
    behind the original fix. Reopening keeps all of that attached and records WHY it came
    back, so the card tells the whole story of the feature rather than one instalment.

    Uses the same card PATCH as every other move, so the return trip lands in the same
    history with the same shape.

    >>> RULE: the remark is RICH TEXT written in the drawer, never a native prompt.
    Reopening is where the most valuable note on a card gets written — what's being taken
    further, and why now — so it needs the same editor as UAT feedback: lists, links,
    emphasis, pasted screenshots. `window.prompt` gave a single unformatted line, couldn't
    be reviewed before sending, and is the one control this app never uses.

    >>> RULE: do NOT close the drawer afterwards. The reopen entry is the first line of
    the card's next chapter — the person needs to see it join the history they just read,
    which is the whole reason the card was kept instead of a new one being raised.
  */
  const backLane = columns.find((c) => /to ?do|backlog/i.test(c.title)) ?? reworkLane;
  const [reopening, setReopening] = useState(false);
  const [why, setWhy] = useState("");
  const whyEmpty = !why.replace(/<[^>]*>/g, "").trim();
  async function reopen() {
    if (!backLane) { toast("No lane to reopen into.", "error"); return; }
    if (whyEmpty) { toast("Say what's being taken further first.", "error"); return; }
    setBusy(true);
    const res = await fetch(`/api/cards/${card.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ toColumnId: backLane.id, note: `<p><strong>Reopened</strong> — taking this further:</p>${why}` }),
    });
    setBusy(false);
    if (res.ok) { setWhy(""); setReopening(false); toast(`Reopened into ${backLane.title}.`, "success"); loadHist(); onChanged(); }
    else toast((await res.json().catch(() => ({}))).error || "Could not reopen.", "error");
  }
  async function accept() {
    if (!doneCol) { toast("No “Done” lane on this board to accept into.", "error"); return; }
    setBusy(true);
    const res = await fetch(`/api/cards/${card.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ toColumnId: doneCol.id, note: note.trim() || "Accepted in UAT." }),
    });
    setBusy(false);
    if (res.ok) { setNote(""); toast(`Accepted — moved to ${doneCol.title}.`, "success"); loadHist(); onChanged(); onClose(); }
    else toast((await res.json().catch(() => ({}))).error || "Could not accept.", "error");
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
              <CardStamps createdAt={card.createdAt} updatedAt={card.updatedAt} style={{ marginTop: ".3rem" }} />
            </div>
            <button className="btn btn-ghost" style={{ padding: 4 }} onClick={onClose}><X size={17} className="muted" /></button>
          </div>

          {(card.appRef || card.tags?.length > 0) && (
            <div style={{ display: "flex", gap: ".25rem", flexWrap: "wrap", marginBottom: ".7rem" }}>
              <OwnerChip app={card.appRef} project={null} />
              {card.tags?.map((t) => <span key={t} className="chip">{t}</span>)}
            </div>
          )}
          {/* The most recent remark (UAT feedback / rework reason), shown up-front — a reviewer's
              note used to live only in the Work record below, so on reopening a card the reason it
              came back wasn't visible without scrolling. This surfaces it right at the top. */}
          {(() => {
            const latest = moves.find((m) => m.note && m.note.replace(/<[^>]*>/g, "").trim());
            return latest ? (
              <div className="card" style={{ padding: ".6rem .75rem", marginBottom: ".9rem", background: "var(--surface)", borderLeft: "3px solid var(--accent)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: ".35rem", fontSize: ".72rem", fontWeight: 650, marginBottom: ".3rem" }}>
                  <MessageSquare size={12} color="var(--accent)" /> Latest remark
                  <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: ".4rem", fontWeight: 400 }}>{who(latest.by)}<span className="muted">{fmtTs(latest.createdAt)}</span></span>
                </div>
                <div className="phd-rich" style={{ fontSize: ".84rem", maxHeight: 150, overflowY: "auto", overscrollBehavior: "contain" }} dangerouslySetInnerHTML={{ __html: latest.note! }} />
              </div>
            ) : null;
          })()}
          <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".6rem" }}>
            <span className="muted" style={{ fontSize: ".78rem", minWidth: 54 }}>Priority</span>
            <Dropdown value={card.priority || ""} onChange={setPriority} size="sm" width={132}
              options={[{ value: "", label: "None" }, { value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }]} />
            <PrioBadge priority={card.priority} />
          </div>
          {/* Frappe bench only — the app this card's work is in. Same option vocabulary as the
              app picker on a project's tabs: "" is the bench itself, never an app.
              >>> YOURS to set, not only Claude's (user directive): when Claude files a card under
              the wrong app — or under none — you fix it here, and the change joins the card's
              history like any other edit. A stale app (one no longer in the bench) stays in the
              list, so opening this panel can never silently clear it. */}
          {apps.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".6rem", flexWrap: "wrap" }}>
              <span className="muted" style={{ fontSize: ".78rem", minWidth: 54 }}>App</span>
              <Dropdown value={card.appRef || ""} onChange={setApp} size="sm" width={150}
                options={[
                  { value: "", label: "the bench itself" },
                  ...apps.map((a) => ({ value: a, label: a })),
                  ...(card.appRef && !apps.includes(card.appRef) ? [{ value: card.appRef, label: `${card.appRef} (not in this bench)` }] : []),
                ]} />
              <span className="muted" style={{ fontSize: ".72rem" }}>
                {card.appRef ? <>Work happens in <strong>apps/{card.appRef}</strong>.</> : <>Not filed under an app — pick the one this work is in.</>}
              </span>
            </div>
          )}
          {/* Move + delete are the USER'S now too (full permission). Moves still land in the same
              history as Claude's, attributed to you, so the card's trail stays complete. */}
          <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".9rem", flexWrap: "wrap" }}>
            <span className="muted" style={{ fontSize: ".78rem", minWidth: 54 }}>Lane</span>
            <Dropdown value={col.id} onChange={moveTo} size="sm" width={150}
              options={columns.map((c) => ({ value: c.id, label: c.title }))} />
            <ConfirmButton className="btn btn-ghost" style={{ marginLeft: "auto", padding: ".2rem .5rem", fontSize: ".74rem", color: "var(--danger)" }}
              question="Delete this card? Its history goes with it and this can't be undone."
              confirmLabel="Delete" onConfirm={deleteCard}>
              <Trash2 size={13} /> Delete card
            </ConfirmButton>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".82rem", margin: ".2rem 0 .5rem" }}>
            <AlignLeft size={14} className="muted" /> Description
            {!editDesc && <button className="btn btn-ghost" style={{ padding: ".15rem .45rem", fontSize: ".72rem", marginLeft: "auto" }} onClick={() => { setDescDraft(card.body || ""); setEditDesc(true); }}><Pencil size={12} /> {card.body ? "Edit" : "Add"}</button>}
          </div>
          {editDesc ? (
            <div style={{ marginBottom: "1.1rem" }}>
              <RichEditor value={descDraft} onChange={setDescDraft} placeholder="Describe this card — what, why, and how you'll know it's done…" />
              <div style={{ display: "flex", gap: ".4rem", marginTop: ".5rem" }}>
                <button className="btn btn-accent" disabled={busy} onClick={saveDesc}><Check size={14} /> Save</button>
                <button className="btn btn-ghost" disabled={busy} onClick={() => setEditDesc(false)}>Cancel</button>
              </div>
            </div>
          ) : card.body
            ? <div className="phd-rich" style={{ marginBottom: "1.1rem", fontSize: ".88rem" }} dangerouslySetInnerHTML={{ __html: card.body }} />
            : <p className="muted" style={{ fontSize: ".8rem", marginBottom: "1.1rem" }}>No description yet.</p>}

          {/* Completed work can be taken further — its history comes with it. */}
          {isDone && (
            <div className="card" style={{ padding: ".8rem", marginBottom: "1.1rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".7rem", flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                  <div style={{ fontWeight: 650, fontSize: ".85rem" }}>Completed</div>
                  <div className="muted" style={{ fontSize: ".75rem" }}>Taking it further? Reopen it — the whole history stays on this card.</div>
                </div>
                {!reopening && <button className="btn" disabled={busy} onClick={() => setReopening(true)}><RotateCcw size={14} /> Reopen</button>}
              </div>
              {reopening && (
                <div className="phd-fade-in" style={{ marginTop: ".7rem", paddingTop: ".7rem", borderTop: "1px solid var(--line)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".82rem", marginBottom: ".5rem" }}>
                    <RotateCcw size={13} color="var(--accent)" /> What&apos;s being taken further?
                  </div>
                  <RichEditor value={why} onChange={setWhy} placeholder="What's changing, and why now? This becomes the first entry of the card's next round — the next person reads it before anything else." />
                  <div style={{ display: "flex", gap: ".4rem", alignItems: "center", marginTop: ".6rem", flexWrap: "wrap" }}>
                    <button className="btn btn-accent" disabled={busy || whyEmpty || !backLane} onClick={reopen}
                      title={backLane ? `Reopen into ${backLane.title}` : "This board has no lane to reopen into"}>
                      <RotateCcw size={14} /> Reopen into {backLane?.title ?? "the work lane"}
                    </button>
                    <button className="btn btn-ghost" disabled={busy} onClick={() => { setReopening(false); setWhy(""); }}>Cancel</button>
                    <span className="muted" style={{ fontSize: ".72rem" }}>Kept on this card, above its existing history.</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {isUat && (
            <div className="card" style={{ padding: ".8rem", marginBottom: "1.1rem", background: "var(--surface)", border: "1px solid color-mix(in srgb, var(--accent) 35%, var(--line))" }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".85rem", marginBottom: ".5rem" }}>
                <MessageSquare size={14} color="var(--accent)" /> Your feedback
              </div>
              <RichEditor value={note} onChange={setNote} placeholder="What did you find in review? Be specific — this reaches Claude." />
              {/* Accept is the PRIMARY action — it's the expected outcome of a review, and
                  the only place a card can reach Done. A note is optional here. */}
              <div style={{ display: "flex", gap: ".4rem", alignItems: "center", marginTop: ".6rem", flexWrap: "wrap" }}>
                <button className="btn btn-accent" disabled={busy || !doneCol} onClick={accept}
                  title={doneCol ? `Approve this and move it to ${doneCol.title}` : "This board has no Done lane"}>
                  <Check size={14} /> Accept &amp; mark done
                </button>
                <button className="btn" disabled={busy || empty} onClick={() => submit(false)}><MessageSquare size={14} /> Save feedback</button>
              </div>
              {/* Rework always goes back to where the work happens. Offering a lane
                  picker made the reviewer answer a question that has only one sensible
                  answer — their job is to say WHAT'S WRONG, not to route the card. */}
              <div style={{ display: "flex", gap: ".5rem", alignItems: "center", marginTop: ".5rem", paddingTop: ".5rem", borderTop: "1px solid var(--line)", flexWrap: "wrap" }}>
                <span className="muted" style={{ fontSize: ".72rem", marginRight: "auto" }}>
                  Not right yet? Say what&apos;s wrong — it goes back to <strong>{reworkLane?.title ?? "the work lane"}</strong>.
                </span>
                <button className="btn" disabled={busy || empty} onClick={() => submit(true)}><RotateCcw size={14} /> Request rework</button>
              </div>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".82rem", margin: ".2rem 0 .6rem" }}>
            <History size={14} className="muted" /> Work record <span className="muted" style={{ fontWeight: 400 }}>({moves.length})</span>
          </div>
          <WorkSummary moves={moves} />
          {moves.length === 0 ? <p className="muted" style={{ fontSize: ".78rem" }}>No shifts or feedback yet.</p> : (
            <div style={{ display: "grid", gap: ".55rem" }}>
              {moves.map((m) => {
                // A card's whole life shows here — created, edited, shifted, feedback — each timestamped.
                // The remark below is only for move/feedback (a rich note); create has none and an
                // edit's summary IS its header, so it isn't repeated underneath.
                const accent = { display: "inline-flex", alignItems: "center", gap: ".3rem", fontWeight: 550, color: "var(--accent)" } as const;
                const head =
                  m.kind === "move" ? (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", fontWeight: 550 }}>
                      {m.fromCol || "—"} <ArrowRight size={12} className="muted" /> {m.toCol || "—"}
                    </span>
                  ) : m.kind === "create" ? (
                    <span style={accent}><Plus size={12} /> Created{m.toCol ? ` in ${m.toCol}` : ""}</span>
                  ) : m.kind === "edit" ? (
                    <span style={accent}><Pencil size={12} /> {m.note || "Edited"}</span>
                  ) : (
                    <span style={accent}><MessageSquare size={12} /> Feedback</span>
                  );
                const showNote = m.note && (m.kind === "move" || m.kind === "feedback");
                return (
                  <div key={m.id} className="card phd-fade-in" style={{ padding: ".55rem .65rem", background: "var(--surface)" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontSize: ".76rem", flexWrap: "wrap" }}>
                      {head}
                      <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: ".4rem" }}>{who(m.by)}</span>
                    </div>
                    {showNote && <div className="phd-rich" style={{ fontSize: ".82rem", marginTop: ".35rem" }} dangerouslySetInnerHTML={{ __html: m.note! }} />}
                    <div className="muted" style={{ fontSize: ".66rem", marginTop: ".3rem" }}>{fmtTs(m.createdAt)}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
