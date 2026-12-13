import { getStore } from "@/lib/store";
import { json } from "@/lib/api";

/**
 * Cross-project work feed — every project's OPEN tasks, bugs and improvements in one place,
 * each stamped with its project. Read-only aggregation for the "one board for everything"
 * view. `?kind=` / `?project=` filtering is done client-side off this list.
 */
export async function GET() {
  const store = await getStore();
  const projects = await store.listProjects();
  const items: { id: string; ref: string; kind: string; title: string; projectId: string; projectName: string; createdAt: string }[] = [];
  for (const p of projects) {
    const its = await store.listProjectItems(p.id);
    for (const it of its) {
      if (it.status !== "open") continue;
      items.push({ id: it.id, ref: it.ref, kind: it.kind, title: it.title, projectId: p.id, projectName: p.name, createdAt: it.createdAt });
    }
  }
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return json({ projects: projects.map((p) => ({ id: p.id, name: p.name })), items });
}
