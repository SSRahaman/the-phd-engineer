"use client";
import { useState } from "react";
import { ConfirmButton } from "../ConfirmButton";
import { toast } from "../Toaster";
import { EmptyState } from "../ui/EmptyState";
import { RelativeTime } from "../ui/RelativeTime";
import { explain, request } from "../auth/api";
import { permissionLabel } from "../auth/permissions";
import { Section } from "./Section";
import type { AccessToken, ConnectedApp } from "./types";
import { useAccessList } from "./useAccessList";

/**
 * Apps connected through the consent screen (MCP clients) that still hold a grant.
 *
 * >>> WHY the permission is sometimes missing: the clients list does not carry what was granted.
 * It is read from the app's live access token in the token list — and an access token lives one
 * hour, so an app that has not called in since then has none to read it from. A row then shows
 * no permission rather than a guessed one.
 */
export function AppsTab() {
  const apps = useAccessList<{ clients: ConnectedApp[]; complete?: boolean }>("/api/access/clients");
  const tokens = useAccessList<{ tokens: AccessToken[] }>("/api/access/tokens");
  const [failure, setFailure] = useState("");
  const list = apps.data?.clients ?? [];
  const granted = new Map<string, string[]>();
  for (const t of tokens.data?.tokens ?? []) if (t.kind === "oauth_access" && t.clientId) granted.set(t.clientId, t.scopes);

  async function disconnect(app: ConnectedApp) {
    const r = await request("DELETE", `/api/access/clients/${encodeURIComponent(app.clientId)}`);
    if (!r.ok && r.status !== 404) { setFailure(explain(r, `${app.name} was not disconnected.`)); return; }      // 404: disconnected already, as this person wanted
    setFailure("");
    toast(`Disconnected ${app.name}.`, "success");
    apps.reload();
  }

  return (
    <Section title="Connected apps" what="The connected apps" loaded={apps.loaded} failed={apps.failed} failure={failure} isEmpty={list.length === 0}
      empty={<EmptyState title="No app is connected." body="An app appears here after you allow it on the consent screen." />}>
      <ul className="list">
        {list.map((app) => {
          const scopes = granted.get(app.clientId);
          return (
            <li key={app.clientId} className="row">
              <span className="row-main">
                <span className="row-title">{app.name}</span>
                <span className="row-meta">
                  {app.redirectHosts.length > 0 && <span className="ref">{app.redirectHosts.join(", ")}</span>}
                  {scopes && <span>{permissionLabel(scopes)}</span>}
                  <span>Connected <RelativeTime iso={app.createdAt} /></span>
                  <span>{app.lastUsedAt ? <>Last used <RelativeTime iso={app.lastUsedAt} /></> : "Never used"}</span>
                </span>
              </span>
              <span className="row-end">
                <ConfirmButton className="btn btn-sm btn-danger" question="Disconnect this app?" confirmLabel="Disconnect" onConfirm={() => void disconnect(app)}>Disconnect</ConfirmButton>
              </span>
            </li>
          );
        })}
      </ul>
      {/* the server stops reading past its listing bound (lib/auth/tokens.ts) and says so */}
      {apps.data?.complete === false && <p className="muted">Not every app may be listed: there are more than 50,000 app grants, and the list stops there.</p>}
    </Section>
  );
}
