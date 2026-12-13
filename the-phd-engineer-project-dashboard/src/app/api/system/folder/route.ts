import { pickFolder, resolveFolder, checkFolder, pickFile, resolveFile, checkFile } from "@/lib/system/folder";
import { scanBench } from "@/lib/frappeScan";
import { json, fail, guard, readJson } from "@/lib/api";

/**
 * Turn a user gesture into a real folder path on the machine running the dashboard.
 *
 *   { action: "pick" }                          → open the OS folder chooser
 *   { action: "resolve", name, entries? }       → locate a DROPPED folder by name
 *   { action: "check", path }                   → validate a typed path
 *   { action: "pick-file" }                     → open the OS FILE chooser (restore archive)
 *   { action: "resolve-file", name, size?, hintDirs? } → locate a DROPPED file by name
 *   { action: "check-file", path }              → validate a typed FILE path
 *   { action: "frappe-apps", path }             → list the apps in a bench (create-time app picker)
 *
 * >>> RESTRICTION: this only ever REPORTS paths — it never reads file contents, and it
 * never writes. The dialog is user-driven (they choose, or cancel), and `resolve` only
 * looks for directories under the user's own home. It stays a local-first affordance:
 * on a remote/headless install there is no dialog and no shared filesystem, so the
 * typed field remains the fallback and the UI says so.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ action?: string; name?: string; entries?: string[]; path?: string; size?: number; hintDirs?: string[] }>(req);

  switch (b.action) {
    case "pick": {
      const r = await pickFolder();
      return json({ path: r.path, cancelled: !r.path && !r.reason, reason: r.reason ?? null });
    }
    case "resolve": {
      if (!b.name) return fail("name is required");
      const entries = Array.isArray(b.entries) ? b.entries.slice(0, 20).map((e) => String(e).slice(0, 400)) : [];
      const r = await resolveFolder(String(b.name).slice(0, 200), entries);
      return json(r);
    }
    case "check": {
      if (!b.path) return fail("path is required");
      return json(await checkFolder(String(b.path).slice(0, 1000)));
    }
    case "pick-file": {
      const r = await pickFile();
      return json({ path: r.path, cancelled: !r.path && !r.reason, reason: r.reason ?? null });
    }
    case "resolve-file": {
      if (!b.name) return fail("name is required");
      const size = typeof b.size === "number" && b.size >= 0 ? b.size : undefined;
      const hintDirs = Array.isArray(b.hintDirs) ? b.hintDirs.slice(0, 8).map((d) => String(d).slice(0, 1000)) : [];
      return json(await resolveFile(String(b.name).slice(0, 300), { size, hintDirs }));
    }
    case "check-file": {
      if (!b.path) return fail("path is required");
      return json(await checkFile(String(b.path).slice(0, 1000)));
    }
    case "frappe-apps": {
      // Look inside a bench BEFORE a project exists, so "New project → Frappe" can offer the
      // real apps under apps/ to pick as the actual project. Validate the folder first, then
      // the same read-only on-disk scan the project's Frappe tab uses.
      if (!b.path) return fail("path is required");
      const folder = await checkFolder(String(b.path).slice(0, 1000));
      if (!folder.ok) return fail(folder.reason ?? "that folder can't be used");
      // `empty` lets the create flow offer to BOOTSTRAP a fresh bench (empty folder) vs. scan an
      // existing one. `scanBench` covers the "existing bench/app" case.
      return json({ ...(await scanBench(String(b.path).slice(0, 1000))), empty: !!folder.empty });
    }
    default:
      return fail('action must be "pick", "resolve", "check" or "frappe-apps"');
  }
}
