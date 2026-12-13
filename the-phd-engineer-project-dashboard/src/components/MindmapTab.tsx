"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Waypoints, ArrowUpRight, Plus, Trash2, Loader2 } from "lucide-react";
import Link from "next/link";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";
import { fmtTs } from "@/lib/fmt";

/*
  A project's mind-maps. Claude draws them (phd_create_flow / the auto dependency map) AND the user
  can now create, open, edit and delete them (user directive — full permission).

  >>> RULE: a mind-map is created HERE, from inside its project, never from the global list — so it
  always carries its origin project and shows that project's tag wherever it's listed. A brand-new
  map is seeded with one node because a scene must have at least one element (lib/flow/scene.ts).
*/

interface Flow { id: string; projectId: string | null; title: string; kind: string; updatedAt: string }

export function MindmapTab({ projectId, depFlowId }: { projectId: string; depFlowId: string | null }) {
  const [flows, setFlows] = useState<Flow[] | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  const load = () => fetch(`/api/flows?projectId=${projectId}`).then((r) => r.json()).then(setFlows).catch(() => setFlows([]));
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [projectId]);

  async function create() {
    const name = title.trim() || "Untitled mind-map";
    setBusy(true);
    const res = await fetch("/api/flows", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: name, kind: "mindmap", projectId,   // ← the origin project: this is what tags the map
        scene: { els: [{ id: "n1", kind: "sticky", x: 0, y: 0, w: 220, h: 90, text: name }] },
      }),
    });
    setBusy(false);
    if (!res.ok) { toast((await res.json().catch(() => ({}))).error || "Could not create the mind-map.", "error"); return; }
    const f: Flow = await res.json();
    toast("Mind-map created — opening it.", "success");
    router.push(`/flow/${f.id}`);
  }

  async function remove(f: Flow) {
    const res = await fetch(`/api/flows/${f.id}`, { method: "DELETE" });
    if (res.ok) { setFlows((p) => (p ?? []).filter((x) => x.id !== f.id)); toast(`Deleted “${f.title}”.`, "success"); }
    else toast("Could not delete it.", "error");
  }

  if (!flows) return <p className="muted" style={{ fontSize: ".85rem" }}>Loading mind-maps…</p>;

  return (
    <div>
      {/* Create — always from inside the project, so the map is tagged to it. */}
      <div className="card" style={{ padding: ".7rem .85rem", marginBottom: "1rem", display: "flex", gap: ".5rem", alignItems: "center", flexWrap: "wrap" }}>
        <Waypoints size={16} color="var(--accent)" />
        <input className="input" placeholder="New mind-map title — e.g. “Payments flow”" value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") create(); }}
          style={{ flex: "1 1 260px", minWidth: 0, fontSize: ".85rem" }} />
        <button className="btn btn-accent" onClick={create} disabled={busy}>
          {busy ? <Loader2 size={15} className="spin" /> : <Plus size={15} />} New mind-map
        </button>
        <span className="muted" style={{ fontSize: ".72rem", flexBasis: "100%" }}>
          Created here, it belongs to <strong>this project</strong> and carries its tag everywhere it&apos;s listed. Claude can draw maps too — open any map to edit &amp; fine-tune it.
        </span>
      </div>

      {flows.length === 0 ? (
        <div className="card" style={{ padding: "1.6rem", textAlign: "center" }}>
          <Waypoints size={26} color="var(--muted)" />
          <p className="muted" style={{ marginTop: ".5rem", fontSize: ".85rem" }}>No mind-map yet — create one above, ask Claude to draw one, or re-index to auto-generate the dependency map.</p>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: "1rem" }}>
          {flows.map((f) => (
            <div key={f.id} className="card phd-drive-card" style={{ padding: "1rem", position: "relative" }}>
              <Link href={`/flow/${f.id}`} style={{ display: "block" }}>
                <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
                  <Waypoints size={18} color="var(--accent)" />
                  <span style={{ fontWeight: 600, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.title}</span>
                  <ArrowUpRight size={14} className="muted" />
                </div>
                <div className="muted" style={{ fontSize: ".72rem", marginTop: ".5rem", display: "flex", gap: ".4rem", alignItems: "center", flexWrap: "wrap" }}>
                  <span className="chip" style={{ fontSize: ".62rem" }}>{f.kind}</span>
                  {f.id === depFlowId && <span className="chip" style={{ fontSize: ".62rem" }}>auto dependency map</span>}
                  <span>updated {fmtTs(f.updatedAt)}</span>
                </div>
              </Link>
              <div style={{ marginTop: ".5rem", display: "flex", justifyContent: "flex-end" }}>
                <ConfirmButton className="btn btn-ghost" style={{ padding: ".15rem .4rem", fontSize: ".72rem" }}
                  question={`Delete “${f.title}”? This can't be undone.`} confirmLabel="Delete" onConfirm={() => remove(f)}>
                  <Trash2 size={13} color="var(--danger)" />
                </ConfirmButton>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
