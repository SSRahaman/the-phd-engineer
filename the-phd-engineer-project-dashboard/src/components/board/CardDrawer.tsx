"use client";
import { MarkdownViewer } from "../MarkdownViewer";
import { usePageText } from "../PageText";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BoardColumn, Card, CardInfo, CardMove } from "@/lib/store/types";
import { ACCEPTED, doneLane, backlogLane } from "@/lib/boardLanes";
import { fmtDateTime } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { ConfirmButton } from "../ConfirmButton";
import { Dropdown } from "../Dropdown";
import { RichEditor } from "../RichEditor";
import { toast } from "../Toaster";
import { CopyButton } from "../ui/CopyButton";
import { Drawer } from "../ui/Drawer";
import { Field } from "../ui/Field";
import { CardHistory } from "./CardHistory";
import { failure, send } from "./api";
import { isBlank, reworkLane } from "./model";

/*
  A card, opened: everything about it and everything you can do to it.

  >>> RULE: the board is fully the user's AND Claude's — title, description, kind, priority, tags,
  app and lane are all editable here, and every change (yours or Claude's) lands in the one
  history below, attributed.

  >>> RULE: feedback is how a person talks to Claude about a card — it is put in front of Claude
  the next time it picks up work in this project. In the UAT lane it comes with the decision:
  ACCEPT (the card moves to the last lane — the only thing that counts as done) or REQUEST REWORK
  (it goes back to where work happens, carrying the feedback as the reason).

  >>> RULE: rework has no lane picker. The reviewer's job is to say what is wrong, not to route
  the card; there is one sensible place for it to go.

  >>> RULE: finished work is not a dead end. REOPEN moves a done card back to the backlog WITH a
  written reason, so the history, the feedback and the reasoning stay attached instead of being
  orphaned by a new card.

  >>> A live update must not clobber what is being typed: the title and tags fields follow the
  card only while they are not being edited; the description and feedback are explicit drafts.
*/

const KINDS = [{ value: "", label: "None" }, { value: "task", label: "Task" }, { value: "bug", label: "Bug" }];
const PRIORITIES = [{ value: "", label: "None" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }];

export function CardDrawer({ card, lanes, apps, projectId, onClose, onChanged, onMove }: {
  /** The open card, or null when the drawer is closed. */
  card: CardInfo | null;
  lanes: BoardColumn[];
  /** The bench's apps; empty off a Frappe bench (the App field is then not shown). */
  apps: string[];
  projectId: string | null;
  onClose: () => void;
  /** Something about the card changed on the server — re-read the board. */
  onChanged: () => void;
  /** Move the card (optimistic on the board). Resolves to whether it worked. */
  onMove: (card: CardInfo, toLaneId: string, note?: string) => Promise<boolean>;
}) {
  return (
    <Drawer
      open={!!card} onClose={onClose}
      title={card?.title ?? ""}
      meta={card && (
        <>
          <span className="ref">#{card.ref || card.id.slice(0, 8)}</span>
          <CopyButton text={`#${card.ref || card.id}`} name="Copy reference" />
        </>
      )}
    >
      {/* Keyed by the card: opening another card starts from clean drafts and its own history. */}
      {card && <CardDetail key={card.id} card={card} lanes={lanes} apps={apps} projectId={projectId} onClose={onClose} onChanged={onChanged} onMove={onMove} />}
    </Drawer>
  );
}

/** A text field that follows the card's value until someone is typing in it. */
function useDraft(saved: string): { value: string; set: (v: string) => void; editing: (on: boolean) => void } {
  const [value, setValue] = useState(saved);
  const [seen, setSeen] = useState(saved);
  const [busy, setBusy] = useState(false);
  if (saved !== seen && !busy) { setSeen(saved); setValue(saved); }
  return { value, set: setValue, editing: setBusy };
}

