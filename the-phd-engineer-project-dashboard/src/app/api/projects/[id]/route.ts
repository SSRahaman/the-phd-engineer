import { getStore } from "@/lib/store";
import { benchRoot } from "@/lib/projectPaths";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Full project (metadata + indexed tech/tree/features). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  return p ? json(p) : fail("project not found", 404);
}

/** Update editable metadata. Body: subset of { name, rootPath, description, repoUrl, forgeCredentialId, githubUrl, gitlabUrl, homepage, setupGuide, philosophies }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<Record<string, string>>(req);
  const patch: Record<string, string | null> = {};
  for (const k of ["name", "rootPath", "description", "repoUrl", "forgeCredentialId", "githubUrl", "gitlabUrl", "homepage", "setupGuide", "aiPhilosophy", "uiPhilosophy", "brandColor", "framework", "frappeApp", "benchPath", "groupId", "groupRole", "groupAppRef"]) {
    if (b[k] !== undefined) patch[k] = b[k] === "" ? null : String(b[k]).slice(0, 20000);
  }
  const store = await getStore();
  /*
    >>> RULE (bug: "the root is hard-coded — it should change per the selected Project app"): for a
    Frappe project the code root IS the selected app's dir. When the Project app is (re)designated,
    re-sync `rootPath` = `<bench>/apps/<app>` here — so EVERY surface that reads rootPath (the
    Overview "Root", the copied prompt's header, the key file, the Edit form) shows the app you
    picked, not a path frozen at creation. `benchPath` holds the bench, so moving rootPath never
    loses it. Superseding the old "must NOT move rootPath" rule, which assumed rootPath == the bench.
  */
  if (b.frappeApp !== undefined && patch.frappeApp) {
    const current = await store.getProject(id);
    const framework = (patch.framework ?? current?.framework) ?? null;
    if (framework === "frappe") {
      const eff = { rootPath: patch.rootPath ?? current?.rootPath ?? null, framework: "frappe" as const, frappeApp: patch.frappeApp, benchPath: patch.benchPath ?? current?.benchPath ?? null };
      const bench = benchRoot(eff);
      if (bench) { patch.rootPath = `${bench.replace(/[/\\]+$/, "")}/apps/${patch.frappeApp}`; if (!eff.benchPath) patch.benchPath = bench; }
    }
  }
  try {
    const updated = await store.updateProject(id, patch);
    return updated ? json(updated) : fail("project not found", 404);
  } catch (e) {
    if (/UNIQUE|constraint/i.test((e as Error).message)) return fail("that project name is already taken", 409);
    throw e;
  }
}

/** Move the project to the bin (restorable). What devices pushed about it stays until the bin entry is purged. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteProject(id);
  return json({ ok: true });
}
