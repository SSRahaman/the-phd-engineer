import "server-only";
import { audit } from "../auth/audit";
import { publish } from "../live";
import { getDocStore } from "../store";
import { SKILL_INSTALLS, SKILLS, skillVersions } from "../store/collections";
import { SKILL_LIMITS } from "./contract";
import { sweepUploads } from "./uploads";

/**
 * The skills library's part of the daily tidy-up (design §9). `runHousekeeping` in `lib/files.ts`
 * calls `sweepSkills` once a day; nothing else does.
 *
 * Two halves are here:
 *  1. upload sessions past their hour are closed, with the files they had staged (`sweepUploads`);
 *  2. a skill deleted longer ago than the restore window loses its rows (`purgeDeletedSkills`).
 *
 * >>> WHAT IS NOT HERE YET: removing the BYTES nothing refers to any more (`skills/blobs/`,
 * `skills/manifests/`). A purge only removes rows; the files a purged skill used stay in the
 * bucket until that sweep exists. Nothing reads them, so they cost storage and nothing else.
 *
 * >>> RULE: this file only ever removes what a person can no longer get back. A deleted skill is
 * restorable for `SKILL_LIMITS.deletedDays`; `restoreSkill` refuses after that, and only then —
 * plus the margin below — does the purge touch it.
 */

export interface SkillsSweepReport {
  /** upload sessions past their hour that were closed, with what they had staged */
  uploads: number;
  /** skills deleted longer ago than the restore window whose rows are now gone */
  purged: number;
  /** the first thing that went wrong; every half that could run still ran */
  error?: string;
}

const DAY_MS = 86_400_000;
/** Skills read per query while walking the collection in id order. */
const PAGE = 200;

/**
 * How long past the restore window a deleted skill is left alone.
 * >>> WHY a margin: `restoreSkill` and this purge read the same `deletedAt` against two clocks —
 * the instance that serves the click and the instance that runs housekeeping. Without a margin a
 * restore that starts in the window's last moment could be patching a row this purge is in the
 * middle of removing, and the skill would come back with no versions. An hour is far more than
 * two servers' clocks differ, and it delays freeing a name by an hour after thirty days.
 */
export const PURGE_MARGIN_MS = 3_600_000;

interface DeletedLite { deletedAt?: string | null }

/** Is this skill row past the restore window, by more than the margin? A date that cannot be read is never "old". */
function pastRestore(row: DeletedLite | null, now: number): boolean {
  if (!row?.deletedAt) return false;
  const at = Date.parse(row.deletedAt);
  return Number.isFinite(at) && now - at > SKILL_LIMITS.deletedDays * DAY_MS + PURGE_MARGIN_MS;
}

/**
 * Remove the rows of every skill that was deleted longer ago than the restore window: its
 * versions, what devices had reported about it, then the skill itself. The name is free again
 * afterwards. Answers the names it removed and what went wrong (one skill failing does not stop
 * the others; it is tried again tomorrow).
 */
export async function purgeDeletedSkills(now: number = Date.now()): Promise<{ purged: string[]; errors: string[] }> {
  const docs = await getDocStore();
  const purged: string[] = [];
  const errors: string[] = [];
  let afterId: string | undefined;
  for (;;) {
    // In id order with a cursor (never an offset): a row removed on this page cannot slide the next page past one.
    const page = await docs.query<DeletedLite>(SKILLS, { limit: PAGE, ...(afterId ? { afterId } : {}) });
    for (const seen of page) {
      if (!pastRestore(seen, now)) continue;
      const name = seen.id;   // a skill's document id IS its name (store/collections.ts)
      try {
        // >>> WHY read it again: the page may be seconds old by the time this skill's turn comes.
        // Whatever the row says NOW decides — a row that was restored, or replaced, is left alone.
        if (!pastRestore(await docs.get<DeletedLite>(SKILLS, name), now)) continue;
        /*
          >>> RULE: the skill's own row goes LAST. While it exists the name is taken (an upload to a
          deleted name is refused), so a run that stops halfway leaves a deleted skill with fewer
          rows, and tomorrow's run finishes the job. The other order would free the name first: a
          new skill created under it would find the old skill's version rows and take them for its
          own history — old instructions offered as "go back to v3" of a skill that never had them.
        */
        await docs.deleteWhere(skillVersions(name));
        await docs.deleteWhere(SKILL_INSTALLS, { where: [["name", "==", name]] });
        await docs.delete(SKILLS, name);
        audit("skill.purge", { actor: "housekeeping", detail: name });
        purged.push(name);
      } catch (e) {
        errors.push(`${name}: ${(e as Error).message}`);
      }
    }
    if (page.length < PAGE) break;
    afterId = page.at(-1)!.id;
  }
  // The Skills page lists what can still be restored; a purged skill has to leave that list.
  if (purged.length) publish({ area: "skills", action: "purge", projectId: null, entityId: null, by: null });
  return { purged, errors };
}

/**
 * The skills half of housekeeping. Never throws: each half is tried, and the first failure is
 * reported in `error` so the cron route and the Files settings page can show it.
 */
export async function sweepSkills(now: number = Date.now()): Promise<SkillsSweepReport> {
  const report: SkillsSweepReport = { uploads: 0, purged: 0 };
  const errors: string[] = [];
  try {
    report.uploads = await sweepUploads(now, errors);
  } catch (e) {
    errors.push(`upload sessions: ${(e as Error).message}`);
  }
  try {
    const r = await purgeDeletedSkills(now);
    report.purged = r.purged.length;
    errors.push(...r.errors);
  } catch (e) {
    errors.push(`deleted skills: ${(e as Error).message}`);
  }
  if (errors.length) {
    report.error = (errors.length > 1 ? `${errors[0]} (and ${errors.length - 1} more)` : errors[0]).slice(0, 300);
    for (const m of errors) console.error("[housekeeping] skills:", m);
  }
  return report;
}
