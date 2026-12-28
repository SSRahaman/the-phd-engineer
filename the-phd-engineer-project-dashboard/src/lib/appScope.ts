import "server-only";
import { fail, longApp } from "./api";
import { everyApp, getFrappeFacet, type FrappeFacet } from "./deviceData";
import { hasFramework } from "./frameworks";
import { getStore } from "./store";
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

/** The most apps of one bench that a computer reports (deviceData.ts). Behind a full list there can be more. */
const MOST_APPS = 80;
/** So many names fit into a sentence that a person reads. */
const NAMED = 8;
/**
 * The answer to the name of an app that a project does not have, or null. `of` is the project in that sentence, when it is another one.
 * >>> WHY: a step for "Shop" in a bench with the app `shop` was stored, and no page and no session ever showed it (#card1797). A
 * connection for an app that is not there would stand in Claude's context as a fact.
 * A bench that no computer has reported takes any name of the right form: a project can be made on a phone, and the server
 * cannot look into `apps/`. `id` null: the caller does not know the project, so only the form is looked at.
 * >>> RULE: an app of ANY computer passes, and so does the project's own one, whatever the last list says (`everyApp`). The list
 * is looked at first, because it is one read and nearly always enough. Always leave a way out in the sentence: `phd` lists no
 * app that is a link to a folder somewhere else.
 */
export async function wrongApp(id: string | null, app: string | null | undefined, of = "this project"): Promise<Response | null> {
  const name = app?.trim();
  if (!name) return null;
  const long = longApp(name); if (long) return long;
  if (!/^[a-z][a-z0-9_]*$/i.test(name)) return fail("invalid app name: it has letters, digits and _ only, like shop_floor. Nothing was saved.");
  if (!id) return null;
  const bench = await getFrappeFacet(id), listed = bench?.apps ?? [];
  if (listed.some((a) => a.name === name) || listed.length >= MOST_APPS) return null;
  const project = await (await getStore()).getProjectInfo(id), apps = project ? await everyApp(project, bench) : [];
  if (!project || apps.includes(name)) return null;
  const known = apps.slice(0, NAMED).join(", ") + (apps.length > NAMED ? ` and ${apps.length - NAMED} more` : "");
  if (listed.length) return fail(`The app "${name}" is not in ${of}. Nothing was saved. It has ${known}. Is the app new? Then run \`phd index\` in its bench, or leave the app out.`);
  return project.framework && !hasFramework(project.framework, "frappe") ? fail(`The app "${name}" is not in ${of}, because it has no apps. Leave the app out. Nothing was saved.`) : null;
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
