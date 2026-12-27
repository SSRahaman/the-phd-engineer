import "server-only";
import { getFrappeFacet } from "./deviceData";
import { samePath } from "./devices";
import { hasFramework } from "./frameworks";
import { appFolder } from "./projectPaths";
import type { DirNode, Project } from "./store/types";

/**
 * A Frappe project is its whole bench, and `phd` can run in the folder of one of its apps. What comes from there never
 * takes the place of the bench: not its folder in Devices, not its Git report, not its index (#card1657).
 *
 * >>> WHY the server decides, although `phd link` stops in such an app: versions up to 0.3.6 go on, and the hooks still read
 * the `.phd.json` that one of them wrote there.
 * >>> RULE: an app that IS the project (`phd link --create` in `apps/sales_app`) reports as every other project does. Its
 * computer never named a bench as the folder of this project, and nobody reported a list of apps.
 */

/** The app in `path`, when `folder`, the project's folder on that computer, is the bench around it. */
export function appInBench(project: Project, folder: string | undefined, path: string | null): string | null {
  const at = hasFramework(project.framework, "frappe") ? appFolder(path) : null;
  return at && folder && samePath(at.bench, folder) ? at.app : null;
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The app whose code this index holds, when another one or the whole bench is what the project shows. `folder`: where the
 * project is on the computer that sends it. `own`: a person can choose this app, which no stock app allows.
 *
 * Inside the linked bench the place says which app it is. Elsewhere it is known by the name of its folder in `apps`, when the
 * bench reported one, or by its code: an app keeps that in a folder with its own name, where a bench has `apps`. An index
 * with none of these is taken as before.
 * >>> RULE: a folder called `apps` alone proves nothing. A bench can lie in one, and so can a clone under any name.
 * >>> RULE: where nobody reported a list of apps there is no bench, as far as anybody knows, and every index is taken.
 */
export async function strayApp(project: Project, folder: string | undefined, root: string | null, tree: DirNode | null): Promise<{ name: string; own: boolean } | null> {
  const apps = hasFramework(project.framework, "frappe") ? (await getFrappeFacet(project.id))?.apps ?? [] : [];
  if (!apps.length) return null;
  const names = apps.map((a) => a.name), shown = project.frappeApp, place = appFolder(root)?.app;
  const top = new Set(tree?.children.map((c) => c.name.toLowerCase()));
  const elsewhere = () => (place && names.some((n) => sameName(n, place)) ? place : [shown, place, ...names].find((n) => n && top.has(n.toLowerCase())));
  const name = appInBench(project, folder, root) ?? (top.has("apps") ? null : elsewhere());
  if (!name || (shown && sameName(name, shown))) return null;
  // Nobody chose the project app: a bench with one app of one's own is that app.
  const own = apps.filter((a) => !a.core).map((a) => a.name), mine = own.some((n) => sameName(n, name));
  return !shown && mine && own.length === 1 ? null : { name, own: mine };
}
