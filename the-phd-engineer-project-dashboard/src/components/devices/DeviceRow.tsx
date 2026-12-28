"use client";
import Link from "next/link";
import { Fragment, useState } from "react";
import { plural } from "@/lib/fmt";
import { useRefresh } from "@/lib/useRefresh";
import { failure, send } from "@/components/board/api";
import { ConfirmButton } from "@/components/ConfirmButton";
import { useRuntime } from "@/components/RuntimeProvider";
import { toast } from "@/components/Toaster";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { canManageDevice } from "./canManage";

/*
  One device on the Devices list: its facts, the folders it linked to projects, rename, remove.

  >>> RULE: removing a device revokes its token in the same step — the machine is signed out and
  can no longer sync. The sessions it already sent stay; they are history. The confirm step says
  the first part, because that is the part that cannot be seen from here afterwards.
  An access key can serve several computers and belongs to the first of them. So the key of a removed
  one can stay, or go and sign the others out. A window says either. It is no toast: the person has
  to do something about it.

  >>> RULE: Rename and Remove are shown only to someone who may use them — the person the device
  belongs to, or a workspace owner (see canManage.ts). The server still decides.
*/

export interface DeviceRowData {
  id: string;
  name: string;
  offline?: boolean;
  hostname: string | null;
  platform: string | null;
  agentVersion: string | null;
  /** Does it look for changes while nobody works? null (or left out) = it did not say, so nothing is shown. */
  backgroundSync?: boolean | null;
  update: string | null;
  lastSeenAt: string;
  /** Sessions this device wrote to, among the newest the page looked at. */
  /** null: they could not be counted */
  sessions: number | null;
  folders: { projectId: string; projectName: string; path: string }[];
  /** The person the device belongs to; null = nobody (made on an open local dashboard). Left out → not known here, so the buttons are shown and the server decides. */
  userId?: string | null;
}

const PLATFORM: Record<string, string> = { darwin: "macOS", linux: "Linux", win32: "Windows" };

/** What the server says of an access key when a device is removed: `keyThatStays` and `signedOutWith` in lib/devices.ts. */
interface Removed { openKey?: string | null; alsoOut?: string[] }

export function DeviceRow({ device: d }: { device: DeviceRowData }) {
  const refresh = useRefresh();
  const viewer = useRuntime();
  const canManage = canManageDevice(viewer, d.userId);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(d.name);
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<Removed | null>(null);

  async function changeAvailability() {
    setBusy(true);
    const reply = await send("PATCH", `/api/devices/${d.id}`, { offline: !d.offline });
    setBusy(false);
    if (!reply.ok) { toast(failure("Could not change device status.", reply), "error"); return; }
    refresh();
  }

  async function rename() {
    const next = name.trim();
    if (!next || next === d.name) { setRenaming(false); return; }
    setBusy(true);
    const reply = await send("PATCH", `/api/devices/${d.id}`, { name: next });
    setBusy(false);
    if (!reply.ok) { toast(failure("The device was not renamed.", reply), "error"); return; }
    setRenaming(false);
    refresh();
  }
  async function remove() {
    setBusy(true);
    const reply = await send<Removed>("DELETE", `/api/devices/${d.id}`);
    setBusy(false);
    if (!reply.ok && reply.status !== 404) { toast(failure("The device was not removed.", reply), "error"); return; }      // 404: it is gone, as this person wanted
    if (reply.data?.openKey || reply.data?.alsoOut?.length) { setRemoved(reply.data); return; }   // the list is read again when the window closes
    toast(`${d.name} was removed and signed out.`, "success");
    refresh();
  }
  const seen = () => { setRemoved(null); refresh(); };
  const openKey = removed?.openKey, alsoOut = removed?.alsoOut ?? [];
  // Tokens lists one's own keys. An owner finds the key of somebody else beside that person.
  const others = viewer.authRequired && !!d.userId && d.userId !== viewer.user?.id;

  return (
    <li className="row row-top">
      <span className="row-main">
        <span className="row-title">{d.name}{d.offline && " · Marked offline"}</span>
        <span className="row-meta">
          {d.platform && <span>{PLATFORM[d.platform] ?? d.platform}</span>}
          {d.hostname && d.hostname !== d.name && <span>{d.hostname}</span>}
          {d.sessions !== null && <span>{plural(d.sessions, "session")}</span>}
          {d.agentVersion && <span>Agent {d.agentVersion}</span>}
          {typeof d.backgroundSync === "boolean" && <span>{d.backgroundSync ? "Background sync on" : "Background sync off"}</span>}
          {canManage && d.update && <Link href="/connect#agent" className="link">Update to {d.update} in Connect</Link>}
        </span>
        {d.folders.length === 0 ? <span className="meta row-detail">No folder linked to a project.</span> : (
          <dl className="facts row-detail">
            {d.folders.map((f) => (
              <Fragment key={f.projectId}>
                <dt><Link className="link" href={`/projects/${f.projectId}`}>{f.projectName}</Link></dt>
                <dd className="mono">{f.path}</dd>
              </Fragment>
            ))}
          </dl>
        )}
      </span>
      <span className="row-end">
        <span>Seen <RelativeTime iso={d.lastSeenAt} /></span>
        {canManage && <>
          <button type="button" className="btn btn-sm" disabled={busy} title="Pause or resume this device across all linked projects" onClick={() => void changeAvailability()}>{d.offline ? "Resume device" : "Mark offline"}</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setName(d.name); setRenaming(true); }} aria-label={`Rename ${d.name}`}>Rename</button>
          <ConfirmButton className="btn btn-sm btn-ghost btn-danger" question="Sign this device out and remove it?" confirmLabel="Remove device" disabled={busy}
            onConfirm={() => void remove()} aria-label={`Remove ${d.name}`}>
            Remove
          </ConfirmButton>
        </>}
      </span>
      <Dialog open={removed !== null} onClose={seen} title={openKey ? `${d.name} is not signed out yet` : "Other computers are signed out too"}
        footer={<>
          {openKey && <Link href={`/access?tab=${others ? "people" : "tokens"}`} className="btn btn-primary">{others ? "Open People" : "Open Tokens"}</Link>}
          <button type="button" className={openKey ? "btn" : "btn btn-primary"} onClick={seen}>Close</button>
        </>}>
        <div className="stack">
          {openKey && <p>{d.name} is off the list of devices. It signed in with the token “{openKey}”, and that token still works, because another computer can be using it. Revoke it under {others ? "Access → People, with Sign-ins beside the person" : "Access → Tokens"}. After that, every computer with this token has to sign in again.</p>}
          {alsoOut.length > 0 && <p>{!openKey && `${d.name} was removed and signed out. `}A token that belonged to it is revoked now. These computers used the same token: {alsoOut.join(", ")}. Run <code className="code">phd login</code> there to sign in again.</p>}
        </div>
      </Dialog>
      {canManage && <Dialog open={renaming} onClose={() => setRenaming(false)} title="Rename device"
        footer={<>
          <button type="submit" form={`rename-${d.id}`} className="btn btn-primary" disabled={busy || !name.trim()}>Save</button>
          <button type="button" className="btn" onClick={() => setRenaming(false)}>Cancel</button>
        </>}>
        <form id={`rename-${d.id}`} onSubmit={(e) => { e.preventDefault(); void rename(); }}>
          <Field label="Name">
            <input className="input" data-autofocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </form>
      </Dialog>}
    </li>
  );
}
