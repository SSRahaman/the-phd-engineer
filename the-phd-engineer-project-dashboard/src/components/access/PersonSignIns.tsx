"use client";
import { useState, type ReactNode } from "react";
import { fmtDate, plural } from "@/lib/fmt";
import { ConfirmButton } from "../ConfirmButton";
import { toast } from "../Toaster";
import { Badge } from "../ui/Badge";
import { Drawer } from "../ui/Drawer";
import { LoadFailed } from "../ui/LoadFailed";
import { RelativeTime } from "../ui/RelativeTime";
import { Spinner } from "../ui/Spinner";
import { explain, request } from "../auth/api";
import type { AccessToken, BrowserSession, Person } from "./types";
import { useAccessList } from "./useAccessList";

/**
 * One person's sign-ins, for an owner (People → Sign-ins): the browsers they are signed in on, the
 * computers signed in with `phd login` and the tokens they made, each with its way out.
 *
 * >>> The server decides who may see this (`/api/access/sessions?user=` and `tokens?all=1` need the
 * admin permission); the People tab, where this opens, is only offered to owners.
 * >>> On your own row "every browser" keeps the one you are using (the server's own-sessions path),
 * so an owner cannot sign themself out of the page by accident.
 */
export function PersonSignIns({ person, self, onClose }: { person: Person | null; self: boolean; onClose: () => void }) {
  return (
    <Drawer open={person !== null} onClose={onClose} title={person ? `Sign-ins of ${person.name}` : "Sign-ins"}>
      {person && <Lists person={person} self={self} />}
    </Drawer>
  );
}

function Lists({ person, self }: { person: Person; self: boolean }) {
  const q = self ? "" : `?user=${encodeURIComponent(person.id)}`;
  const sessions = useAccessList<{ sessions: BrowserSession[]; more?: boolean }>(`/api/access/sessions${q}`);
  const tokens = useAccessList<{ tokens: AccessToken[] }>("/api/access/tokens?all=1");
  const [failure, setFailure] = useState("");
  const browsers = sessions.data?.sessions ?? [];
  const theirs = (tokens.data?.tokens ?? []).filter((t) => t.userId === person.id);
  const others = browsers.filter((s) => !(self && s.current)).length + (sessions.data?.more ? 1 : 0);

  async function signOut(s: BrowserSession) {
    const r = await request("DELETE", `/api/access/sessions/${encodeURIComponent(s.sid)}${q}`);
    if (!r.ok && r.status !== 404) { setFailure(explain(r, "That browser was not signed out.")); return; }      // 404: signed out already, as this person wanted
    // A full navigation, not a router push: the shell around this page still believes someone is signed in.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    if (self && s.current) { window.location.assign("/login"); return; }
    setFailure("");
    toast(`Signed ${person.name} out of ${s.label}.`, "success");
    sessions.reload();
  }

  async function signOutAll() {
    const r = await request<{ ended: number }>("DELETE", `/api/access/sessions${q}`);
    if (!r.ok) { setFailure(explain(r, "The browsers were not signed out.")); return; }
    setFailure("");
    toast(`Signed ${person.name} out of ${plural(r.data?.ended ?? 0, "browser")}.`, "success");
    sessions.reload();
  }

  async function revoke(t: AccessToken) {
    const r = await request("DELETE", `/api/access/tokens/${encodeURIComponent(t.tid)}`);
    if (!r.ok && r.status !== 404) { setFailure(explain(r, `${t.name} was not revoked.`)); return; }      // the same
    setFailure("");
    toast(`Revoked ${t.name}. ${t.kind === "device" ? "It" : "Whatever used it"} has to sign in again.`, "success");
    tokens.reload();
  }

  return (
    <div className="stack-lg">
      {failure && <p className="error-text" role="alert">{failure}</p>}
      <section className="stack-sm" aria-labelledby="person-browsers">
        <div className="panel-header">
          <h3 id="person-browsers" className="section-title">Browsers</h3>
          <ConfirmButton className="btn btn-sm" disabled={others === 0} confirmLabel="Sign out" onConfirm={() => void signOutAll()}
            question={self ? "Sign out every other browser?" : `Sign ${person.name} out of every browser?`}>
            {self ? "Sign out everywhere else" : "Sign out of every browser"}
          </ConfirmButton>
        </div>
        {sessions.failed && <LoadFailed what="The browsers" line {...sessions.failed} />}
        {!sessions.loaded ? <p className="cluster muted"><Spinner /> Loading</p>
          : sessions.failed && !sessions.failed.stale ? null
          : browsers.length === 0 ? <p className="muted">Not signed in on any browser.</p>
          : (
            <ul className="list">
              {browsers.map((s) => (
                <li key={s.sid} className="row">
                  <span className="row-main">
                    <span className="row-title cluster">{s.label}{s.current && <Badge>This browser</Badge>}</span>
                    <span className="row-meta">
                      {s.ip ? <span className="ref">{s.ip}</span> : <span>Address not recorded</span>}
                      <span>Signed in <RelativeTime iso={s.createdAt} /></span>
                      <span>Last seen <RelativeTime iso={s.lastSeenAt} /></span>
                      <span>Ends {fmtDate(s.expiresAt)}</span>
                    </span>
                  </span>
                  <span className="row-end">
                    <button type="button" className="btn btn-sm" onClick={() => void signOut(s)}>Sign out</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        {sessions.data?.more && <p className="muted">Only the {browsers.length} most recently used browsers are listed. Signing out of every browser ends every one of them.</p>}
      </section>

      <section className="stack-sm" aria-labelledby="person-devices">
        <h3 id="person-devices" className="section-title">Devices</h3>
        {tokens.failed && <LoadFailed what="The devices and tokens" line {...tokens.failed} />}
        {!tokens.loaded ? <p className="cluster muted"><Spinner /> Loading</p>
          : tokens.failed && !tokens.failed.stale ? null
          : <Tokens rows={theirs.filter((t) => t.kind === "device")} since="Approved" question="Revoke this device?" onRevoke={revoke}
              empty={<>No computer is signed in with <code className="code">phd login</code>.</>} />}
      </section>

      {tokens.data && <section className="stack-sm" aria-labelledby="person-tokens">
        <h3 id="person-tokens" className="section-title">Tokens</h3>
        <Tokens rows={theirs.filter((t) => t.kind === "api")} since="Created" question="Revoke this token?" onRevoke={revoke} empty="No tokens." />
      </section>}
    </div>
  );
}

function Tokens({ rows, since, question, empty, onRevoke }: { rows: AccessToken[]; since: string; question: string; empty: ReactNode; onRevoke: (t: AccessToken) => Promise<void> }) {
  if (rows.length === 0) return <p className="muted">{empty}</p>;
  return (
    <ul className="list">
      {rows.map((t) => (
        <li key={t.tid} className="row">
          <span className="row-main">
            <span className="row-title">{t.name}</span>
            <span className="row-meta">
              <span>{since} <RelativeTime iso={t.createdAt} /></span>
              <span>{t.lastUsedAt ? <>Last used <RelativeTime iso={t.lastUsedAt} /></> : "Never used"}</span>
            </span>
          </span>
          <span className="row-end">
            <ConfirmButton className="btn btn-sm btn-danger" question={question} confirmLabel="Revoke" onConfirm={() => void onRevoke(t)}>Revoke</ConfirmButton>
          </span>
        </li>
      ))}
    </ul>
  );
}
