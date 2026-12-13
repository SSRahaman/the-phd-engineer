"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus } from "lucide-react";
import { Dropdown } from "./Dropdown";
import { FRAMEWORKS } from "@/lib/frameworks";

/*
  New project — a name and what it is built on. That is all the server needs.

  >>> WHY there is no folder field: the dashboard is hosted; the code is on your machines, and
  each machine keeps it somewhere different. A folder is tied to the project FROM that machine
  (`phd link`, run in the folder) — the step shown right after creating. So a project can be
  created from a phone and linked later.
  >>> RULE: Frappe is the FRAMEWORK; ERPNext is a product built on it — never one choice.
*/
export function NewProject() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [framework, setFramework] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true); setError("");
    const res = await fetch("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: name.trim(), framework: framework || undefined, repoUrl: repoUrl.trim() || undefined }),
    });
    setBusy(false);
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error || "Could not create the project."); return; }
    const project = (await res.json()) as { id: string };
    router.push(`/projects/${project.id}?new=1`);
    router.refresh();
  }

  return (
    <form className="card form-card" onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <label className="field">
        <span className="field-label">Name</span>
        <input className="input" placeholder="Checkout service" value={name} onChange={(e) => { setName(e.target.value); setError(""); }} autoComplete="off" />
      </label>
      <label className="field">
        <span className="field-label">Built on</span>
        <Dropdown value={framework} onChange={setFramework} options={[{ value: "", label: "Not set" }, ...FRAMEWORKS]} />
      </label>
      <label className="field">
        <span className="field-label">Repository <span className="muted">(optional)</span></span>
        <input className="input" placeholder="https://github.com/you/checkout" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} autoComplete="off" inputMode="url" />
        <span className="field-hint">A folder opened in Claude Code is matched to this project by its git remote.</span>
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-accent" type="submit" disabled={busy || !name.trim()} style={{ justifySelf: "start" }}>
        <Plus size={15} /> {busy ? "Adding…" : "Add project"}
      </button>
    </form>
  );
}
