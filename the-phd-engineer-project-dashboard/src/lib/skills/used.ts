import "server-only";
import { getDocStore, getStore } from "../store";
import type { DocRow } from "../store/docs";
import { projectFacets } from "../store/collections";
import { SkillError, checkSkillName } from "./contract";

/**
 * The skills Claude Code really used in a project's sessions, remembered for the project.
 *
 * One document, `projectFacets/<projectId>/skillsUsed`: it goes with the project's other facets.
 * The names come from the transcripts (lib/claude/transcript.ts); a person can take a name off the
 * list or put it back.
 *
 * >>> RULE: a name a person removed stays removed, however often Claude uses that skill again. It
 * comes back only when a person puts it back (`setUsedSkill(…, true)`).
 * >>> RESTRICTION: a transcript is data from a device, so a name is stored only when it passes the
 * library's own check, and both lists are capped. A name here is not proof that the library holds
 * such a skill: the reader compares it with the library.
 */

export interface UsedSkill { name: string; firstAt: string; lastAt: string }
export interface UsedSkills { skills: UsedSkill[]; removed: string[] }

interface UsedDoc extends UsedSkills { revision: string }

const FACET = "skillsUsed";
const MAX_USED = 200;
/** Two sessions rarely write at the same moment; a few tries settle it. */
const TRIES = 5;

const listsOf = (row: DocRow<UsedDoc> | null): UsedSkills => ({ skills: row?.skills ?? [], removed: row?.removed ?? [] });

/** The project's list. Empty lists when nothing was recorded yet. */
export async function usedSkills(projectId: string): Promise<UsedSkills> {
  return listsOf(await (await getDocStore()).get<UsedDoc>(projectFacets(projectId), FACET));
}

/**
 * Read, change, write. `next` answers null when there is nothing to write. Resolves null, with nothing
 * written, when the project is not there.
 * >>> WHY the revision: two computers can send a session of the same project at once, and a plain
 * write would drop the name the other one just added.
 */
async function change(projectId: string, next: (now: UsedSkills) => UsedSkills | null): Promise<UsedSkills | null> {
  const docs = await getDocStore();
  const coll = projectFacets(projectId);
  for (let i = 0; i < TRIES; i++) {
    const row = await docs.get<UsedDoc>(coll, FACET);
    const now = listsOf(row);
    const to = next(now);
    if (!to) return now;
    // >>> WHY only for the first name: a list is made once in a project's life, and a session is sent every
    // 20 seconds. One that goes on after its project was deleted for good must not make a new list (#card1563).
    if (!row && !(await (await getStore()).getProjectInfo(projectId))) return null;
    const data = { ...to, revision: crypto.randomUUID() };
    if (row ? await docs.patch(coll, FACET, data, row.revision) : await docs.create(coll, FACET, data)) return to;
  }
  throw new Error("the project's list of used skills kept changing; try again");
}

/** Add the names Claude used at `at`. Writes only when one of them is new to the list. Resolves false when the project is not there. */
export async function noteUsedSkills(projectId: string, names: readonly string[], at: string): Promise<boolean> {
  const good = [...new Set(names)].filter((n) => checkSkillName(n).ok);
  if (!good.length) return true;
  const lists = await change(projectId, ({ skills, removed }) => {
    const known = new Set([...removed, ...skills.map((s) => s.name)]);
    const fresh = good.filter((n) => !known.has(n)).slice(0, Math.max(0, MAX_USED - skills.length));
    if (!fresh.length) return null;
    return {
      skills: [
        ...skills.map((s) => (good.includes(s.name) && at > s.lastAt ? { ...s, lastAt: at } : s)),
        ...fresh.map((name) => ({ name, firstAt: at, lastAt: at })),
      ],
      removed,
    };
  });
  return lists !== null;
}

/** A person's choice: false takes the name off the list and remembers that, true puts it back. */
export async function setUsedSkill(projectId: string, name: string, shown: boolean): Promise<UsedSkills> {
  const check = checkSkillName(name);
  if (!check.ok) throw new SkillError(400, check.code, check.message);
  const lists = await change(projectId, ({ skills, removed }) => {
    const listed = skills.some((s) => s.name === name);
    if (shown) {
      if (listed && !removed.includes(name)) return null;
      const at = new Date().toISOString();
      return { skills: listed ? skills : [...skills, { name, firstAt: at, lastAt: at }].slice(-MAX_USED), removed: removed.filter((n) => n !== name) };
    }
    if (!listed && removed.includes(name)) return null;
    return { skills: skills.filter((s) => s.name !== name), removed: [...removed.filter((n) => n !== name), name].slice(-MAX_USED) };
  });
  return lists ?? listsOf(null);
}
