"use client";
import Link from "next/link";
import { useState } from "react";
import { Pencil, Unlink } from "lucide-react";
import { sentence } from "../auth/api";
import { failure, refusal, send, type Reply } from "../board/api";
import { ConfirmButton } from "../ConfirmButton";
import { MarkdownEditor } from "../MarkdownEditor";
import { MarkdownViewer } from "../MarkdownViewer";
import { toast } from "../Toaster";
import { OtherText, Unsaved } from "../Unsaved";
import { Badge } from "../ui/Badge";
import { Field } from "../ui/Field";
import { useFetched, type Failed } from "../ui/useFetched";
import { useFocusBack } from "../ui/useFocusBack";
import { useEdit } from "../useDraft";

/*
  What both connection panels share: one row, and the apps of a picked bench.

  >>> A connection of a single app can be changed and ended from EITHER end: a relationship you can see and cannot change is
  worse than one you cannot see. Both ends have the same note, and each shows the role of the other one (#card1718).
*/

/** What a person says about a connection. */
interface ConnectionWords { role: string | null; note: string | null }
const wordsOf = ({ role, note }: ConnectionWords) => ({ role: role ?? "", note: note ?? "" });

/** The list of a panel with the words that were just saved: what is typed on goes on from them (useDraft.ts). */
export const withWords = <C extends ConnectionWords & { id: string }>(all: C[], id: string, { role, note }: ConnectionWords): C[] => all.map((c) => (c.id === id ? { ...c, role, note } : c));

/** The project at the other end. */
interface FarEnd {
  name: string;
  refLabel?: string | null;
  /** Which of its apps, when it is a bench. */
  app?: string | null;
  framework?: string | null;
  role: string | null;
  /** Its folder, as its device reported it. */
  path?: string | null;
  /** It points at this project instead of away from it; `viaApp` is the app of theirs doing so. */
  inbound?: boolean;
  viaApp?: string | null;
  href?: string;
}

const FarEndWords = ({ name, refLabel, app, framework, role, path, inbound, viaApp, href }: FarEnd) => (
  <>
    <span className="cluster">
      {href ? <Link className="row-title link" href={href}>{name}</Link> : <span className="row-title">{name}</span>}
      {app && <Badge tone="accent">{app}</Badge>}
      {inbound && <Badge tone="neutral">Incoming{viaApp ? ` from ${viaApp}` : ""}</Badge>}
    </span>
    <span className="row-meta">
      {refLabel && <span className="ref">{refLabel}</span>}
      {role && <span>{role}</span>}
      {framework && <span>{framework}</span>}
      {path && <span className="mono">{path}</span>}
    </span>
  </>
);

/** A project that is connected as a whole, through the group. That is changed on Overview, and not here. */
export const GroupRow = (project: FarEnd) => <li className="row is-top"><div className="row-main"><FarEndWords {...project} /></div></li>;

export interface ConnectionRowProps extends ConnectionWords, FarEnd {
  id: string;
  /** The project that is open: a picture that is pasted into the note belongs to it. */
  projectId: string;
  onSaved: (words: ConnectionWords) => void;
  /** The server has other words by now. */
  onStale: () => void;
  onRemove: () => void;
  removeQuestion?: string;
}

