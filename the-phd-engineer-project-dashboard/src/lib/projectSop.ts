import "server-only";
import type { TextScope } from "./appScope";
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
 * it, so it holds `shared` whichever app the session is in. A project that is one app has no other
 * app to keep out, so there it holds every step.
 */
export async function sopInForce(store: DataStore, { id, app, joined }: TextScope): Promise<{ shared: SopStep[]; all: SopStep[] }> {
  const [shared, own] = await Promise.all([store.listSop(id), app ? store.listSop(id, app) : []]);
  const all = joinSop(shared, own);
  return { shared: joined ? all : shared, all };
}

/** The bench's steps, then an app's own. A step copied from the bench into the app is one rule, not two. */
export function joinSop(shared: SopStep[], own: SopStep[]): SopStep[] {
  const known = new Set(shared.map(words));
  return [...shared, ...own.filter((s) => !known.has(words(s)))];
}
