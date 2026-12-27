"use client";
import { MarkdownViewer } from "../MarkdownViewer";
import { usePageText } from "../PageText";
import { useEffect, useRef, useState } from "react";
import type { BoardColumn, Card, CardInfo, CardMove } from "@/lib/store/types";
import { ACCEPTED, doneLane, backlogLane } from "@/lib/boardLanes";
import { fmtDateTime } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { ConfirmButton } from "../ConfirmButton";
import { Dropdown } from "../Dropdown";
import { RichEditor } from "../RichEditor";
import { toast } from "../Toaster";
import { OtherText, Unsaved } from "../Unsaved";
import { useDraft, useDraftOwner, useEdit } from "../useDraft";
import { CopyButton } from "../ui/CopyButton";
import { Drawer } from "../ui/Drawer";
import { Field } from "../ui/Field";
import { useFetched } from "../ui/useFetched";
import { clearDrafts } from "@/lib/drafts";
import { CardField } from "./CardField";
import { CardHistory } from "./CardHistory";
import { failure, send, type Reply } from "./api";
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

  >>> RULE: what a person types here stays until the server has it or they throw it away (#card1372). Title,
  tags, description and note each keep their words in the browser (../useDraft.ts), so closing the panel, a
  reload, a lost line and a refused save lose nothing. No change from elsewhere replaces them.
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

/** Why something about this card was not saved. "Try again" is no way on when somebody deleted the card meanwhile. */
const refused = (what: string, reply: Reply) => (reply.status === 404 ? `${what} The card was deleted. Restore it from the Bin.` : failure(what, reply));

/** The tags in a line of them. */
const tagsIn = (line: string) => [...new Set(line.split(",").map((t) => t.trim()).filter(Boolean))];
const sameText = (a: string, b: string) => a === b || (isBlank(a) && isBlank(b));

/**
 * The button that opens an editor gets the focus back when the editor closes (#card1373), unless the person
 * went on to another field while the save was under way. It is a new button then, so it takes the focus itself:
 * `[section, autoFocus of the button, call this as the editor closes]`.
 */
function useFocusBack() {
  const section = useRef<HTMLElement>(null);
  const [back, setBack] = useState(false);
  const closing = () => { const at = document.activeElement, here = section.current; setBack(!at || !here || at.contains(here) || here.contains(at)); };
  return [section, back, closing] as const;
}

function CardDetail({ card: listed, lanes, apps, projectId, onClose, onChanged, onMove }: {
  card: CardInfo; lanes: BoardColumn[]; apps: string[]; projectId: string | null;
  onClose: () => void; onChanged: () => void;
  onMove: (card: CardInfo, toLaneId: string, note?: string) => Promise<boolean>;
}) {
  // A save answers with the whole card. That one is shown until the board has been read again.
  const [answered, setAnswered] = useState<Card | null>(null);
  const card: CardInfo = answered && answered.updatedAt > listed.updatedAt ? { ...answered, columnId: listed.columnId, position: listed.position } : listed;
  const lane = lanes.find((l) => l.id === card.columnId) ?? null;
  const done = doneLane(lanes);
  const isDone = !!done && done.id === card.columnId;
  const isUat = lane?.kind === "uat";
  const back = reworkLane(lanes);
  const backlog = backlogLane(lanes);

  const [busy, setBusy] = useState(false);
  const owner = useDraftOwner();

  // ── history ──
  const history = useFetched<{ moves: CardMove[] }>(`/api/cards/${card.id}/history`);
  const loadHistory = history.reload;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // ── the description's text ──
  // The board brings no descriptions. This card's one is read when the panel opens, and again when the card has changed.
  const text = usePageText(card, `/api/cards/${card.id}/text`);
  useLive({ areas: ["cards"], projectId }, (ev) => { loadHistory(); if (ev.lost && text.failed) text.retry(); });
  const body = text.copy?.content ?? "";

  // ── edits ──
  async function patch(body: Record<string, unknown>, what: string): Promise<Card | null> {
    const reply = await send<Card>("PATCH", `/api/cards/${card.id}`, body);
    if (!reply.ok) {
      toast(refused(`${what} was not saved.`, reply), "error");
      if (reply.status === 409) onChanged(); // brings what is there now, for the person to compare
      return null;
    }
    // Every edit answers with the whole card, so the text need not be asked for again.
    const saved = reply.data;
    if (saved) { setAnswered(saved); text.keep({ id: card.id, title: saved.title, content: saved.body ?? "", updatedAt: saved.updatedAt }); }
    onChanged(); loadHistory();
    return saved;
  }
  const allTags = card.tags.join(", ");
  async function saveTitle(value: string, was: string): Promise<string | null> {
    const next = value.trim();
    if (!next || next === was) return card.title;     // a card has a title: an emptied one comes back
    return (await patch({ title: next, titleWas: was }, "The title"))?.title ?? null;
  }
  async function saveTags(value: string, was: string): Promise<string | null> {
    const next = tagsIn(value);
    if (next.join("\n") === tagsIn(was).join("\n")) return allTags;
    return (await patch({ tags: next, tagsWas: was === allTags ? card.tags : tagsIn(was) }, "The tags"))?.tags.join(", ") ?? null;
  }
  async function move(toLaneId: string) {
    if (!toLaneId || toLaneId === card.columnId) return;
    if (await onMove(card, toLaneId)) loadHistory();
  }

  // ── description ──
  const draft = useEdit(`card/${card.id}/text`, body, text.latest, sameText);
  const [opened, setOpened] = useState(false);
  const editing = opened || !!draft.now;       // unsaved words open the editor by themselves
  const [textSection, focusEdit, leavingText] = useFocusBack();
  function closeEditor() { leavingText(); setOpened(false); }
  async function saveBody() {
    const sent = draft.read();
    if (!sent) { closeEditor(); return; }
    setBusy(true);
    const saved = await patch({ body: isBlank(sent.value) ? "" : sent.value, bodyWas: sent.was }, "The description");
    setBusy(false);
    if (saved && draft.saved(sent, saved.body ?? "")) closeEditor();
    else draft.wait();                         // refused, or typed on while the answer was on its way
  }

  // ── feedback, accept, rework, reopen ──
  // >>> RULE: a note stays on screen until it is sent or thrown away, whatever lane the card goes to meanwhile. It
  // knows the lane it was begun in, so the person is told of the move (#card1372).
  const note = useDraft<{ html: string; lane: string }>(`card/${card.id}/note`);
  const [writing, setWriting] = useState(false);
  const [leaving, setLeaving] = useState(false); // accepted or reopened: the note is on its way with the card
  const empty = !note.now;
  const composing = !leaving && (writing || isUat || !!note.now);
  const begun = lanes.find((l) => l.id === note.now?.lane);
  /** "from UAT to Testing": where the card went after the note was begun. */
  const strayed = begun && lane && begun !== lane && `from ${begun.title} to ${lane.title}`;
  const [noteSection, focusWrite, leavingNote] = useFocusBack();
  function writeNote(html: string) { setWriting(true); note.set(isBlank(html) ? null : { html, lane: note.now?.lane ?? card.columnId }); }
  function closeNote() { leavingNote(); setWriting(false); }
  /** The note was sent. What was typed since stays, and then the editor stays open too. */
  function noteSent(sent: { html: string; lane: string }) { if (note.saved(sent, (since) => since)) closeNote(); else note.wait(); }

  async function sendFeedback(rework: boolean) {
    const sent = note.read();
    if (!sent) return;
    if (rework && !back) { toast("This board has no lane to send the card back to.", "error"); return; }
    setBusy(true);
    const reply = await send("POST", `/api/cards/${card.id}/feedback`, { note: sent.html, rework, toColumnId: rework ? back?.id : undefined });
    setBusy(false);
    if (!reply.ok) { note.wait(); toast(refused("The feedback was not saved.", reply), "error"); return; }
    noteSent(sent);
    toast(rework ? `Sent back to ${back?.title}.` : "Feedback saved.", "success");
    onChanged(); loadHistory();
  }
  /** Moves the card with the note as the reason. While that is under way the note is not on screen, so nothing is typed behind it. */
  async function moveWith(to: BoardColumn, reason: (html: string | null) => string): Promise<boolean> {
    const sent = note.read();
    leavingNote();
    setBusy(true); setLeaving(true);
    const ok = await onMove(card, to.id, reason(sent && sent.html));
    setBusy(false); setLeaving(false);
    if (!ok) note.wait();
    else if (sent) noteSent(sent);
    return ok;
  }
  /*
    >>> ACCEPT is the human's call alone (Claude is barred from moving anything to the last lane),
    so it lives here and nowhere else. It is the ordinary card move, so it lands in the same history
    with the same shape. A note is optional — approval must not be gated behind writing one.
  */
  async function accept() {
    if (!done || !(await moveWith(done, (html) => html ?? ACCEPTED))) return;
    toast(`#${card.ref || card.id.slice(0, 8)} accepted and moved to ${done.title}.`, "success");
    closePanel();
  }
  async function reopen() {
    // The drawer stays open: the reopen entry is the first line of the card's next chapter.
    if (backlog && !empty && (await moveWith(backlog, (html) => `<p><strong>Reopened</strong></p>${html}`))) loadHistory();
  }
  async function remove() {
    setBusy(true);
    const reply = await send("DELETE", `/api/cards/${card.id}`);
    setBusy(false);
    if (!reply.ok) { toast(failure("The card was not deleted.", reply), "error"); return; }
    clearDrafts(owner, `card/${card.id}`);
    toast("Card moved to the Bin.", "success");
    closePanel(); onChanged();
  }
  /** Only while this card is still the one on screen. A slow answer closed the card opened since, with the words in it. */
  function closePanel() { if (alive.current) onClose(); }

  return (
    <div className="stack-lg">
      <div className="stack">
        <CardField label="Title" thing={`card/${card.id}/title`} there={card.title} save={saveTitle} maxLength={300} />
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
        <CardField label="Tags" thing={`card/${card.id}/tags`} there={allTags} save={saveTags} placeholder="Comma-separated" autoCapitalize="none" />
      </div>

      <section ref={textSection} className="stack-sm" aria-labelledby="card-description">
        <div className="spread">
          <h3 id="card-description" className="section-title">Description</h3>
          {editing ? !draft.changed && <Unsaved waiting={draft.waiting} kept={draft.kept} />
            : text.copy && <button type="button" autoFocus={focusEdit} className="btn btn-sm" disabled={!text.latest} onClick={() => setOpened(true)}>{body ? "Edit" : "Add description"}</button>}
        </div>
        {text.failed && <div className="cluster"><p role="alert">{text.copy ? "The newest description could not be loaded. You see the earlier one." : "The description could not be loaded."}</p><button type="button" className="btn btn-sm" onClick={text.retry}>Try again</button></div>}
        {editing ? (
          <>
            {draft.changed && (
              <OtherText what="the description" onKeep={draft.keep} onUse={() => { draft.discard(); closeEditor(); }}>
                {body ? <MarkdownViewer value={body} rich title="Description" /> : <p className="muted">No description.</p>}
              </OtherText>
            )}
            <RichEditor projectId={projectId} autoFocus={opened} value={draft.value} onChange={(value) => { setOpened(true); draft.type(value); }} placeholder="What needs doing, why, and how to tell it is done" />
            <div className="cluster">
              <button type="button" className="btn btn-primary" disabled={busy || draft.changed} onClick={() => void saveBody()}>Save description</button>
              <button type="button" className="btn" disabled={busy} onClick={() => { draft.discard(); closeEditor(); }}>{draft.waiting ? "Discard" : "Cancel"}</button>
            </div>
          </>
        ) : body ? <MarkdownViewer value={body} rich title="Description" />
          : text.copy ? <p className="muted">No description.</p>
          : !text.failed && <p className="muted" role="status">Loading the description…</p>}
      </section>

      <section ref={noteSection} className="stack-sm" aria-labelledby="card-note">
        <div className="spread">
          <h3 id="card-note" className="section-title">{isDone ? "Done" : isUat ? "Review" : "Feedback"}</h3>
          {composing ? !strayed && <Unsaved waiting={note.waiting} kept={note.kept} />
            : <button type="button" autoFocus={focusWrite} className="btn btn-sm" disabled={isDone && !backlog} onClick={() => setWriting(true)}>{isDone ? "Reopen" : "Write feedback"}</button>}
        </div>
        {composing && (
          <>
            {strayed && <p className="notice" role="status">The card moved {strayed} after you began to write. Your note is not saved yet.</p>}
            <RichEditor projectId={projectId} autoFocus={writing} value={note.now?.html ?? ""} onChange={writeNote}
              placeholder={isDone ? "What is being taken further, and why now" : isUat ? "What you found in review" : "What Claude should know about this card"} />
            {isDone && <p className="hint">Reopening needs a reason. It is kept on this card, above its existing history.</p>}
            <div className="cluster">
              {isDone && <button type="button" className="btn btn-primary" disabled={busy || empty || !backlog} onClick={() => void reopen()}>Reopen into {backlog?.title}</button>}
              {isUat && <button type="button" className="btn btn-primary" disabled={busy || !done} onClick={() => void accept()}>Accept</button>}
              {isUat && <button type="button" className="btn" disabled={busy || empty || !back} onClick={() => void sendFeedback(true)}>Request rework</button>}
              {!isDone && <button type="button" className={isUat ? "btn" : "btn btn-primary"} disabled={busy || empty} onClick={() => void sendFeedback(false)}>Save feedback</button>}
              {(!isUat || note.waiting) && <button type="button" className="btn" disabled={busy} onClick={() => { note.set(null); closeNote(); }}>{note.waiting ? "Discard" : "Cancel"}</button>}
            </div>
            {isUat && <p className="hint">Accept moves the card to {done?.title ?? "the last lane"}. Rework needs feedback and sends it back to {back?.title ?? "the work lane"}.</p>}
          </>
        )}
      </section>

      <section className="stack-sm" aria-labelledby="card-history">
        <h3 id="card-history" className="section-title">History</h3>
        <CardHistory moves={history.data?.moves} failed={history.failed} />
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