/** Give it the connection as its `key`, or the words typed for one land in another (useDraft.ts). */
export function ConnectionRow({ id, role, note, projectId, onSaved, onStale, onRemove, removeQuestion, ...far }: ConnectionRowProps) {
  const { name } = far;
  const edit = useEdit(`connection/${id}`, wordsOf({ role, note }));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [row, editButton, closing] = useFocusBack<HTMLLIElement>();
  const editing = open || !!edit.now;          // unsaved words open the editor by themselves
  const shared = note && <MarkdownViewer value={note} rich title="What they share" className="scroll-box" />;

  function close() { closing(); edit.discard(); setOpen(false); }
  async function save() {
    const sent = edit.read();
    if (!sent) { close(); return; }
    setBusy(true);
    const reply = await send<ConnectionWords>("PATCH", `/api/connections/${id}`, { ...sent.value, was: sent.was, inbound: far.inbound });
    setBusy(false);
    if (reply.data) {
      onSaved(reply.data);
      if (edit.saved(sent, wordsOf(reply.data))) { closing(); setOpen(false); } else edit.wait();
      return;
    }
    edit.wait();
    if (reply.status === 409) onStale();
    toast(failure("The connection was not saved.", reply), "error");
  }

  return (
    <li ref={row} className="row is-top">
      <div className="row-main">
        <FarEndWords {...far} role={editing ? null : role} />
        {!editing ? shared : (
          <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {edit.changed && <OtherText what="this connection" onKeep={edit.keep} onUse={close}>{role && <p>{role}</p>}{shared}</OtherText>}
            <Field label="Role" hint={`What ${name} is. For example: backend, mobile app, cloud service.`}><input className="input" autoFocus={open} maxLength={200} value={edit.value.role} onChange={(e) => { const typed = e.target.value; setOpen(true); edit.type((now) => ({ ...now, role: typed })); }} /></Field>
            <Field label="What they share"><MarkdownEditor rows={3} projectId={projectId} value={edit.value.note} onChange={(typed) => { setOpen(true); edit.type((now) => ({ ...now, note: typed })); }} /></Field>
            <div className="cluster">
              <button type="submit" className="btn btn-primary" disabled={busy || edit.changed}>Save connection</button>
              <button type="button" className="btn" onClick={close}>{edit.waiting ? "Discard" : "Cancel"}</button>
              {!edit.changed && <Unsaved waiting={edit.waiting} kept={edit.kept} />}
            </div>
          </form>
        )}
      </div>
      {!editing && (
        <span className="row-end is-inline">
          <button ref={editButton} type="button" className="icon-btn" aria-label={`Edit the connection to ${name}`} onClick={() => setOpen(true)}><Pencil size={14} /></button>
          <ConfirmButton className="icon-btn" aria-label={`Disconnect ${name}`} question={removeQuestion ?? "Disconnect? It moves to the bin."} confirmLabel="Disconnect" onConfirm={onRemove}>
            <Unlink size={14} />
          </ConfirmButton>
        </span>
      )}
    </li>
  );
}

/**
 * Connects one app after the other. `left` are the ones that the server did not take, and `why` says it of each.
 * >>> RULE: the form stays open with those chosen, and with the role and the note. It closed when one of them was connected, and a
 * person had to type all of it again for the others (#card1796).
 */
export async function connectEach<App extends string | undefined>(apps: App[], nameOf: (app: App) => string, connect: (app: App) => Promise<Reply>): Promise<{ left: App[]; why: string }> {
  const left: App[] = [], why: string[] = [];
  for (const [i, app] of apps.entries()) {
    const reply = await connect(app);
    if (reply.ok) continue;
    // The next app would get the same answer.
    if (reply.status === 0 || reply.status === 401) return { left: [...left, ...apps.slice(i)], why: [...why, failure(`${nameOf(app)} was not connected.`, reply)].join(" ") };
    left.push(app);
    why.push(`${nameOf(app)}: ${sentence(refusal("It was not connected.", reply))}`);
  }
  return { left, why: why.join(" ") };
}

/**
 * The apps of a bench project, as its device reported them. `undefined` until an answer for THIS
 * project is in; an empty list for a project that is not a bench or has not reported.
 */
export function useProjectApps(projectId: string | null): { apps: string[] | undefined; failed: Failed | null } {
  const { data, failed } = useFetched<{ facet: { apps?: { name: string }[] } | null }>(projectId ? `/api/projects/${projectId}/facets/frappe` : null);
  return { apps: !projectId ? [] : data ? (data.facet?.apps ?? []).map((a) => a.name).filter(Boolean) : undefined, failed };
}
