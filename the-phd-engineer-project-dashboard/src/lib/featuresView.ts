import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getStore, getObjectStore } from "./store";
import { codeRoot, benchRoot } from "./projectPaths";
import { listAppTree } from "./appTree";
import path from "node:path";
import type { Project } from "./store/types";

const run = promisify(execFile);

/*
  The Features tab, composed.

  A feature has two halves. The DETERMINISTIC half comes free from what the app already knows —
  the indexer's feature→dir map, git's last-commit date for those dirs, and the open tasks/bugs/
  improvements raised against them. The AUTHORED half — what the feature is FOR, its use cases,
  how you reach it — is prose only a mind can write, so (like the structure map, Pass 7) the AI
  writes it through `saveFeatureDocs` and it is STORED, not recomputed on every view.

  >>> WHY the AI writes the prose and not an in-app model: this app calls no LLM itself; Claude
  drives it over the API. So `purpose`/`useCases`/`navigation` stay empty until the AI fills them,
  and the deterministic half is always there regardless.

  >>> WHY git dates run against codeRoot(): for a Frappe project the repo is the app, not the
  bench — the same rule the rest of the app follows.
*/

export interface FeatureDoc { purpose?: string; useCases?: string[]; navigation?: string }
export interface FeatureView {
  name: string;
  tag: string;
  dirs: string[];
  purpose: string | null;
  useCases: string[];
  navigation: string | null;
  lastUpdated: string | null;   // ISO date of the newest commit touching this feature's dirs
  openItems: { ref: string; kind: string; title: string }[];
}

/*
  >>> The prose is stored PER APP. A Frappe bench holds several apps whose features share tag names
  (`api`, `doctype`, `www`…), so one key for the whole project meant writing `yoddha`'s purpose over
  `chaizup_toc`'s. The app is part of the key; no app (the project's own code) keeps the old one, so
  everything already written stays where it was.
*/
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "");
const KEY = (projectId: string, app?: string | null) =>
  `feature-docs/${safe(projectId)}${app ? `__${safe(app)}` : ""}.json`;

/** Read the AI-authored per-feature docs (tag → {purpose,useCases,navigation}). */
export async function getFeatureDocs(projectId: string, app?: string | null): Promise<Record<string, FeatureDoc>> {
  try {
    const buf = await getObjectStore().get(KEY(projectId, app));
    return buf ? (JSON.parse(buf.toString("utf8")) as Record<string, FeatureDoc>) : {};
  } catch { return {}; }
}

/** Save/merge the AI-authored docs. Only the tags passed are changed. */
export async function saveFeatureDocs(projectId: string, docs: Record<string, FeatureDoc>, app?: string | null): Promise<Record<string, FeatureDoc>> {
  const cur = await getFeatureDocs(projectId, app);
  const next = { ...cur, ...docs };
  await getObjectStore().put(KEY(projectId, app), JSON.stringify(next), "application/json");
  return next;
}

/** Newest commit date touching any of `dirs`, relative to the repo at `root`. Null if unknown. */
async function lastUpdatedFor(root: string | null, dirs: string[]): Promise<string | null> {
  if (!root || dirs.length === 0) return null;
  let newest: string | null = null;
  for (const d of dirs.slice(0, 12)) {
    try {
      const { stdout } = await run("git", ["log", "-1", "--format=%cI", "--", d], { cwd: root, timeout: 8000 });
      const iso = stdout.trim();
      if (iso && (!newest || iso > newest)) newest = iso;
    } catch { /* not in the repo / no history — skip */ }
  }
  return newest;
}

/*
  The features of ANOTHER app in the bench, derived from what is on disk.

  >>> WHY derived and not indexed: the indexer only ever runs over `codeRoot` — the project's own
  app. Every other app in the bench has no feature map at all, which is why the Features tab used
  to answer for the wrong app no matter which one was selected. A Frappe app's real seams are its
  top-level source folders (`api`, `doctype`, `report`, `www`, `public`…), so those become the
  features; the AI's prose then attaches to them exactly as it does anywhere else.
*/
async function appFeatures(project: Project, app: string): Promise<{ name: string; tag: string; dirs: string[] }[]> {
  const bench = benchRoot(project);
  if (!bench) return [];
  const { dirs } = await listAppTree(path.join(bench, "apps", app));
  // The module folder inside the app (`<app>/<app>`) is where the code lives; its children are the seams.
  const inner = `${app}/`;
  const tops = new Set<string>();
  for (const d of dirs) {
    if (!d.startsWith(inner)) continue;
    const seg = d.slice(inner.length).split("/")[0];
    if (seg && !seg.startsWith(".")) tops.add(seg);
  }
  // A flat app (no `<app>/<app>` folder) falls back to its own top-level folders.
  if (tops.size === 0) for (const d of dirs) { const seg = d.split("/")[0]; if (seg && !seg.startsWith(".")) tops.add(seg); }
  return [...tops].sort().slice(0, 60).map((name) => ({ name, tag: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), dirs: [`${inner}${name}`] }));
}

/**
 * Compose the enriched features for a project — or, with `app`, for one app of its Frappe bench.
 */
export async function featuresView(project: Project, app?: string | null): Promise<FeatureView[]> {
  const store = await getStore();
  const scoped = app?.trim() || null;
  const [docs, items] = await Promise.all([
    getFeatureDocs(project.id, scoped),
    store.listProjectItems(project.id, { app: scoped }).catch(() => []),
  ]);
  const bench = benchRoot(project);
  const root = scoped && bench ? path.join(bench, "apps", scoped) : codeRoot(project);
  const open = items.filter((i) => i.status === "open");
  const features = scoped ? await appFeatures(project, scoped) : (project.features ?? []);

  const views: FeatureView[] = [];
  for (const f of features) {
    const dirs = f.dirs ?? [];
    const doc = docs[f.tag] ?? {};
    // Open work "against this feature": an item whose dirRef sits inside one of its dirs.
    const openItems = open
      .filter((it) => it.dirRef && dirs.some((d) => it.dirRef === d || it.dirRef!.startsWith(d + "/") || d.startsWith(it.dirRef! + "/")))
      .map((it) => ({ ref: it.ref, kind: it.kind, title: it.title }));
    views.push({
      name: f.name, tag: f.tag, dirs,
      purpose: doc.purpose ?? null,
      useCases: Array.isArray(doc.useCases) ? doc.useCases : [],
      navigation: doc.navigation ?? null,
      lastUpdated: await lastUpdatedFor(root, dirs),
      openItems,
    });
  }
  return views;
}
