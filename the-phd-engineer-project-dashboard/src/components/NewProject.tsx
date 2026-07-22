"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus } from "lucide-react";

export function NewProject() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function create() {
    if (!name.trim()) return;
    setBusy(true); setError("");
    const res = await fetch("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: name.trim(), rootPath: rootPath.trim() || undefined }),
    });
    setBusy(false);
    if (res.ok) { setName(""); setRootPath(""); router.refresh(); }
    else setError((await res.json().catch(() => ({}))).error || "could not create project");
  }
  return (
    <div className="card" style={{ padding: "1rem", display: "grid", gap: ".5rem", maxWidth: 520 }}>
      <input className="input" placeholder="Project name (must be unique)" value={name} onChange={(e) => { setName(e.target.value); setError(""); }} />
      <input className="input" placeholder="Codebase root path (optional) — e.g. ~/code/my-app" value={rootPath} onChange={(e) => setRootPath(e.target.value)} />
      {error && <div style={{ color: "var(--danger)", fontSize: ".8rem" }}>{error}</div>}
      <button className="btn btn-accent" onClick={create} disabled={busy} style={{ justifySelf: "start" }}><Plus size={15} /> {busy ? "Adding…" : "Add project"}</button>
    </div>
  );
}
