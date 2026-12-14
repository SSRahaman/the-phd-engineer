/**
 * Which dashboard project is this folder? — the `.phd.json` link file and what surrounds it.
 *
 * `.phd.json` lives at the repo root (for a Frappe bench: the bench root, or an app's own repo
 * root) and is meant to be COMMITTED: `{ "project": "<id>", "url": "<dashboard url>" }`. Clone
 * the repo on a second machine, sign in there, and every hook already knows the project.
 *
 * >>> RESTRICTION: `.phd.json` is written by whoever committed it, so it is treated as a CLAIM,
 * not as configuration. It holds no secret, and its `url` can never redirect a credential: when
 * it names a different dashboard than the one this machine signed in to, the folder is treated as
 * NOT LINKED (`activeLink` → reason "other-dashboard"). Otherwise a cloned repository could point
 * the agent at someone else's server and be handed the device token by the first hook.
 * A `.phd.json` that is a symbolic link out of the checkout is "not linked" too; one that points
 * to a `.json` file inside the checkout that git tracks is read. Neither is ever written through
 * (lib/safeFiles.mjs): `phd link` would otherwise overwrite whatever file the link points to. When
 * a linked `.phd.json` already names the project and dashboard, `phd link` has nothing to write.
 */
import { lstatSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { sameDashboard } from "./config.mjs";
import { repoRoot } from "./git.mjs";
import { benchContext, isFrappeAppDir } from "./index/frappe.mjs";
import { Fail } from "./log.mjs";
import { fileState, readOwnFile, whyNot } from "./safeFiles.mjs";
import { updateState } from "./state.mjs";

export const LINK_FILE = ".phd.json";
const PROJECT_ID = /^[A-Za-z0-9._-]{1,200}$/;
const there = (file) => { try { lstatSync(file); return true; } catch { return false; } };
const parseJson = (text) => { try { return JSON.parse(text); } catch { return null; } };

/** The nearest `.phd.json` at or above `startDir`. → `{ root, file, project, url }` or null. */
export function findLink(startDir) {
  let cur = path.resolve(startDir || ".");
  for (let i = 0; i < 40; i++) {
    const file = path.join(cur, LINK_FILE);
    if (there(file)) {
      const text = readOwnFile(file, cur);    // null for a link out of this folder: "not linked", like an unreadable file
      const j = text === null ? null : parseJson(text);
      if (j && typeof j.project === "string" && PROJECT_ID.test(j.project)) return { root: cur, file, project: j.project, url: typeof j.url === "string" ? j.url : "" };
      return null;   // an unreadable link file is "not linked", not "keep looking in the parent repo"
    }
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

/**
 * The link this machine will ACT on.
 * @returns {{ link: object | null, reason: null | "not-linked" | "other-dashboard", found?: object }}
 */
export function activeLink(dir, cfg) {
  const link = findLink(dir);
  if (!link) return { link: null, reason: "not-linked" };
  if (link.url && cfg.url && !sameDashboard(link.url, cfg.url)) return { link: null, reason: "other-dashboard", found: link };
  return { link, reason: null };
}

/**
 * Write `.phd.json`, keeping any extra keys a person added to it. Never through a link.
 * → `{ file, written }`: `written` false when a linked `.phd.json` already says exactly this.
 */
export function writeLink(root, { project, url }) {
  const file = path.join(root, LINK_FILE);
  const state = fileState(file, root);
  if (state === "link") {
    const cur = parseJson(readOwnFile(file, root) ?? "");
    if (cur?.project === project && typeof cur.url === "string" && sameDashboard(cur.url, url)) return { file, written: false };
  }
  if (state !== "file" && state !== "absent") {
    throw new Fail(`${file} ${whyNot(file, root)}, so phd will not write to it — that would change ${state === "link" ? "the file it points to" : "something that is not this project's link file"}`, { fix: `delete ${file}, then run: phd link` });
  }
  const text = readOwnFile(file, root);
  const prev = text === null ? null : parseJson(text);
  const next = { ...(prev && typeof prev === "object" && !Array.isArray(prev) ? prev : {}), project, url };
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  return { file, written: true };
}

export function removeLink(root) {
  try { unlinkSync(path.join(root, LINK_FILE)); return true; } catch { return false; }
}

/**
 * Where `.phd.json` belongs for a working directory: the bench root when `cwd` IS a bench (a
 * bench is not a git repository — its apps are), otherwise the git repository root, otherwise
 * `cwd` itself.
 */
export async function detectRoot(cwd) {
  const dir = path.resolve(cwd);
  const bench = await benchContext(dir);
  if (bench && bench.app === null) return dir;
  return (await repoRoot(dir)) ?? dir;
}

const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
const readJson = async (p) => { try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; } };

/**
 * Best guess at the framework, for `phd link --create` (values: dashboard `src/lib/frameworks.ts`).
 * The most specific signal wins: a Cargo manifest, then a bench, then package.json dependencies.
 */
export async function detectFramework(root) {
  if (await exists(path.join(root, "Cargo.toml"))) return "rust";
  const bench = await benchContext(root);
  if (bench || await isFrappeAppDir(root)) return "frappe";
  const pkg = await readJson(path.join(root, "package.json"));
  if (pkg) {
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
    if (deps.next) return "nextjs";
    if (deps["react-native"] || deps.expo) return "react-native";
    if (deps.react) return "react";
    return "nodejs";
  }
  if (await exists(path.join(root, "manage.py"))) return "django";
  for (const f of ["requirements.txt", "pyproject.toml"]) {
    try { if (/\bdjango\b/i.test(await readFile(path.join(root, f), "utf8"))) return "django"; } catch { /* next */ }
  }
  if (await exists(path.join(root, "pyproject.toml")) || await exists(path.join(root, "requirements.txt")) || await exists(path.join(root, "setup.py"))) return "python";
  if (await exists(path.join(root, "go.mod"))) return "go";
  if (await exists(path.join(root, "build.zig"))) return "zig";
  if (await exists(path.join(root, "index.html"))) return "vanilla";
  return "other";
}

/**
 * For a linked folder: is it (inside) a bench, and which app is the session standing in?
 * `app` is only reported when the LINK is the bench — an app that is linked as its own project
 * is the whole project, there is nothing to narrow.
 */
export async function benchScope(linkRoot, cwd) {
  const ctx = await benchContext(cwd);
  if (!ctx) return { bench: null, app: null };
  return { bench: ctx.bench, app: path.resolve(linkRoot) === ctx.bench ? ctx.app : null };
}

/**
 * Remember (machine-locally) that `root` is a linked checkout. `phd sync --all` and the `.claude`
 * files report walk this list — it is how they know every project on this machine without
 * scanning the disk. A cache like everything else in state.json: hooks re-add a root they see.
 */
export function rememberLink(env, { root, projectId, url }) {
  updateState((s) => {
    s.links ??= {};
    const prev = s.links[root];
    if (prev?.projectId === projectId && prev?.url === url) return;
    s.links[root] = { projectId, url, at: new Date().toISOString() };
  }, env);
}

export function forgetLink(env, root) {
  updateState((s) => { if (s.links) delete s.links[root]; }, env);
}

/** Roots in state that are STILL linked on disk to this dashboard. → [{ root, projectId }] */
export function knownLinks(state, cfg) {
  const out = [];
  for (const root of Object.keys(state.links ?? {})) {
    const text = readOwnFile(path.join(root, LINK_FILE), root);
    const j = text === null ? null : parseJson(text);
    if (typeof j?.project !== "string" || !PROJECT_ID.test(j.project)) continue;
    if (j.url && cfg.url && !sameDashboard(j.url, cfg.url)) continue;
    out.push({ root, projectId: j.project });
  }
  return out;
}
