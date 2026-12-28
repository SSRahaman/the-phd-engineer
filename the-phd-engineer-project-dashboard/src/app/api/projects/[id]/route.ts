import { frameworkInput, hasFramework } from "@/lib/frameworks";
import { assignmentError, auditAccount } from "@/lib/forgeAuth";
import { appAccount } from "@/lib/appAccounts";
import { getStore } from "@/lib/store";
import { isStaleDoc } from "@/lib/store/rows";
import type { Project } from "@/lib/store/types";
import { everyApp, getFrappeFacet } from "@/lib/deviceData";
import { benchRoot } from "@/lib/projectPaths";
import { withoutEndSlashes } from "@/lib/longText";
import { repoSlug, withoutSecrets } from "@/lib/repoUrl";
import { servedProject } from "@/lib/projectIndex";
import { doneBy, json, fail, guard, principalOf, readJson, withBody, wrongQuery, wrongWas } from "@/lib/api";
import { PROJECT_FIELDS, PROJECT_TEXTS, storedText, wrongProjectText } from "@/lib/projectTexts";

type Ctx = { params: Promise<{ id: string }> };

/** One repository, however it is written (ssh or https, with or without `.git`). */
const repoKey = (u: string | null | undefined) => repoSlug(u) ?? (u ?? "").trim();

/** Full project (metadata + indexed tech/tree/features). `forgeCredentialId` for an admin only (`servedProject`). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  return p ? json(servedProject(p, !(await guard(req, "admin")))) : fail("project not found", 404);
}

/** How often a save that lost against another write of the project looks at the words again. */
const LOOKS = 5;

/** What a project holds in these fields, with "" for nothing. */
const wordsOf = (p: Partial<Project>, fields: string[]): Record<string, string> => Object.fromEntries(fields.map((k) => [k, String(p[k as keyof Project] ?? "")]));

/**
 * The answer to an app that differs from one of this project only in its capitals, or null: `apps/Shop` is no folder of a bench with `shop`.
 * >>> WHY not `wrongApp`: `phd link` names the app before any computer has sent the list of the bench.
 */
async function otherCapitals(p: Project, app: string | null | undefined): Promise<Response | null> {
  if (!app) return null;
  // Without the project's own one: once stored in a wrong way, it would refuse the right name.
  const known = await everyApp({ ...p, frappeApp: null }, await getFrappeFacet(p.id));
  const right = known.includes(app) ? undefined : known.find((name) => name.toLowerCase() === app.toLowerCase());
  return right ? fail(`The app is called "${right}" here, and not "${app}". Nothing was saved.`) : null;
}

