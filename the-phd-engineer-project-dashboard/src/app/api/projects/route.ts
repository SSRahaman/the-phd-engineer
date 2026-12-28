import { frameworkInput, hasFramework } from "@/lib/frameworks";
import { assignmentError } from "@/lib/forgeAuth";
import { getStore } from "@/lib/store";
import { json, fail, guard, notText, readJson, withBody } from "@/lib/api";
import { freeName } from "@/lib/fileName";
import { seedStandardSop } from "@/lib/sopSeed";
import { servedProject } from "@/lib/projectIndex";
import { withoutSecrets } from "@/lib/repoUrl";

/**
 * The short form of a name. It is unique too, so "my product!" is the same name as "My product".
 * >>> RULE (#card1610): letters of every script stay, and nothing is cut off. Two different names must never get one
 * short form: the second would be refused with "already exists", as every second name in Bengali letters was.
 */
const slugify = (s: string) =>
  s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || s.toLowerCase();
const taken = (name: string) => fail(`A project named "${name}" exists already. Choose another name.`, 409);

/** List projects. `forgeCredentialId` for an admin only (`servedProject`). */
export async function GET(req: Request) {
  const admin = !(await guard(req, "admin"));
  return json((await (await getStore()).listProjects()).map((p) => servedProject(p, admin)));
}

/**
 * Create a project (also creates its board and seeds its SOP).
 * Body: `{ name, framework?, rootPath?, benchPath?, frappeApp?, repoUrl?, forgeCredentialId? }`.
 *
 * >>> RULE: project name is UNIQUE — a collision returns 409, not a 500.
 *
 * >>> `rootPath` is OPTIONAL and only informational. The server never opens it: this app is
 * hosted, the code is on someone's machine. A folder is tied to a project from that machine with
 * `phd link` (which also records the path per device), and everything the dashboard knows about
 * the code — its index, its git state — is pushed by that device. A project created from a phone
 * simply has no path until a device links one.
 */
export const POST = (req: Request) => withBody(() => add(req));
async function add(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ name?: string; rootPath?: string; framework?: string | string[]; frameworks?: string[]; frappeApp?: string; benchPath?: string; repoUrl?: string; forgeCredentialId?: string; description?: string }>(req);
  const wrong = notText(b, "name", "rootPath", "repoUrl", "forgeCredentialId", "description", "benchPath", "frappeApp"); if (wrong) return wrong;
  const name = (b.name ?? "").trim();
  if (!name) return fail("name is required");
  const frameworks = frameworkInput(b.frameworks !== undefined ? b.frameworks : b.framework);
  if (frameworks === undefined) return fail("Choose valid technologies under Built on.");
  try {
    const store = await getStore();
    const repoUrl = withoutSecrets(typeof b.repoUrl === "string" ? b.repoUrl : null)?.slice(0, 600) ?? null;
    const forgeCredentialId = b.forgeCredentialId || null;
    if (forgeCredentialId) {
      const denied = await guard(req, "admin"); if (denied) return denied;
      if (typeof forgeCredentialId !== "string") return fail("Choose a saved account.");
      const error = await assignmentError(forgeCredentialId, repoUrl);
      if (error) return fail(error);
    }
    // >>> WHY the names of now: a project keeps the short form of its first name. After a rename nobody could take that name again,
    // and the refusal spoke of a project that no list shows (#card1610).
    const title = name.slice(0, 200), own = slugify(title), all = await store.listProjects();
    if (all.some((p) => slugify(p.name ?? "") === own)) return taken(name);   // an older script could take a project its name (#card1720)
    const slug = await freeName(own, async (tries) => all.map((p) => p.slug).filter((s) => tries.includes(s)), "-");
    let project = await store.createProject({ repoUrl, forgeCredentialId, name: title, slug, rootPath: (b.rootPath ?? "").trim().slice(0, 1000) || null });
    // >>> RULE: a Frappe project's `rootPath` is the BENCH; which app is "the project" is chosen
    // afterwards, so `frappeApp` is only set when the caller names one — never guessed from a folder.
    const meta: { framework?: string; frappeApp?: string; benchPath?: string; description?: string } = {};
    if (frameworks) meta.framework = frameworks;
    if (b.description?.trim()) meta.description = b.description.trim().slice(0, 4000);
    if (hasFramework(meta.framework, "frappe")) {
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
    if (/UNIQUE|constraint/i.test(msg)) return taken(name);
    throw e;
  }
}
