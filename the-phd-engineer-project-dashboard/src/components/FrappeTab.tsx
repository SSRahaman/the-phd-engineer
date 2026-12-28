"use client";
import { useState } from "react";
import type { FrappeFacet } from "@/lib/deviceData";
import { AppApiPanel } from "./AppApiPanel";
import { AppConnectionsPanel } from "./AppConnectionsPanel";
import { refusal, send } from "./board/api";
import { ServicesTable, useServices } from "./ServicesTable";
import { toast } from "./Toaster";
import { EmptyState } from "./ui/EmptyState";
import { LoadFailed } from "./ui/LoadFailed";
import { useFetched } from "./ui/useFetched";

/*
  Frappe — the apps of this bench, as the device that has the bench reported them, each with its repository and the account
  that works on it (ServicesTable.tsx, #card1611).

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
  const apps = useServices(projectId, "apps");
  const [busy, setBusy] = useState(false);

  async function choose(app: string) {
    setBusy(true);
    const reply = await send("PATCH", `/api/projects/${projectId}`, { frappeApp: app });
    setBusy(false);
    if (!reply.ok) { toast(refusal("The project app was not changed.", reply), "error"); return; }
    toast(`${app} is the project app. If it has no .claude folder, Claude creates one in the next session on a linked computer.`, "success");
    onChange?.(app);
    apps.reload();
  }

  // No bench: a project that is one app has no apps to choose from, and still functions and DocTypes to show.
  if (apps.data?.rows.length === 0) {
    return (
      <AppApiPanel projectId={projectId} none={
        <div className="panel">
          <EmptyState title="No device has reported a bench for this project." body={<>Is it a whole bench? Run <code className="code">{"phd\u00a0index"}</code> in the bench folder. Is it one app alone? Run it in the folder of the app: its functions and DocTypes are shown here then. You find its connections on <strong>Overview</strong>.</>} />
        </div>
      } />
    );
  }
  const facet = data?.facet;

  return (
    <div className="stack">
      <section className="panel" aria-labelledby="frappe-apps">
        <header className="panel-header"><h2 id="frappe-apps" className="section-title">Apps</h2></header>
        <div className="stack">
          <p className="hint">Claude keeps in-depth memory of an app in that app’s <code>.claude</code> folder, and what all apps share in the bench’s own <code>.claude</code> folder.</p>
          <ServicesTable services={apps} action={(a) => !a.own && !a.stock && (
            <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Set as project app: ${a.name}`} onClick={() => void choose(a.name)}>Set as project app</button>
          )} />
        </div>
      </section>

      {failed && <LoadFailed what="The bench" {...failed} />}
      {facet && (facet.sites.length > 0 || facet.bench) && (
        <section className="panel" aria-labelledby="frappe-bench">
          <header className="panel-header"><h2 id="frappe-bench" className="section-title">Bench</h2></header>
          <dl className="facts">
            {facet.bench && <><dt>Folder on that device</dt><dd className="mono">{facet.bench}</dd></>}
            {facet.sites.length > 0 && <><dt>Sites</dt><dd>{facet.sites.join(", ")}</dd></>}
          </dl>
        </section>
      )}

      {/* Connections belong to an APP of the bench, so they are shown for the project app. */}
      {frappeApp && <AppConnectionsPanel projectId={projectId} app={frappeApp} only={apps.data ? apps.data.rows.filter((a) => !a.stock).length === 1 : undefined} />}

      <AppApiPanel projectId={projectId} />
    </div>
  );
}
