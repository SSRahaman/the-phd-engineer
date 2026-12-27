import "server-only";
import { stripTags } from "./longText";
import type { DataStore, SopStep } from "./store/types";

const words = (s: SopStep) => stripTags(s.text).replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The SOP steps Claude must follow in one place: the project's own steps, then, inside one app of a
 * Frappe bench, the steps that only that app adds.
 *
 * >>> WHY both: an app's steps are stored apart from the bench's. Reading only the app's told a
 * session in an app without steps of its own that the project has no SOP at all.
 *
 * >>> RULE: anything that tells Claude what to follow reads the steps here. `store.listSop` returns
 * one scope only, which is right for the SOP tab, where a person edits that scope.
 *
 * `shared` is the project's part alone. `.phd/SOP.md` sits at the bench root and every app reads
 * it, so it holds `shared` whichever app the session is in.
 */
export async function sopInForce(store: DataStore, projectId: string, app?: string | null): Promise<{ shared: SopStep[]; all: SopStep[] }> {
  const scope = app?.trim() || null;
  const [shared, own] = await Promise.all([store.listSop(projectId), scope ? store.listSop(projectId, scope) : []]);
  return { shared, all: joinSop(shared, own) };
}

/** The bench's steps, then an app's own. A step copied from the bench into the app is one rule, not two. */
export function joinSop(shared: SopStep[], own: SopStep[]): SopStep[] {
  const known = new Set(shared.map(words));
  return [...shared, ...own.filter((s) => !known.has(words(s)))];
}
