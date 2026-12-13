import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { checkFolder } from "@/lib/system/folder";
import { writeProjectKeyFile } from "@/lib/projectKeyFile";
import { seedStandardSop } from "@/lib/sopSeed";

const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";

/** List projects. */
export async function GET() {
  return json(await (await getStore()).listProjects());
}

/**
 * Create a project (also auto-creates its board). Body: { name, rootPath }.
 * >>> RULE: project name is UNIQUE — a collision returns 409, not a 500.
 * >>> RULE: a folder path is MANDATORY on create — a project must have somewhere to live so
 * it can be indexed and carry its own `tpe-api-key.json`. (Existing pathless projects are
 * grandfathered: this gates creation only, never editing.)
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ name?: string; rootPath?: string; framework?: string; frappeApp?: string; benchPath?: string }>(req);
  if (!b.name) return fail("name is required");
  const rootPath = (b.rootPath ?? "").trim();
  if (!rootPath) return fail("a folder path is required — choose where this project's code lives on this computer");
  const folder = await checkFolder(rootPath);
  if (!folder.ok) return fail(folder.reason ?? "that folder can't be used");
  try {
    const store = await getStore();
    let project = await store.createProject({ name: b.name.slice(0, 200), slug: slugify(b.name), rootPath });
    // Framework (and, for Frappe, which app under apps/ is the actual project) are set right
    // after create so the project knows its shape — and its real git repo — from day one.
    // >>> RULE (user directive): a Frappe project stores ONE folder — the BENCH — in `rootPath`.
    // WHICH app you work on is chosen INSIDE the project afterwards, so `frappeApp` is only set
    // when a caller explicitly names one. It must NOT be guessed from the folder: that folder is
    // the bench, and naming an app after it (e.g. "chaizup_bench") would point git at a path
    // that does not exist. `benchPath` stays accepted for callers that separate the two.
    const meta: { framework?: string; frappeApp?: string; benchPath?: string } = {};
    if (b.framework) meta.framework = b.framework.slice(0, 40);
    if (b.framework === "frappe") {
      const bench = (b.benchPath ?? "").trim();
      if (bench) {
        const benchOk = await checkFolder(bench);
        if (!benchOk.ok) return fail(`that bench folder can't be used — ${benchOk.reason ?? "not usable"}`);
        meta.benchPath = bench.slice(0, 1000);
      }
      const app = (b.frappeApp ?? "").trim();
      if (app) meta.frappeApp = app.slice(0, 120);
    }
    if (Object.keys(meta).length) project = (await store.updateProject(project.id, meta)) ?? project;
    // Write the project's own git-ignored key file into its folder so the AI picks up the
    // right key. Non-fatal: a warning rides along if it couldn't; the project still exists.
    const keyFile = await writeProjectKeyFile(rootPath, project.name);
    // >>> RULE (user directive): every project follows the the-phd-engineer discipline from the
    // start, so its SOP is seeded with the standard. Non-fatal and never destructive — it only
    // ever writes into an EMPTY SOP (see lib/sopSeed).
    const sopSeeded = await seedStandardSop(project.id).catch(() => 0);
    return json({ ...project, keyFile, sopSeeded }, 201);
  } catch (e) {
    const msg = (e as Error).message || "";
    if (/UNIQUE|constraint/i.test(msg)) return fail(`a project named "${b.name}" already exists — names must be unique`, 409);
    throw e;
  }
}