function CardDetail({ card, lanes, apps, projectId, onClose, onChanged, onMove }: {
  card: CardInfo; lanes: BoardColumn[]; apps: string[]; projectId: string | null;
  onClose: () => void; onChanged: () => void;
  onMove: (card: CardInfo, toLaneId: string, note?: string) => Promise<boolean>;
}) {
  const lane = lanes.find((l) => l.id === card.columnId) ?? null;
  const done = doneLane(lanes);
  const isDone = !!done && done.id === card.columnId;
  const isUat = lane?.kind === "uat";
  const back = reworkLane(lanes);
  const backlog = backlogLane(lanes);

  const [busy, setBusy] = useState(false);
  const title = useDraft(card.title);
  const tags = useDraft(card.tags.join(", "));

  // ── history ──
  const [moves, setMoves] = useState<CardMove[] | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const loadHistory = useCallback(() => {
    fetch(`/api/cards/${card.id}/history`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { moves?: CardMove[] } | null) => { if (alive.current && d) setMoves(d.moves ?? []); })
      .catch(() => { if (alive.current) setMoves((m) => m ?? []); });
  }, [card.id]);
  useEffect(() => { loadHistory(); }, [loadHistory]);
  useLive({ areas: ["cards"], projectId }, loadHistory);

  // ── the description's text ──
  // The board brings no descriptions. This card's one is read when the panel opens, and again when the card has changed.
  const text = usePageText(card, `/api/cards/${card.id}/text`);
  const body = text.copy?.content ?? "";

  // ── edits ──
  async function patch(body: Record<string, unknown>, what: string): Promise<Card | null> {
    const reply = await send<Card>("PATCH", `/api/cards/${card.id}`, body);
    if (!reply.ok) {
      toast(failure(`${what} was not saved.`, reply), "error");
      if (reply.status === 409) onChanged(); // the newer text is there when the editor closes
      return null;
    }
    // Every edit answers with the whole card, so the text need not be asked for again.
    const saved = reply.data;
    if (saved) text.keep({ id: card.id, title: saved.title, content: saved.body ?? "", updatedAt: saved.updatedAt });
    onChanged(); loadHistory();
    return saved;
  }
  async function saveTitle() {
    title.editing(false);
    const next = title.value.trim();
    if (!next) { title.set(card.title); return; }
    if (next !== card.title && !(await patch({ title: next }, "The title"))) title.set(card.title);
  }
  async function saveTags() {
    tags.editing(false);
    const next = [...new Set(tags.value.split(",").map((t) => t.trim()).filter(Boolean))];
    if (next.join("\n") === card.tags.join("\n")) { tags.set(card.tags.join(", ")); return; }
    if (!(await patch({ tags: next }, "The tags"))) tags.set(card.tags.join(", "));
  }
  async function move(toLaneId: string) {
    if (!toLaneId || toLaneId === card.columnId) return;
    if (await onMove(card, toLaneId)) loadHistory();
  }

  // ── description ──
  // >>> RULE: a draft remembers the text it began with (`was`), and the save sends it along. Claude may
  // write a new description while a person has the editor open, and must not lose it without a word.
  const [draft, setDraft] = useState<{ value: string; was: string } | null>(null);
  async function saveBody() {
    if (!draft) return;
    setBusy(true);
    const saved = await patch({ body: isBlank(draft.value) ? "" : draft.value, bodyWas: draft.was }, "The description");
    setBusy(false);
    if (saved) setDraft(null);
  }

  // ── feedback, accept, rework, reopen ──
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState("");
  const empty = isBlank(note);
  const composing = writing || isUat;

  async function sendFeedback(rework: boolean) {
    if (empty) return;
    if (rework && !back) { toast("This board has no lane to send the card back to.", "error"); return; }
    setBusy(true);
    const reply = await send("POST", `/api/cards/${card.id}/feedback`, { note, rework, toColumnId: rework ? back?.id : undefined });
    setBusy(false);
    if (!reply.ok) { toast(failure("The feedback was not saved.", reply), "error"); return; }
    setNote(""); setWriting(false);
    toast(rework ? `Sent back to ${back?.title}.` : "Feedback saved.", "success");
    onChanged(); loadHistory();
  }
  /*
    >>> ACCEPT is the human's call alone (Claude is barred from moving anything to the last lane),
    so it lives here and nowhere else. It is the ordinary card move, so it lands in the same history
    with the same shape. A note is optional — approval must not be gated behind writing one.
  */
  async function accept() {
    if (!done) return;
    setBusy(true);
    const ok = await onMove(card, done.id, empty ? ACCEPTED : note);
    setBusy(false);
    if (ok) { toast(`Accepted. Moved to ${done.title}.`, "success"); onClose(); }
  }
  async function reopen() {
    if (!backlog || empty) return;
    setBusy(true);
    const ok = await onMove(card, backlog.id, `<p><strong>Reopened</strong></p>${note}`);
    setBusy(false);
    // The drawer stays open: the reopen entry is the first line of the card's next chapter.
    if (ok) { setNote(""); setWriting(false); loadHistory(); }
  }
  async function remove() {
    setBusy(true);
    const reply = await send("DELETE", `/api/cards/${card.id}`);
    setBusy(false);
    if (!reply.ok) { toast(failure("The card was not deleted.", reply), "error"); return; }
    toast("Card moved to the Bin.", "success");
    onClose(); onChanged();
  }

  return (
    <div className="stack-lg">
      <div className="stack">
        <Field label="Title">
          <input className="input" value={title.value} maxLength={300}
            onChange={(e) => title.set(e.target.value)} onFocus={() => title.editing(true)} onBlur={() => void saveTitle()}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        </Field>
        <div className="field-grid">
          <Field label="Lane">
            <Dropdown value={card.columnId} onChange={(v) => void move(v)} options={lanes.map((l) => ({ value: l.id, label: l.title }))} />
          </Field>
          <Field label="Kind">
            <Dropdown value={card.kind ?? ""} onChange={(v) => void patch({ kind: v || null }, "The kind")} options={KINDS} />
          </Field>
          <Field label="Priority">
            <Dropdown value={card.priority ?? ""} onChange={(v) => void patch({ priority: v }, "The priority")} options={PRIORITIES} />
          </Field>
          {/* Frappe bench only — the app this card's work is in ("" is the bench itself, never an app).
              >>> A stale app (one no longer in the bench) stays in the list, so opening this panel
              can never silently clear it. */}
          {(apps.length > 0 || card.appRef) && (
            <Field label="App">
              <Dropdown value={card.appRef ?? ""} onChange={(v) => void patch({ app: v }, "The app")}
                options={[
                  { value: "", label: "The bench itself" },
                  ...apps.map((a) => ({ value: a, label: a })),
                  ...(card.appRef && !apps.includes(card.appRef) ? [{ value: card.appRef, label: `${card.appRef} (not in this bench)` }] : []),
                ]} />
            </Field>
          )}
        </div>
        <Field label="Tags">
          <input className="input" value={tags.value} placeholder="Comma-separated" autoCapitalize="none"
            onChange={(e) => tags.set(e.target.value)} onFocus={() => tags.editing(true)} onBlur={() => void saveTags()}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        </Field>
      </div>

      <section className="stack-sm" aria-labelledby="card-description">
        <div className="spread">
          <h3 id="card-description" className="section-title">Description</h3>
          {!draft && text.copy && <button type="button" className="btn btn-sm" disabled={!text.latest} onClick={() => setDraft({ value: body, was: body })}>{body ? "Edit" : "Add description"}</button>}
        </div>
        {draft ? (
          <>
            <RichEditor projectId={projectId} value={draft.value} onChange={(value) => setDraft((d) => d && { ...d, value })} placeholder="What needs doing, why, and how to tell it is done" />
            <div className="cluster">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void saveBody()}>Save description</button>
              <button type="button" className="btn" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
            </div>
          </>
        ) : (
          <>
            {text.failed && <div className="cluster"><p role="alert">{text.copy ? "The newest description could not be loaded. You see the earlier one." : "The description could not be loaded."}</p><button type="button" className="btn btn-sm" onClick={text.retry}>Try again</button></div>}
            {body ? <MarkdownViewer value={body} rich title="Description" />
              : text.copy ? <p className="muted">No description.</p>
              : !text.failed && <p className="muted" role="status">Loading the description…</p>}
          </>
        )}
      </section>

      {isDone ? (
        <section className="stack-sm" aria-labelledby="card-reopen">
          <div className="spread">
            <h3 id="card-reopen" className="section-title">Done</h3>
            {!writing && <button type="button" className="btn btn-sm" disabled={!backlog} onClick={() => setWriting(true)}>Reopen</button>}
          </div>
          {writing && (
            <>
              <RichEditor projectId={projectId} value={note} onChange={setNote} placeholder="What is being taken further, and why now" />
              <p className="hint">Reopening needs a reason. It is kept on this card, above its existing history.</p>
              <div className="cluster">
                <button type="button" className="btn btn-primary" disabled={busy || empty} onClick={() => void reopen()}>Reopen into {backlog?.title}</button>
                <button type="button" className="btn" disabled={busy} onClick={() => { setWriting(false); setNote(""); }}>Cancel</button>
              </div>
            </>
          )}
        </section>
      ) : (
        <section className="stack-sm" aria-labelledby="card-feedback">
          <div className="spread">
            <h3 id="card-feedback" className="section-title">{isUat ? "Review" : "Feedback"}</h3>
            {!composing && <button type="button" className="btn btn-sm" onClick={() => setWriting(true)}>Write feedback</button>}
          </div>
          {composing && (
            <>
              <RichEditor projectId={projectId} value={note} onChange={setNote} placeholder={isUat ? "What you found in review" : "What Claude should know about this card"} />
              <div className="cluster">
                {isUat && <button type="button" className="btn btn-primary" disabled={busy || !done} onClick={() => void accept()}>Accept</button>}
                {isUat && <button type="button" className="btn" disabled={busy || empty || !back} onClick={() => void sendFeedback(true)}>Request rework</button>}
                <button type="button" className={isUat ? "btn" : "btn btn-primary"} disabled={busy || empty} onClick={() => void sendFeedback(false)}>Save feedback</button>
                {!isUat && <button type="button" className="btn" disabled={busy} onClick={() => { setWriting(false); setNote(""); }}>Cancel</button>}
              </div>
              {isUat && <p className="hint">Accept moves the card to {done?.title ?? "the last lane"}. Rework needs feedback and sends it back to {back?.title ?? "the work lane"}.</p>}
            </>
          )}
        </section>
      )}

      <section className="stack-sm" aria-labelledby="card-history">
        <h3 id="card-history" className="section-title">History</h3>
        <CardHistory moves={moves} />
      </section>

      <hr className="divider" />
      <div className="spread">
        <ConfirmButton className="btn btn-danger" question="Move this card to the Bin?" confirmLabel="Delete card" onConfirm={() => void remove()} disabled={busy}>
          Delete card
        </ConfirmButton>
        <span className="meta" title={`Updated ${fmtDateTime(card.updatedAt)}`} suppressHydrationWarning>Created {fmtDateTime(card.createdAt)}</span>
      </div>
    </div>
  );
}
