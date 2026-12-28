"use client";
import { useState } from "react";
import { plural } from "@/lib/fmt";
import { ConfirmButton } from "../ConfirmButton";
import { toast } from "../Toaster";
import { Badge } from "../ui/Badge";
import { RelativeTime } from "../ui/RelativeTime";
import { explain, request } from "../auth/api";
import { Section } from "./Section";
import type { BrowserSession } from "./types";
import { useAccessList } from "./useAccessList";

/**
 * The browsers this person is signed in on.
 *
 * >>> Signing THIS browser out ends the session the page itself is using, so it finishes with a
 * full navigation to /login — the shell around the page still believes someone is signed in.
 */
export function SessionsTab() {
  const { data, failed, loaded, reload } = useAccessList<{ sessions: BrowserSession[]; more?: boolean }>("/api/access/sessions");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState("");
  // This browser first, then the most recently seen.
  const sessions = [...(data?.sessions ?? [])].sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.localeCompare(a.lastSeenAt));
  const others = sessions.filter((s) => !s.current).length + (data?.more ? 1 : 0);

  async function signOut(s: BrowserSession) {
    if (busy) return;
    setBusy(s.sid);
    const r = await request("DELETE", `/api/access/sessions/${encodeURIComponent(s.sid)}`);
    if (!r.ok && r.status !== 404) { setBusy(""); setFailure(explain(r, "That browser was not signed out.")); return; }      // 404: signed out already, as this person wanted
    if (s.current) { window.location.assign("/login"); return; }
    setBusy(""); setFailure("");
    toast(`Signed out ${s.label}.`, "success");
    reload();
  }

  async function signOutOthers() {
    const r = await request<{ ended: number }>("DELETE", "/api/access/sessions");
    if (!r.ok) { setFailure(explain(r, "The other browsers were not signed out.")); return; }
    setFailure("");
    toast(`Signed out ${plural(r.data?.ended ?? 0, "other browser")}.`, "success");
    reload();
  }

  return (
    <Section title="Browser sessions" what="The browser sessions" loaded={loaded} failed={failed} failure={failure} isEmpty={sessions.length === 0}
      action={<ConfirmButton className="btn" disabled={others === 0} question="Sign out every other browser?" confirmLabel="Sign out" onConfirm={() => void signOutOthers()}>Sign out everywhere else</ConfirmButton>}
      empty={<p className="muted">No browser is signed in.</p>}>
      <ul className="list">
        {sessions.map((s) => (
          <li key={s.sid} className="row">
            <span className="row-main">
              <span className="row-title cluster">{s.label}{s.current && <Badge>This browser</Badge>}</span>
              <span className="row-meta">
                {s.ip ? <span className="ref">{s.ip}</span> : <span>Address not recorded</span>}
                <span>Signed in <RelativeTime iso={s.createdAt} /></span>
                <span>Last seen <RelativeTime iso={s.lastSeenAt} /></span>
              </span>
            </span>
            <span className="row-end">
              <button type="button" className="btn btn-sm" disabled={busy === s.sid} onClick={() => void signOut(s)}>Sign out</button>
            </span>
          </li>
        ))}
      </ul>
      {data?.more && <p className="muted">Only the {sessions.length} most recently used browsers are listed. Sign out everywhere else ends every one of them, listed or not.</p>}
    </Section>
  );
}
