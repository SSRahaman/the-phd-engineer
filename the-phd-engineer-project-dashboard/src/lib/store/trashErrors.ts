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

/** The entry is there and what it holds is not all gone: on Firestore a large deletion takes a few seconds. */
export function explainStillDeleted(trashRow: { label?: unknown }): string {
  return `“${String(trashRow.label ?? "This item")}” is still being deleted. Try again in a few minutes.`;
}

/** A restore of it still goes on, or was cut off. What did not come back yet is in the entry and nowhere else. */
export function explainHalfBack(trashRow: { label?: unknown }): string {
  return `Not all of “${String(trashRow.label ?? "This item")}” is back yet. Choose Restore again, and it leaves the Bin when everything is there.`;
}

/** Its deletion was cut off. What is gone is in the entry and nowhere else, and the rest is still on its page. */
export function explainHalfGone(trashRow: { label?: unknown }): string {
  return `A part of “${String(trashRow.label ?? "This item")}” is still there, because its deletion was stopped half way. Choose Restore to get all of it back. To delete it for good, delete that part first.`;
}

/** Somebody deleted it while a restore of it still went on. Both entries together have all of it. */
export function explainDeletedAgain(trashRow: { label?: unknown }): string {
  return `“${String(trashRow.label ?? "This item")}” was deleted again while it came back. The Bin has it twice now. Restore the newest one first, then this one.`;
}

/** The entry of a connection between two projects, of which the other one was deleted for good. */
export function explainLeadsNowhere(trashRow: { label?: unknown }): string {
  return `“${String(trashRow.label ?? "This item")}” can't come back. The project it leads to was deleted for good. Delete it from the bin instead.`;
}

/** `project`: the one in the Bin that has to come back first. `own` when the entry belongs to it, not when it is only connected to it. */
export function explainRestoreFailure(e: unknown, trashRow: { kind?: unknown; label?: unknown; origin?: unknown }, project?: { name: string; own: boolean }): string {
  const raw = e instanceof Error ? e.message : String(e);
  const what = `“${String(trashRow.label ?? "This item")}”`;
  if (isStaleDoc(e)) return `${what} is no longer in the bin. It was restored or deleted for good a moment ago.`;
  if (/FOREIGN KEY/i.test(raw)) {
    const first = project?.own ? `Its project “${project.name}” is in the Bin too. Restore the project first`
      : project && trashRow.kind === "project" ? `It is connected to “${project.name}”, which is in the Bin too. Restore “${project.name}” first`
      : project ? `The project it leads to, “${project.name}”, is in the Bin too. Restore that project first`
      : trashRow.kind === "drive" ? "Its folder in the Drive is in the Bin too. Restore the folder first" : "";
    if (first) return `${what} can't come back yet. ${first}, then try again.`;
    const where = trashRow.origin ? ` It used to live in ${String(trashRow.origin)}.` : "";
    return `${what} can't come back yet — what it belonged to is gone.${where} Restore that first, then try again.`;
  }
  if (/UNIQUE|constraint failed|duplicate/i.test(raw)) {
    return `${what} can't come back — something newer already occupies its place. Rename or remove that first, then try again.`;
  }
  return `${what} could not be restored: ${raw}`;
}
