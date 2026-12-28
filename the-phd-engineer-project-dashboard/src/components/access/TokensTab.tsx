"use client";
import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { fmtDate } from "@/lib/fmt";
import { ConfirmButton } from "../ConfirmButton";
import { Dropdown } from "../Dropdown";
import { toast } from "../Toaster";
import { CopyButton } from "../ui/CopyButton";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { Field } from "../ui/Field";
import { RelativeTime } from "../ui/RelativeTime";
import { explain, request } from "../auth/api";
import { permissionLabel } from "../auth/permissions";
import { Section } from "./Section";
import type { AccessToken } from "./types";
import { useAccessList } from "./useAccessList";

const SCOPE_HINT: Record<string, string> = {
  read: "Can see projects, boards, logs and sessions. Cannot change anything.",
  write: "Can see everything, and add and change cards, logs, memory and docs.",
  admin: "Can also manage people, tokens and workspace settings.",
};
const EXPIRY = [
  { value: "0", label: "No expiry" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
];

/**
 * API tokens the person made: what a script or a CI job sends as `Authorization: Bearer …`.
 *
 * >>> RULE: a token's secret exists in ONE response — the one that created it. It is held in the
 * dialog's state while the dialog is open and nowhere else; closing the dialog drops it.
 */
export function TokensTab({ canAdmin }: { canAdmin: boolean }) {
  const { data, failed, loaded, reload } = useAccessList<{ tokens: AccessToken[]; complete?: boolean }>("/api/access/tokens");
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState("");
  const tokens = (data?.tokens ?? []).filter((t) => t.kind === "api" || t.kind === "legacy");

  async function revoke(t: AccessToken) {
    const r = await request("DELETE", `/api/access/tokens/${encodeURIComponent(t.tid)}`);
    if (!r.ok && r.status !== 404) { setFailure(explain(r, `${t.name} was not revoked.`)); return; }      // 404: revoked already, as this person wanted
    setFailure("");
    toast(`Revoked ${t.name}.`, "success");
    reload();
  }

  const newButton = <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={14} aria-hidden /> New token</button>;
  return (
    <>
      <Section title="API tokens" action={newButton} what="The API tokens" loaded={loaded} failed={failed} failure={failure} isEmpty={tokens.length === 0}
        empty={<EmptyState title="No tokens yet." body="A token lets a script or a CI job use this workspace without signing in." action={newButton} />}>
        <ul className="list">
          {tokens.map((t) => (
            <li key={t.tid} className="row">
              <span className="row-main">
                <span className="row-title">{t.name}</span>
                <span className="row-meta">
                  <span className="ref">{t.prefix}…</span>
                  <span>{permissionLabel(t.scopes)}</span>
                  <span>Created <RelativeTime iso={t.createdAt} /></span>
                  <span>{t.lastUsedAt ? <>Last used <RelativeTime iso={t.lastUsedAt} /></> : "Never used"}</span>
                  <span>{t.expiresAt ? `Expires ${fmtDate(t.expiresAt)}` : "No expiry"}</span>
                  {t.legacy && <span>From the earlier local workspace</span>}
                </span>
              </span>
              <span className="row-end">
                <ConfirmButton className="btn btn-sm btn-danger" question="Revoke this token?" confirmLabel="Revoke" onConfirm={() => void revoke(t)}>Revoke</ConfirmButton>
              </span>
            </li>
          ))}
        </ul>
        {/* the server stops reading past its listing bound (lib/auth/tokens.ts) and says so */}
        {data?.complete === false && <p className="muted">Not every token is listed: there are more than 50,000, and the list stops there.</p>}
      </Section>
      <NewToken open={creating} canAdmin={canAdmin} onClose={() => setCreating(false)} onCreated={reload} />
    </>
  );
}

function NewToken({ open, canAdmin, onClose, onCreated }: { open: boolean; canAdmin: boolean; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState("write");
  const [days, setDays] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState("");

  const scopes = [
    { value: "read", label: "Read" },
    { value: "write", label: "Read and write" },
    // >>> RULE: nobody can make a token that does more than they can; the server refuses it too.
    ...(canAdmin ? [{ value: "admin", label: "Admin" }] : []),
  ];

  function close() {
    if (busy) return;
    onClose();
    setName(""); setScope("write"); setDays("0"); setError(""); setSecret("");
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) { setError("Give the token a name, so you can tell it apart later."); return; }
    setBusy(true); setError("");
    const r = await request<{ secret: string }>("POST", "/api/access/tokens", { name: name.trim(), scope, expiresInDays: Number(days) || undefined });
    setBusy(false);
    if (!r.ok || !r.data?.secret) { setError(explain(r, "The token was not created.")); return; }
    setSecret(r.data.secret);
    onCreated();
  }

  if (secret) {
    return (
      <Dialog open={open} onClose={close} title="Token created" footer={<button type="button" className="btn btn-primary" data-autofocus onClick={close}>Done</button>}>
        <div className="stack">
          <p>Copy the token now. It is shown once and will not be shown again.</p>
          <div className="secret">
            <code>{secret}</code>
            <CopyButton text={secret} label="Copy token" />
          </div>
          <p className="hint">Send it as <code className="code">Authorization: Bearer</code> followed by the token.</p>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onClose={close} title="New token"
      footer={<>
        <button type="submit" form="new-token" className="btn btn-primary" disabled={busy}>{busy ? "Creating" : "Create token"}</button>
        <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
      </>}>
      <form id="new-token" className="stack form-pop" onSubmit={create} noValidate>
        <Field label="Name" error={error || undefined}>
          <input className="input" data-autofocus placeholder="CI pipeline" value={name} maxLength={80} autoComplete="off"
            onChange={(e) => { setName(e.target.value); setError(""); }} />
        </Field>
        <Field label="Permission" hint={SCOPE_HINT[scope]}>
          <Dropdown value={scope} onChange={setScope} options={scopes} />
        </Field>
        <Field label="Expires">
          <Dropdown value={days} onChange={setDays} options={EXPIRY} />
        </Field>
      </form>
    </Dialog>
  );
}
