"use client";
import { useRouter } from "next/navigation";
import { useState, useEffect } from "react";
import { Plus } from "lucide-react";

/** Seed a starter mind-map so a new canvas isn't blank, then open it. */
const STARTER = {
  els: [
    { id: "root", kind: "rect", x: 0, y: 0, w: 220, h: 90, text: "App entry", path: "src/app/layout.tsx", tag: "shell" },
    { id: "api", kind: "rect", x: 320, y: 0, w: 220, h: 90, text: "REST API", path: "src/app/api/*", tag: "api" },
    { id: "store", kind: "cylinder", x: 320, y: 200, w: 220, h: 100, text: "DataStore", path: "src/lib/store", tag: "storage" },
    { id: "e1", kind: "arrow", from: "root", to: "api", anim: true },
    { id: "e2", kind: "arrow", from: "api", to: "store", anim: true },
  ],
};

export function NewFlow() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    const res = await fetch("/api/flows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Untitled mind-map", kind: "mindmap", scene: STARTER }),
    });
    if (res.ok) { const f = await res.json(); router.push(`/flow/${f.id}`); }
    else setBusy(false);
  }
  // right-click "New mind-map" action
  useEffect(() => { const h = () => create(); window.addEventListener("phd-new-flow", h); return () => window.removeEventListener("phd-new-flow", h); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <button className="btn btn-accent" onClick={create} disabled={busy}>
      <Plus size={16} /> {busy ? "Creating…" : "New mind-map"}
    </button>
  );
}
