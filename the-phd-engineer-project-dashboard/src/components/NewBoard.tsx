"use client";
import { useRouter } from "next/navigation";
import { useState, useEffect } from "react";
import { Plus } from "lucide-react";

export function NewBoard() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    const res = await fetch("/api/boards", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Untitled board" }),
    });
    if (res.ok) { const b = await res.json(); router.push(`/boards/${b.id}`); }
    else setBusy(false);
  }
  useEffect(() => { const h = () => create(); window.addEventListener("phd-new-board", h); return () => window.removeEventListener("phd-new-board", h); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <button className="btn btn-accent" onClick={create} disabled={busy}><Plus size={16} /> {busy ? "Creating…" : "New board"}</button>;
}