/**
 * Update editable metadata. Body: subset of { name, rootPath, description, repoUrl, forgeCredentialId, githubUrl, gitlabUrl, homepage, setupGuide, philosophies }.
 * `was` holds what those fields were when the edit began: 409 with the code "changed", and nothing saved, when one is another by
 * now. `now` then holds its present words. A caller that sends no `was` is an older open tab, and is served as before.
 */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<Record<string, string> & { was?: unknown }>(req, PROJECT_FIELDS);
  const wrong = wrongProjectText(b) ?? wrongWas(b.was, ...PROJECT_TEXTS, "framework"); if (wrong) return wrong;
  const was = (b.was ?? {}) as Record<string, string | null>;
  const patch: Record<string, string | null> = {};
  if (b.name !== undefined && !b.name?.trim()) return fail("name cannot be empty");
  // Only spaces is nothing: a `groupId` of them put the project into a product that nobody can see (#card1720).
  for (const k of PROJECT_TEXTS) if (b[k] !== undefined) patch[k] = storedText(k, b[k]);
  if ("framework" in b || "frameworks" in b) {
    const picked = frameworkInput("frameworks" in b ? b.frameworks : b.framework);
    if (picked === undefined) return fail("Choose valid technologies under Built on.");
    patch.framework = picked;
  }
  // >>> RESTRICTION (security review, round three): a token pasted into a repository address is never stored (`withoutSecrets`).
  for (const k of ["repoUrl", "githubUrl", "gitlabUrl"]) if (k in patch) patch[k] = withoutSecrets(b[k]);
  const store = await getStore();
  const current = await store.getProjectInfo(id);
  if (!current) return fail("project not found", 404);
  // What the project holds already may be sent again.
  for (const k of ["frappeApp", "groupAppRef"] as const) { const other = patch[k] !== current[k] && await otherCapitals(current, patch[k]); if (other) return other; }
  if (patch.groupId && patch.groupId !== current.groupId && !(await store.getGroup(patch.groupId))) return fail("That group no longer exists. Nothing was saved.", 404);
  /*
    >>> RULE (security review: a write caller repointed a project and the owner's git token followed
    it): WHICH credential a project uses, and the repository it is used against, are an admin's
    decision — the credential is an admin-only secret. So a non-admin may neither choose nor remove
    it, nor move the repository of a project that has one.
    >>> WHY refuse rather than quietly unassign the credential: refusing changes nothing and tells
    the caller why. Unassigning would silently switch the project to the environment token (if one
    is set) for a repository the caller chose, and leave the owner to find a broken Git tab.
    The same repository written another way (ssh vs https, `.git`) is not a move — the edit form
    sends every field on each save.
  */
  const admin = !(await guard(req, "admin"));
  const credChange = "forgeCredentialId" in patch && (patch.forgeCredentialId ?? null) !== (current.forgeCredentialId ?? null);
  const repoChange = "repoUrl" in patch && repoKey(patch.repoUrl) !== repoKey(current.repoUrl);
  const repoMove = repoChange && !!current.forgeCredentialId;
  if ((credChange || repoMove) && !admin) {
    return json({
      error: credChange
        ? "Only an owner can choose or remove the Git account of a project."
        : "Only an owner can change the repository of a project that has a Git account, because the account is used for that repository. Ask an owner to change it.",
      code: "forbidden",
    }, 403);
  }
  /*
    >>> RULE (security review, round two): a credential is used on the project's OWN repository
    address and nothing else (lib/forgeAuth `forgeRepo`), so a project with a credential keeps one.
    The Git tab sends the repository it shows together with the credential an admin chooses.
  */
  const credAfter = "forgeCredentialId" in patch ? patch.forgeCredentialId : current.forgeCredentialId;
  const repoAfter = "repoUrl" in patch ? patch.repoUrl : current.repoUrl;
  if (credAfter && !repoAfter?.trim() && (credChange || repoChange)) {
    return fail("A project with a Git account needs its repository address, because the account is only ever used for that repository. Enter the repository first, or remove the account.");
  }
  if (credAfter && (credChange || repoChange)) {
    const error = await assignmentError(credAfter, repoAfter);
    if (error) return fail(error);
    patch.repoUrl = repoAfter;
    patch.forgeCredentialId = credAfter;
  }
  /*
    >>> RULE (security review, round three: in the moment between this caller's write and the
    re-check after it, a credential an admin had just chosen could be used on this caller's
    repository): a non-admin's repository change is written TOGETHER with the credential state it
    was allowed for, which is none. An admin's choice that lands between the check above and this
    write is undone by it, instead of being carried onto this caller's repository. The store has no
    conditional write; writing both fields at once is what keeps them from disagreeing.
  */
  if (repoChange && !admin) patch.forgeCredentialId = null;
  /*
    >>> RULE (bug: "the root is hard-coded — it should change per the selected Project app"): for a
    Frappe project the code root IS the selected app's dir. When the Project app is (re)designated,
    re-sync `rootPath` = `<bench>/apps/<app>` here — so EVERY surface that reads rootPath (the
    Overview "Root", the copied prompt's header, the key file, the Edit form) shows the app you
    picked, not a path frozen at creation. `benchPath` holds the bench, so moving rootPath never
    loses it. Superseding the old "must NOT move rootPath" rule, which assumed rootPath == the bench.
  */
  if (b.frappeApp !== undefined && patch.frappeApp) {
    const framework = "framework" in patch ? patch.framework : current.framework;
    if (hasFramework(framework, "frappe")) {
      const eff = { rootPath: patch.rootPath ?? current.rootPath ?? null, framework: "frappe" as const, frappeApp: patch.frappeApp, benchPath: patch.benchPath ?? current.benchPath ?? null };
      const bench = benchRoot(eff);
      if (bench) { patch.rootPath = `${withoutEndSlashes(bench)}/apps/${patch.frappeApp}`; if (!eff.benchPath) patch.benchPath = bench; }
    }
  }
  // Without an app the project is the whole bench again, and its folder too. The one of the app stayed (#card1797).
  if (b.frappeApp !== undefined && !patch.frappeApp && current.frappeApp && patch.rootPath === undefined) {
    const bench = benchRoot(current);
    if (bench && current.rootPath === `${withoutEndSlashes(bench)}/apps/${current.frappeApp}`) patch.rootPath = bench;
  }
  try {
    const named = Object.keys(patch).filter((k) => typeof was[k] === "string"), next = wordsOf(patch, named);
    const changed = (now: Record<string, string>) => json({ error: "Someone changed this project after you began. Choose which text to keep.", code: "changed", now }, 409);
    let updated: Project | null = null;
    for (let look = 1; !updated; look++) {
      const present = look === 1 ? current : await store.getProject(id);
      if (!present) return fail("project not found", 404);
      // >>> RULE: `was` is compared with what this caller is served, and `now` says no more than that. An address stored
      // long ago can hold a token, and the credential is for an admin's eyes. The same words sent again are no conflict.
      const here = wordsOf(servedProject(present, admin), named), other = named.filter((k) => here[k] !== was[k] && here[k] !== next[k]);
      if (other.length) return changed(wordsOf(here, other));
      try {
        // The store compares once more as it writes. It also refuses when a computer sends its index in that moment: look again.
        updated = await store.updateProject(id, patch, undefined, wordsOf(present, named));
        if (!updated) return fail("project not found", 404);
      } catch (e) {
        if (!isStaleDoc(e)) throw e;
        if (look === LOOKS) return changed({});
      }
    }
    /*
      >>> RULE (security review, round two: the admin check above reads the project BEFORE the
      write): an admin may choose a credential between that read and this write, and the credential
      would then be used on the repository this caller just chose. The write above carries "no
      credential" for that case; an admin's choice can still land AFTER it. So look again: if a
      credential appeared meanwhile and the repository is still this caller's, undo it and say so.
      >>> RULE (round three: the value read before the write was put back, and a second change in
      flight had made that value another one of the caller's): the repository is CLEARED, never
      restored. A credential with no repository is used nowhere (lib/forgeAuth `forgeRepo`) until
      an admin sets the repository again.
    */
    if (repoChange && !admin && !current.forgeCredentialId) {
      const after = await store.getProjectInfo(id);
      if (after?.forgeCredentialId && repoKey(after.repoUrl) === repoKey(patch.repoUrl)) {
        await store.updateProject(id, { repoUrl: null });
        return json({ error: "An owner chose a Git account for this project while your change was being saved, so your change was undone and the project's repository was cleared. The account is not used until an owner sets the repository again.", code: "conflict" }, 409);
      }
    }
    if (admin && (credChange || repoMove)) {
      // The project app can have an account of its own from before it was the project app, and that one wins (`forgeRepo`).
      // What an owner saves here for the same repository is the newer choice, so the older one goes.
      const older = appAccount(updated, updated.frappeApp);
      if (older && repoKey(older.repoUrl) === repoKey(updated.repoUrl)) updated = await store.setAppAccount(id, updated.frappeApp!, null) ?? updated;
      await auditAccount(req, await principalOf(req), updated.repoUrl && updated.forgeCredentialId ? { repoUrl: updated.repoUrl, forgeCredentialId: updated.forgeCredentialId } : null, updated.name);
    }
    return json(servedProject(updated, admin));
  } catch (e) {
    if (/UNIQUE|constraint/i.test((e as Error).message)) return fail("Another project has that name. Choose another one.", 409);
    throw e;
  }
}

/** Move the project to the bin (restorable). What devices pushed about it stays until the bin entry is purged. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req) ?? wrongQuery(req); if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteProject(id, doneBy(req)))) return fail("There is no such project. Nothing was deleted.", 404);
  return json({ ok: true });
}
