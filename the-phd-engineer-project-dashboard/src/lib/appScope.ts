import "server-only";
import { getFrappeFacet, type FrappeFacet } from "./deviceData";
import { hasFramework } from "./frameworks";
import type { DataStore, Project } from "./store/types";

/**
 * The place a text of a project belongs to: one app, or the project itself (`app` null). `joined`: the project IS that app,
 * so what carries its name and what carries none are one place.
 */
export interface TextScope { id: string; app: string | null; joined: boolean }

/**
 * Where texts for `asked` lie (steps, notes, plans, prompts, assets). A project with an app of its own is a bench once a
 * computer has reported one. Until then it is that one app.
 *
 * >>> WHY (#card1666): the pages store what a person writes in such a project under the app. A session in its folder names
 * no app, and what Claude writes carries none. Claude never heard of the person's rules, and the pages hid Claude's notes.
 * >>> RULE: whatever reads such texts gets its scope here. A card says its app itself, and one without an app is right: `cardScope`.
 * >>> RULE: no fallback when the report cannot be read. A bench taken for one app would write that app's steps in the
 * `.phd/SOP.md` that all its apps read.
 * `reported`: the report, when the caller reads it anyway.
 */
export async function textScope(
  project: Pick<Project, "id" | "framework" | "frappeApp">, asked?: string | null, reported?: Promise<FrappeFacet | null>,
): Promise<TextScope> {
  const { id, frappeApp } = project, app = asked?.trim() || null;
  if (!frappeApp || !hasFramework(project.framework, "frappe") || (app && app !== frappeApp)) return { id, app, joined: false };
  const bench = (await (reported ?? getFrappeFacet(id)))?.apps.length;
  return bench ? { id, app, joined: false } : { id, app: frappeApp, joined: true };
}

/** The app that narrows a list of open cards. A project that IS one app has no others, so a card there needs no app's name. */
export const cardScope = ({ app, joined }: TextScope) => (joined ? null : app);

/** The same for a route, which has the project's id only. */
export async function scopeOf(store: DataStore, id: string, asked?: string | null): Promise<TextScope> {
  const project = await store.getProjectInfo(id);
  return project ? textScope(project, asked) : { id, app: asked?.trim() || null, joined: false };
}

/** The entries of one place, as a page lists and edits them. `order` puts them in one row when they carry two names. */
export async function entriesOf<T>({ app, joined }: TextScope, list: (app: string | null) => Promise<T[]>, order?: (a: T, b: T) => number): Promise<T[]> {
  if (!joined) return list(app);
  const all = (await Promise.all([list(null), list(app)])).flat();
  return order ? all.sort(order) : all;
}

/** What Claude is told in one place: an app's own entries, then those of the whole project. */
export async function heldIn<T>({ app }: TextScope, list: (app: string | null) => Promise<T[]>): Promise<T[]> {
  return (await Promise.all([app ? list(app) : [], list(null)])).flat();
}

export const newestFirst = (a: { createdAt: string }, b: { createdAt: string }) => b.createdAt.localeCompare(a.createdAt);
