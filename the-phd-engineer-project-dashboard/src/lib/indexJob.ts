import "server-only";
import { getStore, getObjectStore } from "./store";
import { resolveRoot, walkProject, detectTech, deriveFeatures, detectLibraries } from "./indexer";
import { codeRoot } from "./projectPaths";
import { buildDepGraph, type DepCache } from "./depgraph";
import { recordActivity } from "./activity";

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
  result?: { sizeBytes: number; fileCount: number; tech: number; features: number; nodes: number; edges: number };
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

    job.status = "done";
    job.finishedAt = new Date().toISOString();
    job.result = { sizeBytes, fileCount, tech: techStack.length, features: features.length, nodes: graph.nodes.length, edges: graph.edges.length };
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
