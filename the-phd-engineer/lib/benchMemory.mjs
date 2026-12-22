/**
 * Which Claude memory is missing on this computer — the half of the bench rule only a device can know.
 *
 * The dashboard's rule ("Memory on this bench", src/lib/standingRules.ts there) says where memory
 * lives: `<bench>/apps/<app>/.claude` for one app, `<bench>/.claude` for what all apps share. The
 * dashboard cannot see a disk, so SessionStart and `phd link` look here and name what is not there.
 *
 * >>> RESTRICTION: this only LOOKS. phd does not create the folders. Each app is its own Git
 * repository: `bench update` stops on an uncommitted file in one, and a starter written on two
 * computers makes `git pull` fail on the second. Claude writes real notes and commits them.
 *
 * >>> RULE: a stock Frappe app is never named (index/frappe.mjs `isStockApp`, by its git remote
 * first). Naming it would ask Claude to write in code it must not touch.
 */
import { lstat, stat } from "node:fs/promises";
import path from "node:path";
import { benchContext, isAppName, isStockApp } from "./index/frappe.mjs";

export const INDEX_REL = ".claude/memory/MEMORY.md";

const isDir = async (p) => { try { return (await lstat(p)).isDirectory(); } catch { return false; } };
/** A link counts as there: a shared `.claude` is the owner's arrangement. Any answer but "not found" does too. */
const absent = async (p) => { try { await stat(p); return false; } catch (e) { return e?.code === "ENOENT"; } };

/**
 * The memory indexes that are missing, as paths relative to the bench.
 * @param {string} root         the linked folder: a bench, or one app of it
 * @param {string | null} app   the app being worked on, else the project app. An app linked on its own is known without it
 * @returns {Promise<string[]>} e.g. `["apps/sales_app/.claude/memory/MEMORY.md", ".claude/memory/MEMORY.md"]`
 */
export async function missingMemory(root, app) {
  const at = await benchContext(root);
  if (!at) return [];
  const out = [];
  const name = app ?? at.app;
  const dir = isAppName(name ?? "") ? path.join(at.bench, "apps", name) : null;
  // an app linked on its own answers only for itself; an app that is not on this computer, or is a link to elsewhere, is not named
  if (dir && (at.app === null || at.app === name) && await isDir(dir) && !(await isStockApp(dir)) && await absent(path.join(dir, INDEX_REL))) out.push(`apps/${name}/${INDEX_REL}`);
  if (at.app === null && await absent(path.join(at.bench, INDEX_REL))) out.push(INDEX_REL);
  return out;
}

/** What Claude is told at the start of a session. "" when nothing is missing. Fits beside a full brief (hooks.mjs). */
export function memoryNote(missing) {
  if (!missing.length) return "";
  return `## Missing on this computer\n${missing.map((p) => `- \`${p}\`${p === INDEX_REL ? " (the bench)" : ""}`).join("\n")}\nCreate ${missing.length > 1 ? "them" : "it"} before your first change, as "Memory on this bench" above says.`;
}
