import Link from "next/link";
import { Waypoints } from "lucide-react";
import { getStore } from "@/lib/store";
import { NewFlow } from "@/components/NewFlow";

export const dynamic = "force-dynamic";

export default async function FlowList() {
  const flows = await (await getStore()).listFlows();
  return (
    <div>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1.25rem" }}>
        <div>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Mind-maps</h1>
          <p className="muted" style={{ fontSize: ".85rem" }}>Connected file paths & architecture, tagged by feature.</p>
        </div>
        <NewFlow />
      </header>

      {flows.length === 0 ? (
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <Waypoints size={28} color="var(--muted)" />
          <p className="muted" style={{ marginTop: ".5rem" }}>No mind-maps yet. Create one, or let Claude draw it via the MCP tools.</p>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: "1rem" }}>
          {flows.map((f) => (
            <Link key={f.id} href={`/flow/${f.id}`} className="card" style={{ padding: "1rem", display: "block" }}>
              <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
                <Waypoints size={18} color="var(--accent)" />
                <span style={{ fontWeight: 600 }}>{f.title}</span>
              </div>
              <div className="muted" style={{ fontSize: ".75rem", marginTop: ".5rem" }}>
                <span className="chip">{f.kind}</span>{" "}
                updated {new Date(f.updatedAt).toLocaleDateString()}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
