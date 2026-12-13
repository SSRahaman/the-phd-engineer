import { getStore } from "@/lib/store";
import { NewProject } from "@/components/NewProject";
import { ProjectCard } from "@/components/ProjectCard";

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
            <ProjectCard key={p.id} p={{ id: p.id, name: p.name, rootPath: p.rootPath, sizeBytes: p.sizeBytes, fileCount: p.fileCount, techCount: p.techStack.length }} />
          ))}
        </div>
      </div>
    </div>
  );
}
