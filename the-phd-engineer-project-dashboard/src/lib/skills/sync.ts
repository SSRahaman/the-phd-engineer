import "server-only";
import { publish } from "../live";
import { getDocStore } from "../store";
import { SKILLS, SKILL_INSTALLS } from "../store/collections";
import { checkSkillName, isSha256, SEQ_MAX, skillError, type SkillInstalled, type SkillRef, type SkillSyncItem, type SkillSyncResult } from "./contract";

/*
  What a computer has installed, and what it should do about it (design §7, `POST /api/skills/sync`).

  A device reports its installed skills when a session starts. The answer is three lists: skills
  marked for auto-sync with an outdated global copy, skills marked "on every device" that it does
  not have, and skills it holds that were deleted from the library.

  >>> RULE: only a PUBLISHED version is ever offered. A version that waits for the owner is not
  named here at all, so a device cannot install it by following this answer.
  >>> RULE: the report REPLACES what the server knew about this device — a skill the device no
  longer lists is no longer counted as installed. That is what makes "3 devices behind" on the
  Skills page true rather than a history of everything ever installed.
  >>> WHY rows are only written when they differ: every session start on every device calls this.
  A device that is up to date costs two reads and no write.
  >>> RESTRICTION: the caller decides WHICH device (the route checks `speaksFor`). This function
  trusts `deviceId` and nothing else in the body: every entry is validated, and a bad one refuses
  the whole report, so a half-understood report can never delete rows.
*/

/** More than any machine holds; a report longer than this is refused, not truncated. */
export const SYNC_MAX_INSTALLED = 500;

type InstallRow = { deviceId: string; name: string; seq: number; label: string; digest: string; scope: "user" | "project"; lite: boolean; at: string };
interface SkillRowLite { name: string; published: SkillRef | null; autoInstall: boolean; bytes: number; deletedAt?: string | null }

export const installId = (deviceId: string, name: string, scope: string): string => `${deviceId}.${name}.${scope}`;

/** Validate a report. Throws `bad_request` naming the first thing wrong. */
export function cleanInstalled(input: unknown): SkillInstalled[] {
  if (!Array.isArray(input)) throw skillError("bad_request", "installed is a list of { name, digest, seq, scope, lite }.");
  if (input.length > SYNC_MAX_INSTALLED) throw skillError("bad_request", `A device reports at most ${SYNC_MAX_INSTALLED} installed skills.`);
  const seen = new Set<string>();
  const out: SkillInstalled[] = [];
  for (const raw of input) {
    const e = raw as Partial<SkillInstalled> | null;
    if (!e || typeof e !== "object") throw skillError("bad_request", "Each installed skill is { name, digest, seq, scope, lite }.");
    const name = checkSkillName(e.name);
    if (!name.ok) throw skillError("bad_request", `"${String(e.name).slice(0, 80)}" is not a skill name.`);
    if (!isSha256(e.digest)) throw skillError("bad_request", `${name.name}: digest is 64 lower-case hex characters.`);
    if (!Number.isInteger(e.seq) || (e.seq as number) < 1 || (e.seq as number) > SEQ_MAX) throw skillError("bad_request", `${name.name}: seq is a version number.`);
    if (e.scope !== "user" && e.scope !== "project") throw skillError("bad_request", `${name.name}: scope is "user" or "project".`);
    if (typeof e.lite !== "boolean") throw skillError("bad_request", `${name.name}: lite is true or false.`);
    const key = `${name.name}.${e.scope}`;
    if (seen.has(key)) throw skillError("bad_request", `${name.name} is listed twice for the same scope.`);
    seen.add(key);
    out.push({ name: name.name, digest: e.digest, seq: e.seq as number, scope: e.scope, lite: e.lite });
  }
  return out;
}

/** Record what `deviceId` holds, and answer what it should update, install and stop expecting. */
export async function syncInstalls(deviceId: string, installedRaw: unknown): Promise<SkillSyncResult> {
  const installed = cleanInstalled(installedRaw);
  const docs = await getDocStore();
  const [skills, before] = await Promise.all([
    docs.query<SkillRowLite>(SKILLS, { limit: 2000 }),
    docs.query<InstallRow>(SKILL_INSTALLS, { where: [["deviceId", "==", deviceId]], limit: SYNC_MAX_INSTALLED * 2 }),
  ]);
  const live = new Map(skills.filter((s) => !s.deletedAt).map((s) => [s.name, s]));

  /* ── record ── */
  const at = new Date().toISOString();
  const known = new Map(before.map((r) => [r.id, r]));
  let changed = 0;
  for (const i of installed) {
    const id = installId(deviceId, i.name, i.scope);
    const was = known.get(id);
    known.delete(id);
    if (was && was.digest === i.digest && was.seq === i.seq && was.lite === i.lite) continue;
    // The label is the library's own when this is its published version; otherwise the plain number.
    const pub = live.get(i.name)?.published;
    const row: InstallRow = { deviceId, name: i.name, seq: i.seq, label: pub && pub.digest === i.digest ? pub.label : `v${i.seq}`, digest: i.digest, scope: i.scope, lite: i.lite, at };
    await docs.set(SKILL_INSTALLS, id, row);
    changed++;
  }
  for (const id of known.keys()) { await docs.delete(SKILL_INSTALLS, id); changed++; }
  // The Skills pages count devices and "behind"; they refresh only when a report changed something.
  if (changed) publish({ area: "skills", action: "sync", projectId: null, entityId: deviceId, by: null });

  /* ── answer ── */
  const itemOf = (s: SkillRowLite): SkillSyncItem => ({ autoSync: true, name: s.name, seq: s.published!.seq, label: s.published!.label, digest: s.published!.digest, bytes: s.bytes || 0 });
  const have = new Set(installed.filter((i) => i.scope === "user").map((i) => i.name));
  const updates = new Map<string, SkillSyncItem>();
  const removed = new Set<string>();
  for (const i of installed) {
    const s = live.get(i.name);
    if (!s) { removed.add(i.name); continue; }
    if (i.scope === "user" && s.autoInstall && s.published && s.published.digest !== i.digest) updates.set(s.name, itemOf(s));
  }
  const autoInstall = [...live.values()].filter((s) => s.autoInstall && s.published && !have.has(s.name)).map(itemOf);
  const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { updates: [...updates.values()].sort(byName), autoInstall: autoInstall.sort(byName), removed: [...removed].sort() };
}

/** A device was removed from the dashboard: forget what it had installed. */
export async function forgetDeviceInstalls(deviceId: string): Promise<number> {
  return (await getDocStore()).deleteWhere(SKILL_INSTALLS, { where: [["deviceId", "==", deviceId]] });
}
