import "server-only";
import { getFrappeFacet, getGitSnapshot, type GitRepoState } from "./deviceData";
import { samePath } from "./devices";
import { hasFramework } from "./frameworks";
import { isCoreApp } from "./frappeApps";
import { withoutEndSlashes } from "./longText";
import { appFolder } from "./projectPaths";
import { repoSlug } from "./repoUrl";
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

/** The apps that this computer reported from the bench in `folder`. None when that folder is no bench, as far as anybody knows. */
export async function benchApps(project: Project, deviceId: string, folder: string | undefined): Promise<GitRepoState[]> {
  if (!folder || !hasFramework(project.framework, "frappe")) return [];
  return ((await getGitSnapshot(project.id, deviceId))?.repos ?? []).filter((r) => r.app && appInBench(project, folder, r.root));
}

/**
 * The same as `appInBench` for a clone or a worktree of an app in any other place of that computer. `.phd.json` can be in the
 * repository of the app, and the hooks then send the folder and the Git report of every clone by themselves.
 * It is known by its address, or else by the name of its folder, among the apps of the bench.
 * >>> RULE: without a report of that bench the last folder counts, as for every project. A person can have moved the bench, or
 * have nothing but clones there.
 */
export async function appOfBench(project: Project, deviceId: string, folder: string | undefined, path: string | null, address: unknown): Promise<string | null> {
  const inside = appInBench(project, folder, path);
  if (inside || !folder || !path || samePath(folder, path)) return inside;
  const apps = await benchApps(project, deviceId, folder);
  const from = repoSlug(typeof address === "string" ? address : null), same = apps.filter((r) => from && repoSlug(r.webUrl) === from);
  const name = withoutEndSlashes(path).split(/[/\\]/).pop()!;
  return (same.length === 1 ? same[0] : apps.find((r) => sameName(r.app!, name)))?.app ?? null;
}

/**
 * The app whose code this index holds, when another one or the whole bench is what the project shows. `folder`: where the
 * project is on the computer that sends it. `own`: no stock app. `listed`: the bench reported it, so a person can choose it.
 *
 * Inside the linked bench the place says which app it is. Elsewhere it is known by the name of its folder in `apps`, when the
 * bench reported one, or by its code: an app keeps that in a folder with its own name, where a bench has `apps`. An index
 * with none of these is taken as before.
 * >>> RULE: a folder called `apps` alone proves nothing. A bench can lie in one, and so can a clone under any name.
 * >>> RULE: where nobody reported a list of apps there is no bench, as far as anybody knows, and every index is taken.
 */
export async function strayApp(project: Project, folder: string | undefined, root: string | null, tree: DirNode | null): Promise<{ name: string; own: boolean; listed: boolean } | null> {
  const apps = hasFramework(project.framework, "frappe") ? (await getFrappeFacet(project.id))?.apps ?? [] : [];
  if (!apps.length) return null;
  const names = apps.map((a) => a.name), shown = project.frappeApp, place = appFolder(root)?.app;
  const top = new Set(tree?.children.map((c) => c.name.toLowerCase()));
  const elsewhere = () => (place && names.some((n) => sameName(n, place)) ? place : [shown, place, ...names].find((n) => n && top.has(n.toLowerCase())));
  const name = appInBench(project, folder, root) ?? (top.has("apps") ? null : elsewhere());
  if (!name || (shown && sameName(name, shown))) return null;
  // Nobody chose the project app: a bench with one app of one's own is that app. `phd` up to 0.3.6 sends the list after the
  // index, so the app can be missing from it. Refused, it would never get there.
  const it = apps.find((a) => sameName(a.name, name)), own = it ? !it.core : !isCoreApp(name);
  const alone = own && !apps.some((a) => !a.core && a !== it);
  return !shown && alone ? null : { name, own, listed: !!it };
}
