"use client";
import { useEffect, useState } from "react";
import { Sparkles, Check, X, TriangleAlert, Server, ListChecks, Plus, Trash2, KeyRound } from "lucide-react";
import { Dropdown } from "./Dropdown";

/*
  New-Frappe-user onboarding: the chosen folder is EMPTY, so instead of an app picker we offer
  to set up a whole fresh bench. This panel is the guided, layman-friendly PREVIEW — it shows
  what's already installed (preflight), lets the user choose the version / ERPNext / site / their
  own apps, and shows the exact plan. It writes nothing; the actual install runs later behind an
  explicit confirmation (a bench setup is long + needs your password for MariaDB/Redis).
*/

type Prereq = { key: string; label: string; why: string; present: boolean; version: string | null; macInstall: string; linuxInstall: string; needsSudo: boolean };
type Preflight = { platform: string; prereqs: Prereq[]; latestStable: string };
type PlanStep = { title: string; cmd: string; note?: string; needsSudo?: boolean };
export type BootstrapChoices = { frappeBranch: string; erpnext: boolean; siteName: string; apps: { url: string; branch: string }[] };

export function FrappeBootstrap({ benchDir, value, onChange }: {
  benchDir: string;
  value: BootstrapChoices;
  onChange: (v: BootstrapChoices) => void;
}) {
  const [pf, setPf] = useState<Preflight | null>(null);
  const [plan, setPlan] = useState<PlanStep[]>([]);
  const set = (patch: Partial<BootstrapChoices>) => onChange({ ...value, ...patch });

  useEffect(() => {
    fetch("/api/system/frappe-preflight").then((r) => r.json()).then(setPf).catch(() => setPf(null));
  }, []);

  // Live plan preview (dry-run) whenever the options or folder change.
  useEffect(() => {
    if (!benchDir.trim()) { setPlan([]); return; }
    let cancelled = false;
    const t = setTimeout(() => {
      fetch("/api/system/frappe-preflight", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ benchDir, frappeBranch: value.frappeBranch, erpnext: value.erpnext, siteName: value.siteName, apps: value.apps.filter((a) => a.url.trim()) }),
      }).then((r) => r.json()).then((d) => { if (!cancelled) setPlan(d.plan || []); }).catch(() => {});
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [benchDir, value.frappeBranch, value.erpnext, value.siteName, value.apps]);

  const missing = (pf?.prereqs || []).filter((p) => !p.present);
  const installCmd = (p: Prereq) => pf?.platform === "linux" ? p.linuxInstall : p.macInstall;

  const VERSIONS = [
    { value: "version-15", label: "Latest stable (version-15) — recommended" },
    { value: "version-14", label: "version-14 (older LTS)" },
    { value: "develop", label: "develop (bleeding edge — not for production)" },
  ];

  return (
    <div className="card" style={{ padding: "1rem", display: "grid", gap: ".85rem", borderLeft: "3px solid var(--accent)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".45rem" }}>
        <Sparkles size={16} color="var(--accent)" />
        <strong>This folder is empty — set up a fresh Frappe bench here</strong>
      </div>
      <p className="muted" style={{ fontSize: ".78rem", margin: 0 }}>
        New to Frappe? No problem. Pick your options below and the app will install Frappe (and ERPNext), create a site, and add any of your own apps. Nothing runs until you confirm on the next step.
      </p>

      {/* preflight — what's already on this computer */}
      <div style={{ display: "grid", gap: ".3rem" }}>
        <span style={{ fontSize: ".8rem", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: ".35rem" }}><ListChecks size={14} /> What you already have</span>
        {!pf ? <span className="muted" style={{ fontSize: ".78rem" }}>Checking your computer…</span> : (
          <div style={{ display: "grid", gap: ".25rem" }}>
            {pf.prereqs.map((p) => (
              <div key={p.key} style={{ display: "flex", alignItems: "center", gap: ".45rem", fontSize: ".78rem" }} title={p.why}>
                {p.present ? <Check size={13} color="var(--ok)" /> : <X size={13} color="var(--warn)" />}
                <span style={{ fontWeight: 550 }}>{p.label}</span>
                {p.present ? <span className="muted">{p.version}</span> : <span className="muted">— not installed</span>}
              </div>
            ))}
          </div>
        )}
        {missing.length > 0 && (
          <div style={{ display: "grid", gap: ".3rem", padding: ".5rem .65rem", borderRadius: 8, background: "color-mix(in srgb, var(--warn) 8%, transparent)" }}>
            <span style={{ fontSize: ".74rem", display: "inline-flex", alignItems: "center", gap: ".35rem", color: "var(--warn)" }}><TriangleAlert size={12} /> A few things need installing first — run these in your terminal:</span>
            {missing.map((p) => (
              <div key={p.key} style={{ fontSize: ".72rem" }}>
                <code style={{ userSelect: "all" }}>{installCmd(p)}</code>{p.needsSudo && <span className="muted" style={{ marginLeft: ".35rem" }}>(asks for your password)</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* options */}
      <label style={{ display: "grid", gap: ".22rem" }}>
        <span style={{ fontSize: ".8rem", fontWeight: 600 }}>Frappe version</span>
        <span className="muted" style={{ fontSize: ".72rem" }}>Leave it on the latest stable unless you need a specific one. ERPNext will match.</span>
        <Dropdown value={value.frappeBranch} onChange={(v) => set({ frappeBranch: v })} options={VERSIONS} />
      </label>

      <label style={{ display: "flex", alignItems: "center", gap: ".5rem", cursor: "pointer" }}>
        <input type="checkbox" checked={value.erpnext} onChange={(e) => set({ erpnext: e.target.checked })} />
        <span style={{ fontSize: ".82rem", fontWeight: 550 }}>Include ERPNext</span>
        <span className="muted" style={{ fontSize: ".72rem" }}>The full business suite (accounting, inventory, HR…). Recommended.</span>
      </label>

      <label style={{ display: "grid", gap: ".22rem" }}>
        <span style={{ fontSize: ".8rem", fontWeight: 600 }}>Site name</span>
        <span className="muted" style={{ fontSize: ".72rem" }}>The local web address for your site. <code>dev.localhost</code> is fine to start.</span>
        <input className="input" placeholder="dev.localhost" value={value.siteName} onChange={(e) => set({ siteName: e.target.value })} />
      </label>

      {/* custom apps from the user's own repos */}
      <div style={{ display: "grid", gap: ".3rem" }}>
        <span style={{ fontSize: ".8rem", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: ".35rem" }}><KeyRound size={13} /> Your own apps (optional)</span>
        <span className="muted" style={{ fontSize: ".72rem" }}>Add a Frappe app from your own git repo. Private repos use the git account you&apos;ve saved in Settings.</span>
        {value.apps.map((a, i) => (
          <div key={i} style={{ display: "flex", gap: ".35rem" }}>
            <input className="input" placeholder="https://github.com/you/your-app" value={a.url} onChange={(e) => set({ apps: value.apps.map((x, j) => j === i ? { ...x, url: e.target.value } : x) })} style={{ flex: 1 }} />
            <input className="input" placeholder="branch" value={a.branch} onChange={(e) => set({ apps: value.apps.map((x, j) => j === i ? { ...x, branch: e.target.value } : x) })} style={{ width: 110 }} />
            <button type="button" className="btn btn-ghost" onClick={() => set({ apps: value.apps.filter((_, j) => j !== i) })} style={{ padding: ".3rem .45rem" }}><Trash2 size={13} /></button>
          </div>
        ))}
        <button type="button" className="btn btn-ghost" onClick={() => set({ apps: [...value.apps, { url: "", branch: "" }] })} style={{ justifySelf: "start", padding: ".25rem .5rem", fontSize: ".76rem" }}><Plus size={13} /> Add an app</button>
      </div>

      {/* plan preview */}
      {plan.length > 0 && (
        <div style={{ display: "grid", gap: ".3rem" }}>
          <span style={{ fontSize: ".8rem", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: ".35rem" }}><Server size={14} /> The plan ({plan.length} steps)</span>
          <ol style={{ margin: 0, paddingLeft: "1.1rem", display: "grid", gap: ".2rem" }}>
            {plan.map((s, i) => (
              <li key={i} style={{ fontSize: ".76rem" }}>
                <span style={{ fontWeight: 550 }}>{s.title}</span>
                {s.note && <span className="muted"> — {s.note}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
