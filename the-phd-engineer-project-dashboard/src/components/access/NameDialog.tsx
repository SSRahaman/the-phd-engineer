"use client";
import { useState, type FormEvent } from "react";
import { toast } from "../Toaster";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { explain, request } from "../auth/api";

interface Props {
  /** Whose name. null: the window is closed. */
  person: { id: string; name: string } | null;
  /** It is the name of whoever reads this. */
  self: boolean;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Changes the name of a person (#card1719): an owner everybody's, in Access → People, and each person their own, in the menu of
 * their account. The server decides who may, and refuses the names that the pages use themselves.
 */
export function NameDialog({ person, ...rest }: Props) {
  return person && <Open key={person.id} person={person} {...rest} />;
}

function Open({ person, self, onClose, onSaved }: Props & { person: NonNullable<Props["person"]> }) {
  const [name, setName] = useState(person.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => { if (!busy) onClose(); };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (name.trim() === person.name) { onClose(); return; }
    setBusy(true); setError("");
    const r = await request<{ user: { name: string } }>("PATCH", `/api/access/users/${encodeURIComponent(person.id)}`, { name });
    setBusy(false);
    if (!r.ok || !r.data) { setError(explain(r, "The name was not changed.")); return; }
    toast(`${self ? "You are" : `${person.name} is`} now called ${r.data.user.name}.`, "success");
    onSaved();
    onClose();
  }

  return (
    <Dialog open onClose={close} title={self ? "Change your name" : `Change the name of ${person.name}`}
      footer={<>
        <button type="submit" form="person-name" className="btn btn-primary" disabled={busy || !name.trim()}>{busy ? "Saving" : "Save"}</button>
        <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
      </>}>
      <form id="person-name" onSubmit={save} noValidate>
        <Field label="Name" hint="Everybody in this workspace sees it, on cards, in the log and in the Bin." error={error || undefined}>
          <input className="input" data-autofocus maxLength={80} autoComplete="off" value={name} onChange={(e) => { setName(e.target.value); setError(""); }} />
        </Field>
      </form>
    </Dialog>
  );
}
