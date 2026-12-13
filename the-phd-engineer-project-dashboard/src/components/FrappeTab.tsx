"use client";
import { useEffect, useState } from "react";
import { Lock, Package } from "lucide-react";
import { fmtTs } from "@/lib/fmt";

/*
  Frappe — the apps of this bench, as the device that has the bench reported them.

  >>> RULE: Frappe is the FRAMEWORK; ERPNext is a product built on it. A bench holds many apps;
  ONE of them is "the project" (`frappeApp`) and that choice scopes git, the prompt and the SOP.
  Stock apps (their remote is under github.com/frappe) are READ-ONLY — shown, never selectable.

  >>> WHY no bench commands, dev server or database tools here: they ran shell commands on
  whatever machine hosted the app. This dashboard is hosted; those belong in your terminal.
*/

interface App { name: string; version: string | null; branch: string | null; core: boolean; webUrl: string | null }
interface Facet { deviceName: string | null; at: string; bench: string | null; apps: App[]; sites: string[] }

export function FrappeTab({ projectId, frappeApp, onChange }: { projectId: string; framework?: string | null; frappeApp: string | null; benchPath?: string | null; onChange?: (app: string) => void }) {
  const [facet, setFacet] = useState<Facet | null | undefined>(undefined);
  const [current, setCurrent] = useState(frappeApp);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`/api/projects/${projectId}/facets/frappe`).then((r) => r.json()).then((d) => setFacet(d.facet ?? null)).catch(() => setFacet(null));
  }, [projectId]);

  async function choose(app: string) {
    setError("");
    const res = await fetch(`/api/projects/${projectId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ frappeApp: app }) });
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error || "Could not change the project app."); return; }
    setCurrent(app); onChange?.(app);
  }

  if (facet === undefined) return <p className="muted">Loading…</p>;
  if (!facet) {
    return (
      <div className="card pad empty">
        <p><strong>No bench has been reported yet.</strong></p>
        <p className="muted">On the machine that has the bench, run <code>phd link</code> in the bench folder, then <code>phd index</code>. Its apps and sites appear here.</p>
      </div>
    );
  }
  return (
    <div className="stack">
      <section className="card pad">
        <header className="row between">
          <h3 className="h3"><Package size={15} /> Apps</h3>
          <span className="muted small">from {facet.deviceName ?? "a device"} · {fmtTs(facet.at)}</span>
        </header>
        <ul className="list">
          {facet.apps.map((a) => (
            <li key={a.name} className="list-row row between">
              <span className="row wrap">
                <strong>{a.name}</strong>
                {a.version && <span className="chip">v{a.version}</span>}
                {a.branch && <span className="chip">{a.branch}</span>}
                {a.core && <span className="chip"><Lock size={11} /> stock — read-only</span>}
                {current === a.name && <span className="chip chip-ok">project app</span>}
              </span>
              {!a.core && current !== a.name && <button className="btn" onClick={() => void choose(a.name)}>Make it the project app</button>}
            </li>
          ))}
        </ul>
        {error && <p className="field-error" role="alert">{error}</p>}
      </section>
      {facet.sites.length > 0 && (
        <section className="card pad">
          <h3 className="h3">Sites</h3>
          <p className="row wrap">{facet.sites.map((s) => <span key={s} className="chip">{s}</span>)}</p>
        </section>
      )}
    </div>
  );
}
