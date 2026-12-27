"use client";
import { useState } from "react";
import type { FrappeFacet } from "@/lib/deviceData";
import { AppConnectionsPanel } from "./AppConnectionsPanel";
import { toast } from "./Toaster";
import { Badge } from "./ui/Badge";
import { EmptyState } from "./ui/EmptyState";
import { LoadFailed } from "./ui/LoadFailed";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";

/*
  Frappe — the apps of this bench, as the device that has the bench reported them.

  >>> RULE: Frappe is the FRAMEWORK; ERPNext is a product built on it. A bench holds many apps;
  ONE of them is "the project" (`frappeApp`) and that choice scopes git, the prompt and the SOP.
  Stock apps (their remote is under github.com/frappe) are read-only: shown, never selectable.

  >>> WHY the message after choosing speaks of the next session: this page cannot write to a computer.
  The rule in lib/standingRules.ts tells Claude, and the agent there says when the folder is missing.

  >>> WHY no bench commands, dev server or database tools: they ran shell commands on whatever
  machine hosted the app. This dashboard is hosted; those belong in your terminal.
*/

export function FrappeTab({ projectId, frappeApp, onChange }: { projectId: string; frappeApp: string | null; onChange?: (app: string) => void }) {
  const { data, failed } = useFetched<{ facet: FrappeFacet | null }>(`/api/projects/${projectId}/facets/frappe`);
  const [busy, setBusy] = useState(false);

  async function choose(app: string) {
    setBusy(true);
    const res = await fetch(`/api/projects/${projectId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ frappeApp: app }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
      toast(why || "The project app was not changed. Check the connection and try again.", "error");
      return;
    }
    toast(`${app} is the project app. If it has no .claude folder, Claude creates one in the next session on a linked computer.`, "success");
    onChange?.(app);
  }

  if (!data) return failed ? <LoadFailed what="The bench" {...failed} /> : <Spinner label="Loading the bench" />;
  const { facet } = data;
  if (!facet) {
    return (
      <div className="panel">
        <EmptyState title="No device has reported a bench for this project." body={<>Is it a whole bench? Run <code className="code">{"phd\u00a0index"}</code> in the bench folder. Is it one app alone? Then there is no list, and you find its connections on <strong>Overview</strong>.</>} />
      </div>
    );
  }

  return (
    <div className="stack">
      {failed && <LoadFailed what="The bench" {...failed} />}
      <section className="panel" aria-labelledby="frappe-apps">
        <header className="panel-header">
          <h2 id="frappe-apps" className="section-title">Apps</h2>
          <span className="meta">Reported <RelativeTime iso={facet.at} /> by {facet.deviceName ?? "a device"}</span>
        </header>
        <p className="hint">Claude keeps in-depth memory of an app in that app’s <code>.claude</code> folder, and what all apps share in the bench’s own <code>.claude</code> folder.</p>
        <ul className="list">
          {facet.apps.map((a) => (
            <li key={a.name} className="row">
              <span className="row-main">
                <span className="row-title">{a.name}</span>
                <span className="row-meta">
                  {a.version && <span>{a.version}</span>}
                  {a.branch && <span className="mono">{a.branch}</span>}
                  {a.core && <span>Stock app, read-only</span>}
                </span>
              </span>
              <span className="row-end">
                {frappeApp === a.name
                  ? <Badge tone="accent">Project app</Badge>
                  : !a.core && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void choose(a.name)}>Set as project app</button>}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {(facet.sites.length > 0 || facet.bench) && (
        <section className="panel" aria-labelledby="frappe-bench">
          <header className="panel-header"><h2 id="frappe-bench" className="section-title">Bench</h2></header>
          <dl className="facts">
            {facet.bench && <><dt>Folder on that device</dt><dd className="mono">{facet.bench}</dd></>}
            {facet.sites.length > 0 && <><dt>Sites</dt><dd>{facet.sites.join(", ")}</dd></>}
          </dl>
        </section>
      )}

      {/* Connections belong to an APP of the bench, so they are shown for the project app. */}
      {frappeApp && <AppConnectionsPanel projectId={projectId} app={frappeApp} />}
    </div>
  );
}
