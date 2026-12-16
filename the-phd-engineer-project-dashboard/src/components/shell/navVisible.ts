/**
 * Is a navigation entry offered on this server?
 *
 * Pure and free of imports, so the rule has a test without loading the icons (`nav.ts` imports
 * them). Read by the sidebar and by the command palette: one rule, so an entry can never be
 * hidden in one and offered in the other.
 *
 * >>> RULE: an entry is shown only where it leads somewhere. "Access" needs sign-in (there is
 * nobody to manage otherwise). "Machine" needs a machine view (`machineViewOn()` in
 * `lib/runtime.ts`): on Cloud Run, on Windows and wherever sign-in is off, the page would only
 * say why it shows nothing.
 * >>> RESTRICTION: this decides what is OFFERED, not what is allowed. The route behind each page
 * checks the caller itself; hiding an entry protects nothing.
 */
export interface NavCondition { authOnly?: boolean; machineOnly?: boolean }

export function navVisible(item: NavCondition, runtime: { authRequired: boolean; machine: boolean }): boolean {
  if (item.authOnly && !runtime.authRequired) return false;
  if (item.machineOnly && !runtime.machine) return false;
  return true;
}
