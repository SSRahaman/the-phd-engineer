"use client";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { failure, send } from "./board/api";
import { MarkdownEditor } from "./MarkdownEditor";
import { MarkdownViewer } from "./MarkdownViewer";
import { toast } from "./Toaster";
import { OtherText, Unsaved } from "./Unsaved";
import { useFocusBack } from "./ui/useFocusBack";
import { useEdit } from "./useDraft";

/** The form that connects two projects wrote a line for each without a sign before it, and Markdown makes one paragraph of such lines. */
const asLines = (text: string) => text.replace(/\n(?=\*\*)/g, "\n\n");

/**
 * What the projects of a group share: one text for all of them, which Claude reads in each (#card1673).
 * Give it the group as its `key`: words typed for one must never land in another (useDraft.ts).
 */
export function GroupText({ group, projectId, onSaved, onStale }: {
  group: { id: string; description: string | null };
  /** Where a picture that is pasted into the text belongs. */
  projectId: string;
  onSaved: (description: string | null) => void;
  /** The server has another text by now. */
  onStale: () => void;
}) {
  const stored = group.description ?? "";
  const edit = useEdit(`group/${group.id}/text`, stored);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [section, editButton, closing] = useFocusBack();
  const text = <MarkdownViewer value={asLines(stored)} rich title="What they share" className="scroll-box" />;

  function close() { closing(); edit.discard(); setOpen(false); }
  async function save() {
    const sent = edit.read();
    if (!sent) { close(); return; }
    setBusy(true);
    const reply = await send<{ description: string | null }>("PATCH", `/api/groups/${group.id}`, { description: sent.value, was: { description: sent.was } });
    setBusy(false);
    if (reply.data) {
      onSaved(reply.data.description);
      if (edit.saved(sent, reply.data.description ?? "")) { closing(); setOpen(false); } else edit.wait();
      return;
    }
    edit.wait();
    if (reply.status === 409) onStale();
    toast(failure("The text was not saved.", reply), "error");
  }

  return (
    <section ref={section} className="stack-sm" aria-labelledby="group-text">
      <h3 id="group-text" className="label">What they share</h3>
      {open || edit.now ? (                     // unsaved words open the editor by themselves
        <>
          {edit.changed && <OtherText what="the text" onKeep={edit.keep} onUse={close}>{stored ? text : <p className="muted">The text was removed.</p>}</OtherText>}
          <MarkdownEditor autoFocus={open} rows={6} projectId={projectId} aria-labelledby="group-text" placeholder="For example: the website and the app sign in through the backend. It owns the names of the fields."
            value={edit.value} onChange={(typed) => { setOpen(true); edit.type(typed); }} />
          <div className="cluster">
            <button type="button" className="btn btn-primary" disabled={busy || edit.changed} onClick={() => void save()}>Save text</button>
            <button type="button" className="btn" onClick={close}>{edit.waiting ? "Discard" : "Cancel"}</button>
            {!edit.changed && <Unsaved waiting={edit.waiting} kept={edit.kept} />}
          </div>
        </>
      ) : (
        <>
          {stored ? text : <p className="muted">Nothing is written here yet. Write down what must fit together, such as the sign-in or the names of fields.</p>}
          <div className="cluster">
            <button ref={editButton} type="button" className="btn btn-sm" onClick={() => setOpen(true)}><Pencil size={13} aria-hidden /> {stored ? "Edit" : "Write what they share"}</button>
            <span className="meta">One text for the whole group. Claude reads it in each of these projects.</span>
          </div>
        </>
      )}
    </section>
  );
}
