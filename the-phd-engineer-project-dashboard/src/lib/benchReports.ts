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

/**
 * The app whose code this index holds, when another one or the whole bench is what the project shows.
 *
 * An index says where it comes from in two ways. In a bench `root` ends in `apps/<app>`. A clone can lie in any folder, and
 * the code of an app is in a folder with the app's name, where a bench has `apps`. An index with neither is taken as before.
 */
export async function strayApp(project: Project, root: string | null, tree: DirNode | null): Promise<string | null> {
  if (!hasFramework(project.framework, "frappe")) return null;
  const apps = (await getFrappeFacet(project.id))?.apps ?? [], shown = project.frappeApp;
  const top = new Set(tree?.children.map((c) => c.name)), inside = top.has("apps") ? [] : apps.map((a) => a.name).filter((name) => top.has(name));
  const app = appFolder(root)?.app ?? (shown && inside.includes(shown) ? shown : inside[0]);
  if (!app || app === shown) return null;
  // Nobody chose the project app: a bench with one app of one's own is that app, and one that never reported can say nothing.
  const own = apps.filter((a) => !a.core).map((a) => a.name);
  return !shown && (!apps.length || (own.length === 1 && own[0] === app)) ? null : app;
}
