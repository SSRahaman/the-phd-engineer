import Link from "next/link";
import { KanbanSquare, FolderGit2, ArrowRight } from "lucide-react";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function Home() {
  const store = await getStore();
  const [projects, boards] = await Promise.all([store.listProjects(), store.listBoards()]);

  const tiles = [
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

    </div>
  );
}
