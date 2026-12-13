import "server-only";
import { getStore, getObjectStore } from "./store";
import { projectWork } from "./boardWork";
import { getFrappeFacet } from "./deviceData";
import type { Project } from "./store/types";

/*
  The Features tab, composed.

  A feature has two halves. The DERIVED half comes from what devices already pushed — the index's
  feature → folders map, and the open cards tagged with that feature. The AUTHORED half — what the
  feature is FOR, its use cases, how you reach it — is prose only a mind can write, so the AI
  writes it through `saveFeatureDocs` and it is STORED, not recomputed on every view.

  >>> WHY the AI writes the prose and not an in-app model: this app calls no LLM itself; Claude
  drives it over the API. So `purpose` / `useCases` / `navigation` stay empty until the AI fills
  them, and the derived half is there regardless.

  >>> A card belongs to a feature when one of its TAGS is the feature's tag or one of its folders.
  (Work filed before cards replaced the task list carried a folder; that folder became a tag when
  it was migrated, so old work still lines up.)
*/

export interface FeatureDoc { purpose?: string; useCases?: string[]; navigation?: string }
export interface FeatureView {
  name: string;
  tag: string;
  dirs: string[];
  purpose: string | null;
  useCases: string[];
  navigation: string | null;
  /** Open cards on this feature. */
  open: { id: string; ref: string | null; kind: string | null; title: string; lane: string }[];
}

/*
  >>> The prose is stored PER APP. A Frappe bench holds several apps whose features share tag names
  (`api`, `doctype`, `www`…), so one key for the whole project meant writing one app's purpose over
  another's. The app is part of the key; no app (the project's own code) keeps the plain key.
*/
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "");
const KEY = (projectId: string, app?: string | null) =>
  `feature-docs/${safe(projectId)}${app ? `__${safe(app)}` : ""}.json`;

export async function getFeatureDocs(projectId: string, app?: string | null): Promise<Record<string, FeatureDoc>> {
  try {
    const buf = await getObjectStore().get(KEY(projectId, app));
    return buf ? (JSON.parse(buf.toString("utf8")) as Record<string, FeatureDoc>) : {};
  } catch { return {}; }
}

export async function saveFeatureDocs(projectId: string, docs: Record<string, FeatureDoc>, app?: string | null): Promise<Record<string, FeatureDoc>> {
  const cur = await getFeatureDocs(projectId, app);
  const next = { ...cur, ...docs };
  await getObjectStore().put(KEY(projectId, app), JSON.stringify(next), "application/json");
  return next;
}

/*
  The features of ANOTHER app in the bench: its top-level source folders (`api`, `doctype`,
  `report`, `www`, `public`…), as the device that scanned the bench reported them. Those are a
  Frappe app's real seams, and the AI's prose attaches to them exactly as it does anywhere else.
*/
async function appFeatures(project: Project, app: string): Promise<{ name: string; tag: string; dirs: string[] }[]> {
  const facet = await getFrappeFacet(project.id).catch(() => null);
  const modules = facet?.apps.find((a) => a.name === app)?.modules ?? [];
  return [...modules].sort().slice(0, 60).map((name) => ({ name, tag: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), dirs: [`${app}/${name}`] }));
}

export async function featuresView(project: Project, app?: string | null): Promise<FeatureView[]> {
  const store = await getStore();
  const scoped = app?.trim() || null;
  const [docs, work] = await Promise.all([
    getFeatureDocs(project.id, scoped),
    projectWork(store, project.id, scoped).catch(() => null),
  ]);
  const features = scoped ? await appFeatures(project, scoped) : (project.features ?? []);
  const open = work?.open ?? [];

  return features.map((f) => {
    const dirs = f.dirs ?? [];
    const doc = docs[f.tag] ?? {};
    const keys = new Set([f.tag, ...dirs].map((k) => k.toLowerCase()));
    return {
      name: f.name, tag: f.tag, dirs,
      purpose: doc.purpose ?? null,
      useCases: Array.isArray(doc.useCases) ? doc.useCases : [],
      navigation: doc.navigation ?? null,
      open: open
        .filter((c) => c.tags.some((t) => keys.has(t.toLowerCase())))
        .map((c) => ({ id: c.id, ref: c.ref, kind: c.kind, title: c.title, lane: c.lane })),
    };
  });
}
