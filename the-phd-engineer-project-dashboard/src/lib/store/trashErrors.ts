import { isStaleDoc } from "./rows";

/**
 * Why a restore could not happen — phrased for the person looking at the Bin, not for a log.
 *
 * >>> A restore is the one operation whose failure is ALWAYS actionable: either the thing it lived
 * in is gone (restore that first) or something newer sits in its place (rename or remove that).
 * A bare 500 tells the person neither, and the entry stays in the bin looking broken.
 */
export class RestoreBlocked extends Error {
  readonly status = 409;
  constructor(message: string) { super(message); this.name = "RestoreBlocked"; }
}

/** Is `err` a `RestoreBlocked`? By name, not `instanceof`: the store may come from another copy of this file (see `isStaleDoc`). */
export function isRestoreBlocked(err: unknown): err is RestoreBlocked {
  return err instanceof Error && err.name === "RestoreBlocked";
}

/**
 * The bin entry is a thing the dashboard no longer has at all (see rawRows.ts — a mind-map deleted
 * before mind-maps were removed). There is nothing to wait for and nothing to move out of the way,
 * so the only honest instruction is the one that ends it.
 */
export function explainRetired(feature: string, trashRow: { label?: unknown }): string {
  return `“${String(trashRow.label ?? "This item")}” can't come back — ${feature} were removed from the dashboard, so there is nowhere to restore it to. Delete it from the bin instead.`;
}

/** An asset that was deleted before 27 Dec 2026, and whose bytes went when a newer file got its storage name (#card1581). */
export function explainOverwritten(trashRow: { label?: unknown }): string {
  return `“${String(trashRow.label ?? "This item")}” can't come back. A newer file was stored over it under the same name before 27 Dec 2026, so nothing of it is left. Delete it from the bin instead.`;
}

/** `projectGone`: the project of this entry is not there. It is in the Bin, because its entries go with it when it is deleted for good. */
export function explainRestoreFailure(e: unknown, trashRow: { kind?: unknown; label?: unknown; origin?: unknown }, projectGone = false): string {
  const raw = e instanceof Error ? e.message : String(e);
  const what = `“${String(trashRow.label ?? "This item")}”`;
  if (isStaleDoc(e)) return `${what} is no longer in the bin. It was restored or deleted for good a moment ago.`;
  if (/FOREIGN KEY/i.test(raw)) {
    const first = projectGone ? "Its project is in the Bin too. Restore the project first"
      : trashRow.kind === "drive" ? "Its folder in the Drive is in the Bin too. Restore the folder first"
      : trashRow.kind === "connection" ? "The project it leads to is in the Bin too. Restore that project first" : "";
    if (first) return `${what} can't come back yet. ${first}, then try again.`;
    const where = trashRow.origin ? ` It used to live in ${String(trashRow.origin)}.` : "";
    return `${what} can't come back yet — what it belonged to is gone.${where} Restore that first, then try again.`;
  }
  if (/UNIQUE|constraint failed|duplicate/i.test(raw)) {
    return `${what} can't come back — something newer already occupies its place. Rename or remove that first, then try again.`;
  }
  return `${what} could not be restored: ${raw}`;
}
