"use client";
import { RelativeTime } from "../ui/RelativeTime";
import { Section } from "./Section";
import type { AuditEntry } from "./types";
import { useAccessList } from "./useAccessList";

/** The audit trail's dotted verbs, as what happened. An unknown one is shown as it is, in mono. */
const EVENT: Record<string, string> = {
  "login.ok": "Signed in",
  "login.fail": "Sign-in failed",
  "login.refused": "Sign-in refused",
  "login.paused": "Password sign-in paused",
  "workspace.claim": "Claimed the workspace",
  "user.create": "Account created",
  "user.link": "Linked a sign-in provider",
  "user.update": "Changed a person",
  "user.delete": "Removed a person",
  "password.change": "Changed their password",
  "session.end_others": "Signed out other browsers",
  "session.end": "Signed a person out of a browser",
  "session.end_all": "Signed a person out of every browser",
  "signin.settings": "Changed how people sign in",
  "token.create": "Created a token",
  "token.revoke": "Revoked a token",
  "invite.create": "Invited a person",
  "invite.delete": "Revoked an invitation",
  "device.approve": "Approved a device",
  "device.deny": "Denied a device",
  "device.remove": "Removed a device",
  "oauth.consent": "Connected an app",
  "oauth.disconnect": "Disconnected an app",
  "oauth.refresh_reuse": "Revoked an app's grant",
  "git.account": "Changed a Git account",
  "backup.download": "Started a backup download",
  "backup.done": "Finished a backup download",
  "backup.broken": "A backup download broke off",
  "backup.credentials": "Made a credentials file",
};
const LIMIT = 200;

/** The security log (owners only): who did what to access, newest first. Read-only. */
export function AuditTab() {
  const { data, error, loaded, reload } = useAccessList<{ entries: AuditEntry[] }>(`/api/access/audit?limit=${LIMIT}`);
  const entries = data?.entries ?? [];
  return (
    <Section title="Audit" loaded={loaded} error={error} onRetry={reload} isEmpty={entries.length === 0} empty={<p className="muted">Nothing has been recorded yet.</p>}
      action={entries.length >= LIMIT ? <span className="meta">Latest {LIMIT} entries</span> : undefined}>
      <div className="table-card">
        <table className="table">
          <thead>
            <tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">Address</th></tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td className="cell-quiet" data-label="When"><RelativeTime iso={e.at} /></td>
                <td data-label="Who">{e.actor ?? <span className="muted">Not signed in</span>}</td>
                <td data-label="What">
                  {EVENT[e.event] ?? <span className="mono">{e.event}</span>}
                  {e.detail && <span className="muted"> · {e.detail}</span>}
                </td>
                <td className="cell-quiet" data-label="Address">{e.ip && <span className="mono">{e.ip}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
