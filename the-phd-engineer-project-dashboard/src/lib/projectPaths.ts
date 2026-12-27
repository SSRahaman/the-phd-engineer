import { hasFramework } from "./frameworks";
import { join, basename } from "node:path";
import { withoutEndSlashes } from "./longText";
import type { Project } from "./store/types";

/*
  Where a Frappe project's CODE lives vs. where its BENCH lives.

  >>> RULE (user directive): **Frappe is the framework; ERPNext is a product built on it** —
  they are never one choice. And a Frappe project has TWO folders, which must not be conflated:

    · the PROJECT / APP path — the app itself, e.g. `<bench>/apps/yoddha`. This IS the project:
      its code, and its git repo (each app under apps/ is a repo; the bench root is not).
    · the BENCH path — the parent of many apps. Supporting infrastructure: where `bench`
      commands run and where sites are managed (`apps/`, `sites/`, `env/`, `Procfile`).

  >>> WHY both shapes are accepted: projects created before this rework stored the BENCH in
  `rootPath` with the app NAME in `frappeApp`. Rewriting their paths in a migration would be a
  one-way door on the user's real data, so instead both layouts resolve here (Pragmatic §9
  Reversibility, p.44). New projects store the app in `rootPath` + the bench in `benchPath`;
  legacy projects keep working untouched, and `benchRoot`/`codeRoot` hide the difference from
  every caller. Change these two functions, not the call sites.
*/

type PathInput = Pick<Project, "rootPath" | "framework" | "frappeApp"> & { benchPath?: string | null };

const isFrappe = (p: PathInput) => hasFramework(p.framework, "frappe");

/**
 * The folder holding the project's code + git repo. Frappe → the SELECTED app's dir,
 * `<bench>/apps/<frappeApp>`, so it FOLLOWS the "Project app" choice; non-Frappe → rootPath.
 *
 * >>> RULE (bug: "the root is hard-coded — it should change per the selected Project app"): the
 * app the user designates (`frappeApp`) is the source of truth for which app IS the project — the
 * FrappeTab records ONLY `frappeApp` and deliberately does NOT move `rootPath`, relying on this
 * function to resolve the path. So the code root is ALWAYS derived from the bench + `frappeApp`,
 * for every layout — never a rootPath frozen at creation (which, on a modern project, can point at
 * a different app than the one now selected). Changing the Project app changes git, indexing, file
 * reads and the prompt's §1 path, all through here.
 */
export function codeRoot(p: PathInput): string | null {
  if (isFrappe(p) && p.frappeApp) {
    const bench = benchRoot(p);
    if (bench) return join(bench, "apps", p.frappeApp);
  }
  return p.rootPath ?? null;
}

/**
 * The code folder for a CHOSEN app of a bench — `<bench>/apps/<app>`. Used when a Frappe
 * prompt/SOP is scoped to one app of the bench (the Prompt tab's app picker): each app's
 * standing prompt must point at that app's own code, not the bench. Falls back to `codeRoot`
 * when no app is in scope (the project itself) or the bench can't be resolved.
 */
export function appCodeRoot(p: PathInput, app?: string | null): string | null {
  const a = app?.trim();
  if (a) { const bench = benchRoot(p); if (bench) return join(bench, "apps", a); }
  return codeRoot(p);
}

/**
 * The bench folder for a Frappe project — where `bench` commands run and sites live. Resolved
 * robustly: the stored `benchPath`; else the bench INFERRED from an app-dir rootPath
 * (`<bench>/apps/<x>` → `<bench>`) so a modern project saved without a benchPath still resolves;
 * else `rootPath` itself (the legacy layout, where rootPath already IS the bench).
 */
export function benchRoot(p: PathInput): string | null {
  if (!isFrappe(p)) return null;
  if (p.benchPath) return p.benchPath;
  if (p.rootPath) return inferBenchFromApp(p.rootPath) ?? p.rootPath;
  return null;
}

/** The app's name for a Frappe project — stored, else derived from the app folder. */
export function appName(p: PathInput): string | null {
  if (!isFrappe(p)) return null;
  if (p.frappeApp) return p.frappeApp;
  const code = codeRoot(p);
  return code ? basename(code) : null;
}

/** True when this project's code sits in an app inside a bench (either layout). */
export function isFrappeApp(p: PathInput): boolean {
  return isFrappe(p) && !!codeRoot(p) && !!benchRoot(p);
}

/**
 * Given a chosen APP path, infer the bench that contains it: `<bench>/apps/<app>` → `<bench>`.
 * Returns null when the path isn't inside an `apps/` folder, so the UI can ask instead of guess.
 */
export function inferBenchFromApp(appPath: string): string | null {
  const m = withoutEndSlashes(appPath).match(/^(.*)[/\\]apps[/\\][^/\\]+$/);
  return m && m[1] ? m[1] : null;
}

/** An app's folder in its two parts, `<bench>/apps/<app>`. Null for any other folder. */
export function appFolder(path: string | null | undefined): { bench: string; app: string } | null {
  const bench = path ? inferBenchFromApp(path) : null;
  return bench ? { bench, app: withoutEndSlashes(path!).split(/[/\\]/).pop()! } : null;
}
