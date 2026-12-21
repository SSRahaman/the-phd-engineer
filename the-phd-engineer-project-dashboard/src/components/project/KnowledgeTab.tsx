"use client";
import { hasFramework } from "@/lib/frameworks";
import type { Project } from "@/lib/store/types";
import { DocsTab } from "../DocsTab";
import { NotesTab } from "../NotesTab";
import { SubTabs, useTabParam } from "../ui/Tabs";
import { MemoryTab } from "./MemoryTab";
import { RoadmapTab } from "./RoadmapTab";

/* Knowledge — what has been written down about the project: memory, docs, notes, roadmap. */

const SUBS = [
  { id: "memory", label: "Memory" },
  { id: "docs", label: "Docs" },
  { id: "notes", label: "Notes" },
  { id: "roadmap", label: "Roadmap" },
] as const;

export function KnowledgeTab({ project: p }: { project: Project }) {
  const [sub, setSub] = useTabParam("sub", SUBS, "memory");
  const app = hasFramework(p.framework, "frappe") ? p.frappeApp : null;
  return (
    <div className="stack">
      <div className="toolbar"><SubTabs tabs={SUBS} value={sub} onChange={(id) => setSub(id as typeof sub)} param="sub" idBase="knowledge" label="Knowledge sections" /></div>
      <div role="tabpanel" id={`knowledge-panel-${sub}`} aria-labelledby={`knowledge-tab-${sub}`} className="tab-panel">
        {sub === "memory" && <MemoryTab projectId={p.id} defaultApp={app} />}
        {sub === "docs" && <DocsTab projectId={p.id} docsIndex={p.docs} defaultApp={app} />}
        {sub === "notes" && <NotesTab projectId={p.id} defaultApp={app} />}
        {sub === "roadmap" && <RoadmapTab projectId={p.id} defaultApp={app} />}
      </div>
    </div>
  );
}
