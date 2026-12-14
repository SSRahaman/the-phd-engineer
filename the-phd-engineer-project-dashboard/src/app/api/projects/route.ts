import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { seedStandardSop } from "@/lib/sopSeed";
import { servedProject } from "@/lib/projectIndex";
import { withoutSecrets } from "@/lib/repoUrl";

const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";

/** List projects. `forgeCredentialId` for an admin only (`servedProject`). */
export async function GET(req: Request) {
  const admin = !(await guard(req, "admin"));
  return json((await (await getStore()).listProjects()).map((p) => servedProject(p, admin)));
}

/**
 * Create a project (also creates its board and seeds its SOP).
 * Body: `{ name, framework?, rootPath?, benchPath?, frappeApp?, repoUrl? }`.
 *
 * >>> RULE: project name is UNIQUE — a collision returns 409, not a 500.
 *
 * >>> `rootPath` is OPTIONAL and only informational. The server never opens it: this app is
 * hosted, the code is on someone's machine. A folder is tied to a project from that machine with
 * `phd link` (which also records the path per device), and everything the dashboard knows about
 * the code — its index, its git state — is pushed by that device. A project created from a phone
 * simply has no path until a device links one.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ name?: string; rootPath?: string; framework?: string; frappeApp?: string; benchPath?: string; repoUrl?: string; description?: string }>(req);
  const name = (b.name ?? "").trim();
  if (!name) return fail("name is required");
  try {
    const store = await getStore();
    let project = await store.createProject({ name: name.slice(0, 200), slug: slugify(name), rootPath: (b.rootPath ?? "").trim().slice(0, 1000) || null });
    // >>> RULE: a Frappe project's `rootPath` is the BENCH; which app is "the project" is chosen
    // afterwards, so `frappeApp` is only set when the caller names one — never guessed from a folder.
    const meta: { framework?: string; frappeApp?: string; benchPath?: string; repoUrl?: string; description?: string } = {};
    if (b.framework?.trim()) meta.framework = b.framework.trim().slice(0, 40);
    // >>> A token pasted into the repository address is never stored (`withoutSecrets`).
    const repoUrl = withoutSecrets(typeof b.repoUrl === "string" ? b.repoUrl : null)?.slice(0, 600);
    if (repoUrl) meta.repoUrl = repoUrl;
    if (b.description?.trim()) meta.description = b.description.trim().slice(0, 4000);
    if (meta.framework === "frappe") {
      const bench = (b.benchPath ?? "").trim();
      if (bench) meta.benchPath = bench.slice(0, 1000);
      const app = (b.frappeApp ?? "").trim();
      if (app) meta.frappeApp = app.slice(0, 120);
    }
    if (Object.keys(meta).length) project = (await store.updateProject(project.id, meta)) ?? project;
    // >>> RULE (user directive): every project follows the the-phd-engineer discipline from the
    // start, so its SOP is seeded with the standard (plus the steps its framework adds). Non-fatal
    // and never destructive — it only ever writes into an EMPTY SOP (see lib/sopSeed).
    const sopSeeded = await seedStandardSop(project.id).catch(() => 0);
    return json({ ...servedProject(project, !(await guard(req, "admin"))), sopSeeded }, 201);
  } catch (e) {
    const msg = (e as Error).message || "";
    if (/UNIQUE|constraint/i.test(msg)) return fail(`a project named "${name}" already exists — names must be unique`, 409);
    throw e;
  }
}
