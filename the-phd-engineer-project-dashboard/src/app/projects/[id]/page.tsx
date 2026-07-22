import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, KanbanSquare } from "lucide-react";
import { getStore } from "@/lib/store";
import { ProjectView } from "@/components/ProjectView";

export const dynamic = "force-dynamic";

export default async function ProjectDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) notFound();
  const [items, memory, roadmap, boards, sop, log] = await Promise.all([
    store.listProjectItems(id), store.listMemory(id), store.listRoadmap(id), store.listBoards(id),
    store.listSop(id), store.listLog(id),
  ]);

  return (
    <div>
      <header style={{ display: "flex", alignItems: "center", gap: ".75rem", marginBottom: "1.25rem" }}>
        <Link href="/projects" className="btn btn-ghost"><ArrowLeft size={16} /></Link>
        {project.logoAssetId && <img src={`/api/assets/${project.logoAssetId}`} alt="" style={{ width: 30, height: 30, borderRadius: 7, objectFit: "contain" }} />}
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, display: "flex", alignItems: "baseline", gap: ".5rem", ...(project.brandColor ? { color: project.brandColor } : {}) }}>
          {project.ref && <span className="muted" style={{ fontFamily: "ui-monospace, monospace", fontSize: "1rem" }}>#{project.ref}</span>}
          {project.name}
        </h1>
        {boards[0] && <Link href={`/boards/${boards[0].id}`} className="btn" style={{ marginLeft: "auto" }}><KanbanSquare size={15} /> Board</Link>}
      </header>
      <ProjectView project={project} items={items} memory={memory} roadmap={roadmap} sop={sop} log={log} />
    </div>
  );
}
