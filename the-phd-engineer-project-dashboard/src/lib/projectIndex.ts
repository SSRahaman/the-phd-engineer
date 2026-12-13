import type { DepGraph, DirNode, FeatureRef, Library, ProjectDocsIndex, ProjectIndex, TechEntry } from "./store/types";

/*
  A project index, as a device sends it.

  >>> WHY the server only VALIDATES: indexing walks a codebase — files the server cannot see. The
  `phd` agent computes the index on the machine that has the code (`phd index`, and after a
  commit) and PUTs it here. This file is the gate: it rebuilds the index field by field so that
  what is stored is exactly the documented shape, whatever the client sent.

  >>> RESTRICTION: every list and string is capped. The index is the largest thing a `write`
  token can store; without caps one request could park megabytes of junk in every project read.
  The directory tree is the big one — it is cut at MAX_NODES and MAX_DEPTH, keeping the sizes of
  the folders that were cut (their totals still add up in the parent).
*/

const MAX_NODES = 12_000;
const MAX_DEPTH = 12;

const str = (v: unknown, n: number): string => (typeof v === "string" ? v.slice(0, n) : "");
const nat = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const list = (v: unknown, cap: number): unknown[] => (Array.isArray(v) ? v.slice(0, cap) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strings = (v: unknown, cap: number, n = 400): string[] => list(v, cap).map((x) => str(x, n)).filter(Boolean);

const TECH_KINDS = new Set(["language", "framework", "tool", "database"]);
const LIB_KINDS = new Set(["framework", "library", "tool", "language", "plugin"]);

function tree(v: unknown, depth: number, budget: { left: number }): DirNode {
  const n = obj(v);
  budget.left--;
  const kids = depth < MAX_DEPTH ? list(n.children, 2000) : [];
  const children: DirNode[] = [];
  for (const k of kids) {
    if (budget.left <= 0) break;
    children.push(tree(k, depth + 1, budget));
  }
  return { name: str(n.name, 255), path: str(n.path, 1000), size: nat(n.size), files: nat(n.files), children };
}

function tech(v: unknown): TechEntry[] {
  return list(v, 80).map((x) => {
    const t = obj(x);
    const kind = TECH_KINDS.has(t.kind as string) ? (t.kind as TechEntry["kind"]) : "tool";
    return { name: str(t.name, 80), url: str(t.url, 300) || null, kind };
  }).filter((t) => t.name);
}

function libraries(v: unknown): Library[] {
  return list(v, 600).map((x) => {
    const l = obj(x);
    const kind = LIB_KINDS.has(l.kind as string) ? (l.kind as Library["kind"]) : "library";
    return { name: str(l.name, 160), version: str(l.version, 80), kind, url: str(l.url, 300) || null, source: str(l.source, 80), dev: l.dev === true };
  }).filter((l) => l.name);
}

function features(v: unknown): FeatureRef[] {
  return list(v, 300).map((x) => {
    const f = obj(x);
    return { name: str(f.name, 120), tag: str(f.tag, 80), dirs: strings(f.dirs, 60, 500) };
  }).filter((f) => f.name && f.tag);
}

function docs(v: unknown): ProjectDocsIndex {
  const d = obj(v);
  return { files: strings(d.files, 3000, 500), undocumentedDirs: strings(d.undocumentedDirs, 1500, 500) };
}

function graph(v: unknown): DepGraph {
  const g = obj(v);
  return {
    nodes: list(g.nodes, 300).map((x) => {
      const n = obj(x);
      return { feature: str(n.feature, 120), tag: str(n.tag, 80), files: nat(n.files), size: nat(n.size) };
    }).filter((n) => n.tag),
    edges: list(g.edges, 4000).map((x) => {
      const e = obj(x);
      return { from: str(e.from, 80), to: str(e.to, 80), weight: nat(e.weight) };
    }).filter((e) => e.from && e.to),
    sourceFiles: nat(g.sourceFiles),
    parsedAt: str(g.parsedAt, 40) || new Date().toISOString(),
  };
}

/** Rebuild a client-sent index into the stored shape. Returns a message when it is not an index at all. */
export function cleanIndex(raw: unknown): ProjectIndex | string {
  const i = obj(raw);
  if (!i.dirTree || typeof i.dirTree !== "object") return "index.dirTree is required — run `phd index` from the project folder";
  return {
    sizeBytes: nat(i.sizeBytes),
    fileCount: nat(i.fileCount),
    techStack: tech(i.techStack),
    dirTree: tree(i.dirTree, 0, { left: MAX_NODES }),
    features: features(i.features),
    libraries: libraries(i.libraries),
    docs: docs(i.docs),
    depGraph: graph(i.depGraph),
  };
}
