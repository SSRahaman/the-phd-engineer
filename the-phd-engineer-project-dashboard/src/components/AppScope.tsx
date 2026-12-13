"use client";
import { useEffect, useState } from "react";
import { Package } from "lucide-react";
import { Dropdown } from "./Dropdown";

/*
  The "which app am I looking at" control for a Frappe bench project.

  >>> WHY it lives here: a bench holds many apps, and SOP, prompts, tasks/issues, memory and
  docs are all scoped the same way (`?app=` / `app`). Every tab needing that choice would
  otherwise repeat the same fetch + state + dropdown, and they would drift apart (DRY —
  Pragmatic §7). One hook + one control keeps every tab asking the question identically.

  `app === ""` means the project/bench itself — never an app. Non-Frappe projects get an empty
  list, so callers simply render nothing.
*/

/** The apps in this project's bench (empty for a non-Frappe project, or for no project at all). */
export function useBenchApps(projectId: string | null): string[] {
  const [apps, setApps] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    // The cross-project board has no project — there is no bench to ask about, so skip the
    // request (asking for `/api/projects//frappe` on every render) but still settle to [].
    (projectId ? fetch(`/api/projects/${projectId}/frappe`) : Promise.resolve(null))
      .then((r) => (r?.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setApps(d?.isBench && Array.isArray(d.apps) ? d.apps.map((a: { name: string }) => a.name) : []); })
      .catch(() => { if (!cancelled) setApps([]); });
    return () => { cancelled = true; };
  }, [projectId]);
  return apps;
}

/** Renders nothing when the project has no bench — so a caller can drop it in unconditionally. */
export function AppScopePicker({ apps, value, onChange, noun }: {
  apps: string[];
  value: string;
  onChange: (v: string) => void;
  /** What is being scoped, for the helper line — e.g. "tasks & issues", "memory". */
  noun: string;
}) {
  if (apps.length === 0) return null;
  return (
    <div className="card" style={{ padding: ".6rem .8rem", marginBottom: "1rem", display: "flex", alignItems: "center", gap: ".6rem", flexWrap: "wrap" }}>
      <span style={{ fontSize: ".82rem", fontWeight: 550, display: "inline-flex", alignItems: "center", gap: ".35rem" }}>
        <Package size={14} /> Showing
      </span>
      <Dropdown value={value} onChange={onChange}
        options={[{ value: "", label: "the bench itself" }, ...apps.map((a) => ({ value: a, label: a }))]} />
      <span className="muted" style={{ fontSize: ".73rem" }}>
        {value
          ? <>The {noun} of <strong>{value}</strong> only — anything you add here belongs to it.</>
          : <>Each app in this bench keeps its own {noun} — pick one to see or add its own.</>}
      </span>
    </div>
  );
}
