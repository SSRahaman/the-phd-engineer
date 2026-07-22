import Link from "next/link";
import { Waypoints, KanbanSquare, FolderGit2, ArrowRight } from "lucide-react";
import { getStore } from "@/lib/store";
import { publicConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function Home() {
  const store = await getStore();
  const [projects, flows, boards] = await Promise.all([
    store.listProjects(), store.listFlows(), store.listBoards(),
  ]);
  const cfg = publicConfig();

  const tiles = [
    { href: "/flow", label: "Mind-maps", n: flows.length, icon: Waypoints, hint: "File-path & architecture graphs" },
    { href: "/boards", label: "Boards", n: boards.length, icon: KanbanSquare, hint: "Kanban planning" },
    { href: "/projects", label: "Projects", n: projects.length, icon: FolderGit2, hint: "Codebases you manage" },
  ];

  return (
    <div>
      <header style={{ marginBottom: "1.5rem" }}>
        <h1 style={{ fontSize: "1.6rem", fontWeight: 700 }}>Big-brain dashboard</h1>
        <p className="muted" style={{ marginTop: ".25rem" }}>
          The visual memory for your codebase — mapped so Claude understands it for fewer tokens.
        </p>
      </header>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: "1rem" }}>
        {tiles.map(({ href, label, n, icon: Icon, hint }) => (
          <Link key={href} href={href} className="card" style={{ padding: "1.1rem", display: "block" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <Icon size={22} color="var(--accent)" />
              <ArrowRight size={16} className="muted" />
            </div>
            <div style={{ fontSize: "2rem", fontWeight: 700, marginTop: ".5rem" }}>{n}</div>
            <div style={{ fontWeight: 600 }}>{label}</div>
            <div className="muted" style={{ fontSize: ".8rem" }}>{hint}</div>
          </Link>
        ))}
      </div>

      <div className="card" style={{ padding: "1rem 1.1rem", marginTop: "1.25rem" }}>
        <div style={{ fontWeight: 600, marginBottom: ".4rem" }}>Storage</div>
        <div className="muted" style={{ fontSize: ".85rem" }}>
          Database: <span className="chip">{cfg.db.backend}</span>{" "}
          Objects: <span className="chip">{cfg.objects.backend}</span>{" "}
          {cfg.hasApiToken ? <span className="chip">API token set</span> : <span className="chip">open (no token)</span>}
        </div>
        <div className="muted" style={{ fontSize: ".8rem", marginTop: ".5rem" }}>
          Portable by default — the SQLite file + objects live under <code>./data</code> (relocatable to an SSD). The setup wizard for Postgres/MySQL/MariaDB/MongoDB + MinIO/GCS lands in a later pass.
        </div>
      </div>
    </div>
  );
}
