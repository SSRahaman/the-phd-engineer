import Link from "next/link";
import { FolderGit2, ArrowRight } from "lucide-react";
import { getStore } from "@/lib/store";
import { humanBytes } from "@/components/DirBubble";
import { NewProject } from "@/components/NewProject";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const projects = await (await getStore()).listProjects();
  return (
    <div>
      <header style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Projects</h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>A project is a codebase you manage — its root path is what the mind-map indexer will walk (later pass).</p>
      </header>
      <div style={{ display: "grid", gap: "1.25rem" }}>
        <NewProject />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: "1rem" }}>
          {projects.map((p) => (
            <Link key={p.id} href={`/projects/${p.id}`} className="card" style={{ padding: "1rem", display: "block" }}>
              <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
                <FolderGit2 size={18} color="var(--accent)" /> <span style={{ fontWeight: 600 }}>{p.name}</span>
                <ArrowRight size={14} className="muted" style={{ marginLeft: "auto" }} />
              </div>
              {p.rootPath && <div className="muted" style={{ fontSize: ".72rem", marginTop: ".4rem", fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>{p.rootPath}</div>}
              {p.sizeBytes != null && <div className="muted" style={{ fontSize: ".72rem", marginTop: ".3rem" }}>{humanBytes(p.sizeBytes)} · {p.fileCount?.toLocaleString()} files · {p.techStack.length} tech</div>}
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
