"use client";
import { useRef, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { fmtDate } from "@/lib/fmt";
import { useRefresh } from "@/lib/useRefresh";
import { ConfirmButton } from "../ConfirmButton";
import { Dropdown } from "../Dropdown";
import { toast } from "../Toaster";
import { Badge } from "../ui/Badge";
import { CopyButton } from "../ui/CopyButton";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { RelativeTime } from "../ui/RelativeTime";
import { explain, request } from "../auth/api";
import { NameDialog } from "./NameDialog";
import { PersonSignIns } from "./PersonSignIns";
import { Section } from "./Section";
import type { Invitation, Person, Role } from "./types";
import { useAccessList } from "./useAccessList";

const ROLES = [
  { value: "member", label: "Member" },
  { value: "owner", label: "Owner" },
];
const ROLE_HINT: Record<string, string> = {
  member: "Can use every project. Cannot manage people or workspace settings.",
  owner: "Can also manage people, tokens of others and workspace settings.",
};

const signInWith = (p: Person): string => {
  const ways = [p.signIn.password && "Password", p.signIn.google && "Google", p.signIn.github && "GitHub"].filter(Boolean);
  return ways.length ? ways.join(", ") : "No way to sign in";
};

/**
 * Who can sign in, and who has been invited (owners only).
 *
 * >>> The last owner cannot be demoted or removed. The server decides that — it is the only place
 * that can count owners without a race — and its sentence is shown as it is.
 * >>> The app sends no email: an invitation is a LINK, shown once, that the owner passes on.
 * >>> Sign-ins opens one person's browsers and devices, to sign them out of one or all.
 */
export function PeopleTab({ meId }: { meId: string | null }) {
  const people = useAccessList<{ users: Person[] }>("/api/access/users");
  const invites = useAccessList<{ invites: Invitation[] }>("/api/access/invites");
  const [inviting, setInviting] = useState(false);
  const [failure, setFailure] = useState("");
  const [inviteFailure, setInviteFailure] = useState("");
  const [busy, setBusy] = useState("");
  const [viewing, setViewing] = useState<Person | null>(null);
  const [naming, setNaming] = useState<Person | null>(null);
  const inviteButton = useRef<HTMLButtonElement>(null);   // has the keyboard when the last invitation goes, whoever revoked it (#card1795)
  const refresh = useRefresh();   // the own name stands in the frame around the page too
  const users = people.data?.users ?? [];
  const pending = invites.data?.invites ?? [];

  async function setRole(u: Person, role: string) {
    if (busy || role === u.role) return;
    setBusy(u.id);
    const r = await request("PATCH", `/api/access/users/${encodeURIComponent(u.id)}`, { role });
    setBusy("");
    if (!r.ok) { setFailure(explain(r, `${u.name} was not changed.`)); if (r.status === 404) people.reload(); return; }
    setFailure("");
    toast(`${u.name} is now ${role === "owner" ? "an owner" : "a member"}.`, "success");
    // Changing your own role changes what this page may show: read it again from the server.
    if (u.id === meId) { window.location.reload(); return; }
    people.reload();
  }

  /*
    >>> Turning someone off keeps their account (and everything attributed to them) but ends their
    sessions and revokes their tokens on the server in the same request. Turning them back on does
    NOT bring those back: they sign in again and make new tokens. Not offered on your own row — the
    page would lock you out mid-click, and the last owner is refused by the server anyway.
  */
  async function setDisabled(u: Person, disabled: boolean) {
    if (busy) return;
    setBusy(u.id);
    const r = await request("PATCH", `/api/access/users/${encodeURIComponent(u.id)}`, { disabled });
    setBusy("");
    if (!r.ok) { setFailure(explain(r, `${u.name} was not changed.`)); if (r.status === 404) people.reload(); return; }
    setFailure("");
    toast(disabled ? `Turned off ${u.name}. Their sessions and tokens no longer work.` : `${u.name} can sign in again.`, "success");
    people.reload();
  }

  async function remove(u: Person) {
    const r = await request("DELETE", `/api/access/users/${encodeURIComponent(u.id)}`);
    if (!r.ok && r.status !== 404) { setFailure(explain(r, `${u.name} was not removed.`)); return; }      // 404: another owner was first
    if (u.id === meId) { window.location.assign("/login"); return; }
    setFailure("");
    toast(`Removed ${u.name}. Their sessions and tokens no longer work.`, "success");
    people.reload();
  }

  async function revokeInvite(i: Invitation) {
    const r = await request("DELETE", `/api/access/invites/${encodeURIComponent(i.id)}`);
    setInviteFailure(r.ok ? "" : explain(r, "The invitation was not revoked."));
    if (r.ok) toast(`Revoked the invitation for ${i.email}.`, "success");
    // 404: it was used or revoked meanwhile. Its row goes, and who used it stands among the people.
    if (r.status === 404) people.reload();
    if (r.ok || r.status === 404) invites.reload();
  }

  return (
    <div className="stack-lg">
      <Section title="People" what="The people" loaded={people.loaded} failed={people.failed} failure={failure} isEmpty={users.length === 0}
        action={<button ref={inviteButton} type="button" className="btn btn-primary" onClick={() => setInviting(true)}><Plus size={14} aria-hidden /> Invite person</button>}
        empty={<p className="muted">Nobody has an account yet.</p>}>
        <ul className="list">
          {users.map((u) => (
            <li key={u.id} className="row">
              <span className="row-main">
                <span className="row-title cluster">{u.name}{u.id === meId && <Badge>You</Badge>}{u.disabled && <Badge tone="warn">Turned off</Badge>}</span>
                <span className="row-meta">
                  <span>{u.email}</span>
                  <span>{signInWith(u)}</span>
                  <span>{u.lastLoginAt ? <>Last sign-in <RelativeTime iso={u.lastLoginAt} /></> : "Never signed in"}</span>
                </span>
              </span>
              <span className="row-end">
                <button type="button" className="btn btn-sm" aria-label={`Change the name of ${u.name}`} onClick={() => setNaming(u)}>Change name</button>
                <button type="button" className="btn btn-sm" onClick={() => setViewing(u)}>Sign-ins</button>
                <Dropdown size="sm" width={112} align="right" ariaLabel={`Role of ${u.name}`} value={u.role} options={ROLES} disabled={busy === u.id} onChange={(role) => void setRole(u, role)} />
                {u.id !== meId && (u.disabled
                  ? <button type="button" className="btn btn-sm" disabled={busy === u.id} onClick={() => void setDisabled(u, false)}>Turn on</button>
                  : <ConfirmButton className="btn btn-sm" question={`Turn off ${u.name}?`} title="Signs them out everywhere and stops their tokens; the account stays" confirmLabel="Turn off" onConfirm={() => void setDisabled(u, true)}>Turn off</ConfirmButton>)}
                <ConfirmButton className="btn btn-sm btn-danger" question={`Remove ${u.name}?`} confirmLabel="Remove" onConfirm={() => void remove(u)}>Remove</ConfirmButton>
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Invitations" what="The invitations" loaded={invites.loaded} failed={invites.failed} failure={inviteFailure} isEmpty={pending.length === 0}
        empty={<p className="muted">No invitation is waiting.</p>}>
        <ul className="list">
          {pending.map((i) => (
            <li key={i.id} className="row">
              <span className="row-main">
                <span className="row-title">{i.email}</span>
                <span className="row-meta">
                  <span>{i.role === "owner" ? "Owner" : "Member"}</span>
                  <span>Invited by {i.invitedBy} <RelativeTime iso={i.createdAt} /></span>
                  <span>Works until {fmtDate(i.expiresAt)}</span>
                </span>
              </span>
              <span className="row-end">
                <ConfirmButton className="btn btn-sm btn-danger" question="Revoke this invitation?" confirmLabel="Revoke" orElse={inviteButton} onConfirm={() => void revokeInvite(i)}>Revoke</ConfirmButton>
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <PersonSignIns person={viewing} self={viewing?.id === meId} onClose={() => setViewing(null)} />
      <NameDialog person={naming} self={naming?.id === meId} onClose={() => setNaming(null)} onSaved={() => { people.reload(); if (naming?.id === meId) refresh(); }} />
      <Invite open={inviting} onClose={() => setInviting(false)} onInvited={invites.reload} />
    </div>
  );
}

function Invite({ open, onClose, onInvited }: { open: boolean; onClose: () => void; onInvited: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<string>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState<{ link: string; email: string; role: Role; expiresAt: string } | null>(null);

  function close() {
    if (busy) return;
    onClose();
    setEmail(""); setRole("member"); setError(""); setMade(null);
  }

  async function invite(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!email.trim()) { setError("Enter the email address of the person to invite."); return; }
    setBusy(true); setError("");
    const r = await request<{ link: string; invite: Invitation }>("POST", "/api/access/invites", { email: email.trim(), role });
    setBusy(false);
    if (!r.ok || !r.data?.link) { setError(explain(r, "The invitation was not created.")); return; }
    setMade({ link: r.data.link, email: r.data.invite.email, role: r.data.invite.role, expiresAt: r.data.invite.expiresAt });
    onInvited();
  }

  if (made) {
    return (
      <Dialog open={open} onClose={close} title="Invitation created" footer={<button type="button" className="btn btn-primary" data-autofocus onClick={close}>Done</button>}>
        <div className="stack">
          <p>Send this link to {made.email}. It is shown once and will not be shown again.</p>
          <div className="secret">
            <code>{made.link}</code>
            <CopyButton text={made.link} label="Copy link" />
          </div>
          <p className="hint">It works once, until {fmtDate(made.expiresAt)}. No email is sent: pass the link on yourself.</p>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onClose={close} title="Invite person"
      footer={<>
        <button type="submit" form="invite-person" className="btn btn-primary" disabled={busy}>{busy ? "Creating" : "Create invitation"}</button>
        <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
      </>}>
      <form id="invite-person" className="stack form-pop" onSubmit={invite} noValidate>
        <Field label="Email" error={error || undefined}>
          <input className="input" type="email" data-autofocus placeholder="ada@example.com" value={email} maxLength={254} autoComplete="off" inputMode="email" autoCapitalize="none" spellCheck={false}
            onChange={(e) => { setEmail(e.target.value); setError(""); }} />
        </Field>
        <Field label="Role" hint={ROLE_HINT[role]}>
          <Dropdown value={role} onChange={setRole} options={ROLES} />
        </Field>
      </form>
    </Dialog>
  );
}
