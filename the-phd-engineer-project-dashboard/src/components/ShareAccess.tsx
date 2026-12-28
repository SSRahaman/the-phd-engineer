"use client";
import { useState } from "react";
import { Share2 } from "lucide-react";
import { refusal, send } from "./board/api";
import { useRuntime } from "./RuntimeProvider";
import { CopyButton } from "./ui/CopyButton";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { useFetched } from "./ui/useFetched";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { toast } from "./Toaster";

type Target = { type: "docs" | "folder" | "project"; targetId: string; app?: string; kind?: string; page?: { id: string; title: string } | null };
/** `small` where the buttons beside it are small. */
type Button = Target & { small?: boolean };
type Access = { project?: string; id: string; email: string; title: string; type: Target["type"]; download: boolean; app: string | null; pageId: string | null };
const labels = { docs: "Share docs", folder: "Share folder", project: "Share project" };
const hints = {
  folder: "Readers can open and save files in this Drive folder and all its subfolders, including files you add later.",
  project: "Readers see the project name, description, board columns and card titles. Share documentation and Drive folders separately.",
  docs: "Readers see the selected pages and their updates. Sharing an audience also shows its folder names and includes future pages in that audience.",
};

export function ShareAccess({ small, ...props }: Button) {
  const [open, setOpen] = useState(false);
  const { authRequired, user } = useRuntime();
  if (authRequired && user?.role !== "owner") return null;
  const label = labels[props.type];
  return <>
    <button type="button" className={small ? "btn btn-sm" : "btn"} onClick={() => setOpen(true)}><Share2 size={14} aria-hidden />{label}</button>
    <Dialog title={label} open={open} onClose={() => setOpen(false)}>
      {open && <Manage {...props} key={[props.targetId, props.page?.id, props.app, props.kind].join("/")} />}
    </Dialog>
  </>;
}

function Manage({ type, targetId, app, kind, page }: Target) {
  const { data, failed, reload } = useFetched<{enabled: boolean; grants: Access[]}>("/api/shares?" + new URLSearchParams({ type, targetId }));
  const [email, setEmail] = useState("");
  const [selection, setSelection] = useState(page ? "page" : kind ?? "all");
  const [download, setDownload] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = [
    ...(page ? [{ value: "page", label: "Only this page · " + page.title }] : []),
    { value: "user", label: "User documentation" }, { value: "dev", label: "Developer documentation" },
    { value: "all", label: "Both audiences" },
  ];
  const pages = { user: "Every page for users", dev: "Every page for developers" }[selection] ?? "Every page";
  const shares = selection === "page" ? "The page you have open, also after later changes."
    : app ? `${pages} of ${app}, also the ones you add later.`
      : `${pages} in the project’s documentation folders, also the ones you add later. Pages written in the dashboard for one app stay separate.`;
  async function change(id?: string) {
    if (busy || (!id && !email.trim())) return;
    setBusy(true);
    setError("");
    const reply = id ? await send("DELETE", "/api/shares?id=" + id)
      : await send("POST", "/api/shares", { email, type, targetId, ...(type === "docs" ? {
        audience: selection === "page" ? kind : selection, app: app || null,
        pageId: selection === "page" ? page?.id : null, download,
      } : {}) });
    setBusy(false);
    if (!reply.ok && !(id && reply.status === 404)) { setError(refusal("Access was not changed.", reply)); return; }      // 404: revoked already, as this person wanted
    setEmail("");
    setDownload(false);
    reload();
    toast(id ? "Access revoked." : "Access granted. Copy the link below.", "success");
  }

  return <div className="stack">
    <p>{hints[type]}</p>
    <p className="meta">View only. Existing workspace members keep their other permissions. Copy and send the Guest Portal link yourself. Readers must sign in with the Google email you enter.</p>
    {failed && <LoadFailed what="The list of people" line {...failed} />}
    {data === undefined ? <p role="status">Checking access…</p> : !data ? null
      : !data.enabled ? <p className="notice">Enable Google sign-in to share. Existing links are paused.</p> :
      <form className="stack" onSubmit={e => { e.preventDefault(); void change(); }}>
        <Field label="Google account email">
          <input type="email" className="input" required autoComplete="off" value={email} placeholder="reader@example.com" onChange={e => setEmail(e.target.value)} />
        </Field>
        {type === "docs" && <>
          <Field label="Pages to share" hint={shares}>
            <Dropdown value={selection} onChange={setSelection} options={options} ariaLabel="Pages to share" />
          </Field>
          <label className="check-line"><input type="checkbox" checked={download} onChange={e => setDownload(e.target.checked)} />Allow ZIP download of these pages</label>
        </>}
        <div className="cluster"><button type="submit" className="btn btn-primary" disabled={busy} aria-disabled={!email.trim() || undefined}>Grant view access</button></div>
      </form>}
    {error && <p className="error-text" role="alert">{error}</p>}
    <h3 className="section-title">People with access</h3>
    {data && !data.grants.length && <p className="muted">No shared links yet.</p>}
    <GrantList grants={data?.grants || []} revoke={change} />
  </div>;
}

function GrantList({ grants, revoke }: { grants: Access[]; revoke: (id: string) => Promise<void> }) {
  return (
    <ul className="list share-list">
      {grants.map(g => <li className="row" key={g.id}>
        <span className="row-main">{g.email}
          <span className="row-meta">{g.project && g.project + " · "}{g.pageId ? "Page · " : g.type === "folder" ? "Drive folder · " : g.type === "project" ? "Project · " : ""}{g.title}{g.app && " · " + g.app}{g.download ? " · ZIP allowed" : " · View only"}</span>
        </span>
        <CopyButton label="Copy link" text={window.location.origin + "/shared?id=" + g.id} />
        <ConfirmButton className="btn btn-sm" question={"Revoke access for " + g.email + "?"} confirmLabel="Revoke" onConfirm={() => void revoke(g.id)}>Revoke</ConfirmButton>
      </li>)}
    </ul>
  );
}

export function GuestLinks() {
  const { data, failed, reload } = useFetched<{enabled: boolean; grants: Access[]}>("/api/shares");
  async function revoke(id: string) {
    const reply = await send("DELETE", "/api/shares?id=" + id);
    if (!reply.ok && reply.status !== 404) { toast(refusal("The link was not revoked.", reply), "error"); return; }      // as above
    toast("Access revoked.", "success");
    reload();
  }
  return <section className="panel stack">
    <header className="toolbar">
      <h2 className="section-title">Guest Portal</h2>
      <a className="btn btn-sm push-end" href="/shared" target="_blank" rel="noreferrer">Open Guest Portal</a>
    </header>
    <p>Use Share docs, Share project or Share folder on the item to give someone view access. Each link needs its own Google email match.</p>
    <p className="meta">Revoke all relevant links to remove access. A shared parent folder includes its subfolders. Workspace members keep their separate permissions.</p>
    {failed && <LoadFailed what="The links" line {...failed} />}
    {data === undefined ? <p role="status">Loading links…</p> : data && <>
      {!data.enabled && <p className="notice">Google sign-in is disabled. Links are paused.</p>}
      {data.grants.length ? <GrantList grants={data.grants} revoke={revoke} /> : <p className="muted">No shared links yet.</p>}
    </>}
  </section>;
}
