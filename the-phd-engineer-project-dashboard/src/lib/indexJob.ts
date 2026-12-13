import "server-only";
import { getStore, getObjectStore } from "./store";
import { resolveRoot, walkProject, detectTech, deriveFeatures, detectLibraries } from "./indexer";
import { codeRoot } from "./projectPaths";
import { buildDepGraph, type DepCache } from "./depgraph";
import { validateScene } from "./flow/scene";
import { recordActivity } from "./activity";
import type { DepGraph } from "./store/types";

/**
 * Indexing job runner — makes indexing NON-BLOCKING so a huge repo can't time out
 * the request. `startIndex` kicks a background run and returns immediately; the UI
 * polls `getJob` for phase + progress. The incremental cache lives in the
 * ObjectStore, so a re-index only re-parses changed files.
 *
 * >>> WHY an in-process registry: the dashboard is a long-running Node server
 * (`npm start`), so a detached promise + a module-level Map is the simplest
 * correct job model. On a serverless host this would need a real queue — noted for
 * the hosting pass.
 */

export interface IndexJob {
  projectId: string;
  status: "running" | "done" | "failed";
  phase: string;
  scanned: number;
  total: number;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  result?: { sizeBytes: number; fileCount: number; tech: number; features: number; nodes: number; edges: number; depFlowId?: string };
}

const jobs = new Map<string, IndexJob>();
export function getJob(projectId: string): IndexJob | null { return jobs.get(projectId) ?? null; }

/** Start (or return an in-flight) index job for a project. */
export function startIndex(projectId: string): IndexJob {
  const existing = jobs.get(projectId);
  if (existing && existing.status === "running") return existing;
  const job: IndexJob = { projectId, status: "running", phase: "starting", scanned: 0, total: 0, startedAt: new Date().toISOString() };
  jobs.set(projectId, job);
  void run(job); // detached — do not await
  return job;
}

async function run(job: IndexJob) {
  try {
    const store = await getStore();
    const project = await store.getProject(job.projectId);
    if (!project) throw new Error("project not found");
    if (!project.rootPath) throw new Error("no root path set");
    // >>> For a Frappe project, index the actual app (<bench>/apps/<frappeApp>), not the whole
    // bench — the bench is mostly framework code (frappe/erpnext), env/ and node_modules that
    // aren't this project. codeRoot() collapses to rootPath for every non-Frappe project.
    const root = resolveRoot(codeRoot(project) ?? project.rootPath);

    job.phase = "walking files";
    const { dirTree, sourceFiles, docs, sizeBytes, fileCount } = await walkProject(root);

    job.phase = "detecting tech";
    const techStack = await detectTech(root);
    const libraries = await detectLibraries(root);
    const features = await deriveFeatures(root, dirTree);

    job.phase = "parsing dependencies";
    job.total = sourceFiles.length;
    const cache = await loadCache(job.projectId);
    const { graph, cache: nextCache } = await buildDepGraph(sourceFiles, features, cache, (scanned, total) => { job.scanned = scanned; job.total = total; });
    await saveCache(job.projectId, nextCache);

    job.phase = "saving";
    await store.saveProjectIndex(job.projectId, { sizeBytes, fileCount, techStack, dirTree, features, libraries, docs, depGraph: graph });

    job.phase = "building dependency map";
    const depFlowId = await upsertDepFlow(project.id, project.name, graph, project.depFlowId);

    job.status = "done";
    job.finishedAt = new Date().toISOString();
    job.result = { sizeBytes, fileCount, tech: techStack.length, features: features.length, nodes: graph.nodes.length, edges: graph.edges.length, depFlowId };
    await store.addLog({ projectId: project.id, actor: "ai", action: `indexed: ${fileCount} files, ${graph.nodes.length} features, ${graph.edges.length} dependency links` });
    recordActivity({ actor: "ai", action: `Indexed ${project.name} — ${graph.nodes.length} features, ${graph.edges.length} links`, kind: "index", projectId: project.id });
  } catch (e) {
    job.status = "failed";
    job.finishedAt = new Date().toISOString();
    job.error = (e as Error).message;
  }
}

// ── incremental cache (via the ObjectStore seam) ─────────────────────────────
const cacheKey = (pid: string) => `index-cache/${pid}.json`;
async function loadCache(pid: string): Promise<DepCache> {
  try { const buf = await getObjectStore().get(cacheKey(pid)); return buf ? JSON.parse(buf.toString()) : {}; }
  catch { return {}; }
}
async function saveCache(pid: string, cache: DepCache): Promise<void> {
  try { await getObjectStore().put(cacheKey(pid), JSON.stringify(cache), "application/json"); } catch { /* best-effort */ }
}

// ── auto-generate the dependency mind-map from the compact graph ─────────────
async function upsertDepFlow(projectId: string, projectName: string, graph: DepGraph, existingFlowId: string | null): Promise<string> {
  const store = await getStore();
  const id = (name: string) => "n" + name.replace(/[^A-Za-z0-9]/g, "_").slice(0, 40);
  const cols = Math.max(1, Math.ceil(Math.sqrt(graph.nodes.length || 1)));
  const els: Record<string, unknown>[] = graph.nodes.map((n, i) => ({
    id: id(n.feature), kind: "rect", x: (i % cols) * 320, y: Math.floor(i / cols) * 200,
    w: 220, h: 90, text: n.feature, tag: n.tag, path: `${n.files} files`,
  }));
  const nodeIds = new Set(els.map((e) => e.id));
  graph.edges.slice(0, 400).forEach((e, i) => {
    const from = id(e.from), to = id(e.to);
    if (nodeIds.has(from) && nodeIds.has(to)) els.push({ id: `e${i}`, kind: "arrow", from, to, anim: true });
  });
  if (els.length === 0) els.push({ id: "empty", kind: "text", x: 0, y: 0, w: 260, h: 60, text: "No internal dependencies detected." });

  const scene = JSON.stringify(validateScene({ els }));
  const title = `${projectName} — dependencies`;
  if (existingFlowId && (await store.getFlow(existingFlowId))) {
    await store.updateFlow(existingFlowId, { title, scene });
    return existingFlowId;
  }
  const flow = await store.createFlow({ projectId, title, kind: "architecture", scene });
  await store.setProjectDepFlow(projectId, flow.id);
  return flow.id;
}
