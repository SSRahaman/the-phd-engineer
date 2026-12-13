import Link from "next/link";
import { Waypoints, Bot, FolderGit2 } from "lucide-react";
import { getStore } from "@/lib/store";
import { fmtTs } from "@/lib/fmt";

export const dynamic = "force-dynamic";

export default async function FlowList() {
  const store = await getStore();
  const [flows, projects] = await Promise.all([store.listFlows(), store.listProjects()]);
  // projectId → { name, ref } so each mind-map shows which project it belongs to.
  const proj = new Map(projects.map((p) => [p.id, { name: p.name, ref: p.ref }]));

  return (
    <div>
      <header style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Mind-maps</h1>
        <p className="muted" style={{ fontSize: ".85rem", display: "flex", alignItems: "center", gap: ".4rem" }}>
          <Bot size={14} /> Drawn by Claude (via the MCP tools) — you can open one to <strong>edit &amp; fine-tune</strong> it. New maps are created by Claude, not by hand.
        </p>
      </header>

      {flows.length === 0 ? (
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <Waypoints size={28} color="var(--muted)" />
          <p className="muted" style={{ marginTop: ".5rem" }}>No mind-maps yet — ask Claude to draw one for a project (it maps the connected files, tagged by feature).</p>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(250px,1fr))", gap: "1rem" }}>
          {flows.map((f) => {
            const p = f.projectId ? proj.get(f.projectId) : null;
            return (
              <Link key={f.id} href={`/flow/${f.id}`} className="card phd-drive-card" style={{ padding: "1rem", display: "block" }}>
                <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
                  <Waypoints size={18} color="var(--accent)" />
                  <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.title}</span>
                </div>
                <div className="muted" style={{ fontSize: ".75rem", marginTop: ".55rem", display: "flex", alignItems: "center", gap: ".4rem", flexWrap: "wrap" }}>
                  {p ? <span className="chip" style={{ fontSize: ".64rem" }}><FolderGit2 size={11} /> {p.name}</span>
                     : <span className="chip" style={{ fontSize: ".64rem" }}>no project</span>}
                  <span className="chip" style={{ fontSize: ".64rem" }}>{f.kind}</span>
                </div>
                <div className="muted" style={{ fontSize: ".7rem", marginTop: ".4rem" }}>updated {fmtTs(f.updatedAt)}</div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
