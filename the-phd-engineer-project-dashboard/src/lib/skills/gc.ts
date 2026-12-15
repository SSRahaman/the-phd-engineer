import "server-only";
import { audit } from "../auth/audit";
import { publish } from "../live";
import { getDocStore, getObjectStore } from "../store";
import { SETTINGS, SKILL_INSTALLS, SKILL_UPLOADS, SKILLS, skillVersions } from "../store/collections";
import type { ObjectListing, ObjectStore } from "../store/types";
import { loadManifest } from "./blobs";
import { SKILL_LIMITS } from "./contract";
import { eachLimit } from "./pool";
import { sweepUploads } from "./uploads";

/**
 * The skills library's part of the daily tidy-up (design §9). `runHousekeeping` in `lib/files.ts`
 * calls `sweepSkills` once a day; nothing else does.
 *
 * Three halves are here, in this order:
 *  1. upload sessions past their hour are closed, with the files they had staged (`sweepUploads`);
 *  2. a skill deleted longer ago than the restore window loses its rows (`purgeDeletedSkills`);
 *  3. the bytes no row names any more leave the bucket (`sweepSkillBytes`): a purged skill's
 *     files, the files of versions that aged out of a skill's history, and what an upload left
 *     behind when its row disappeared before step 1 got to it.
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
  /** objects removed from the bucket because no version names them any more */
  files: number;
  /** what those objects weighed */
  bytes: number;
  /** how far the look through the bucket got (see `BytesSweep.state`) */
  sweep: BytesSweep["state"];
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

/* ── the bytes no row names any more ────────────────────────────────────────────────────────── */

/**
 * How long an object must have gone unchanged before the sweep may remove it.
 * >>> WHY a day: see `REUSE_FRESH_MS` in blobs.ts. A writer that reuses a stored file makes sure it
 * is younger than 12 hours and names it in a row within one request; this sweep stops deleting
 * `SWEEP_MAX_MS` after it read the rows. 12 h + 1 h + 1 h is well inside 24 h, so a file some row
 * is about to name is never old enough to remove. test/skillsGc.test.ts holds the three numbers
 * to that sum.
 */
export const SWEEP_GRACE_MS = SKILL_LIMITS.gcGraceHours * 3_600_000;
/** The longest a sweep may go on deleting after it read the rows. Past it the picture is too old to act on. */
export const SWEEP_MAX_MS = 3_600_000;
/** What one daily run spends looking through the bucket. The scheduler waits 300 s for ALL of housekeeping. */
const SWEEP_BUDGET_MS = 120_000;
/** Objects asked for per listing. A listing that comes back full is split by the next character of the name. */
const LIST_LIMIT = 10_000;
/** Bucket calls in flight at once. */
const POOL = 8;
/** Where the next run starts when this one ran out of time. id in SETTINGS. */
const SWEEP_CURSOR = "skillsSweep";

const HEX = "0123456789abcdef";
const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const SHA_RE = /^[0-9a-f]{64}$/;
/*
  >>> RULE: the sweep only ever removes an object whose key has EXACTLY the shape this library
  writes. Anything else under these prefixes (an adapter's half-written temp file, a `.keep`, a file
  a person dropped in by hand) is not ours to judge and is left where it is.
*/
const BLOB_KEY = /^skills\/blobs\/([0-9a-f]{2})\/([0-9a-f]{64})$/;
const MANIFEST_KEY = /^skills\/manifests\/([0-9a-f]{64})\.json$/;
const STAGING_KEY = /^skills\/staging\/([A-Za-z0-9_-]{20,40})\/(?:[0-9a-f]{64}(?:\.p\d{4}|\.ok)?|files\.json)$/;

/** The parts the bucket is looked through in: the file lists, the staging area, then 256 folders of file bytes. */
const UNITS = 2 + 256;

export interface BytesSweep {
  /** objects removed */
  files: number;
  /** what they weighed */
  bytes: number;
  /**
   * "done": every part of the bucket was looked at. "partial": time ran out; the next run carries
   * on where this one stopped. "skipped": nothing was looked at — no version exists at all, or the
   * rows could not all be read (then `errors` says why).
   */
  state: "done" | "partial" | "skipped";
  errors: string[];
}

export interface SweepOptions {
  /** how long to look through the bucket (default 2 minutes; never more than `SWEEP_MAX_MS`) */
  budgetMs?: number;
  /** objects per listing (tests make it small to reach the split) */
  listLimit?: number;
  /** the clock (tests move it) */
  clock?: () => number;
  /** the bucket (tests stand in between) */
  store?: ObjectStore;
}

/** Every file list a version row names, and every file those lists name. */
interface Live { digests: Set<string>; blobs: Set<string> }

/**
 * Read what is in use: every version row of every skill row (deleted-but-restorable skills
 * included — their rows exist until the purge above removes them), then each row's file list.
 *
 * >>> RULE: this either returns the WHOLE picture or throws. A version row without a digest, a
 * file list that is missing or cannot be parsed, a query that fails: each means some file may be
 * in use that this function could not name, and the caller then removes nothing at all.
 */
async function readLive(): Promise<Live> {
  const docs = await getDocStore();
  const named = new Map<string, string>();   // digest → which version, for the message when it cannot be read
  let afterSkill: string | undefined;
  for (;;) {
    const skills = await docs.query<Record<string, unknown>>(SKILLS, { limit: PAGE, ...(afterSkill ? { afterId: afterSkill } : {}) });
    for (const skill of skills) {
      let afterRow: string | undefined;
      for (;;) {
        const rows = await docs.query<{ digest?: unknown; seq?: unknown }>(skillVersions(skill.id), { limit: PAGE, ...(afterRow ? { afterId: afterRow } : {}) });
        for (const row of rows) {
          const where = `version ${String(row.seq ?? row.id)} of "${skill.id}"`;
          if (typeof row.digest !== "string" || !SHA_RE.test(row.digest)) throw new Error(`${where} does not say which file list it uses`);
          named.set(row.digest, where);
        }
        if (rows.length < PAGE) break;
        afterRow = rows.at(-1)!.id;
      }
    }
    if (skills.length < PAGE) break;
    afterSkill = skills.at(-1)!.id;
  }
  const blobs = new Set<string>();
  await eachLimit([...named], POOL, async ([digest, where]) => {
    let files: readonly { sha256: string }[];
    try {
      files = (await loadManifest(digest)).files;
    } catch (e) {
      throw new Error(`the file list of ${where} could not be read (${(e as Error).message})`);
    }
    for (const f of files) blobs.add(f.sha256);
  });
  return { digests: new Set(named.keys()), blobs };
}

/**
 * Hand every object under `prefix` to `onPage`, one listing at a time.
 * >>> WHY the split: `ObjectStore.list` answers at most `limit` objects and has no "next page".
 * A listing that comes back full is therefore asked again in narrower pieces — the same prefix
 * plus each character a name can continue with — until every piece fits. Names that continue
 * with any other character are not ours (see the key shapes above) and are not looked at.
 */
async function listSplit(
  store: ObjectStore, prefix: string, alphabet: string, limit: number,
  onPage: (page: ObjectListing[]) => Promise<void>, depth = 0,
): Promise<void> {
  const page = await store.list(prefix, limit);
  if (page.length < limit) return onPage(page);
  if (depth >= 8) throw new Error(`there are too many objects under ${prefix} to list`);
  for (const ch of alphabet) await listSplit(store, prefix + ch, alphabet, limit, onPage, depth + 1);
}

/**
 * Remove from the bucket what no version names any more (design §9).
 *
 * The order is the whole safety argument, so it is spelled out:
 *  1. note the time; "old" means unchanged since a day before THAT moment;
 *  2. read every row (`readLive`) — fail → remove nothing;
 *  3. look through the bucket part by part; an object is a candidate only if its key has the
 *     library's exact shape, no row names it, and its listing says it is old;
 *  4. each candidate is removed with `deleteIfOlder`, which looks again and deletes in one step,
 *     so a file a writer touched or stored again since the listing stays (blobs.ts);
 *  5. stop one hour after step 1 at the latest, wherever the run is.
 *
 * >>> RESTRICTION: with NO version row at all, nothing is removed. An empty library is exactly
 * what a wrong database looks like (a fresh project, a restore, `PHD_DB_BACKEND=memory` after a
 * restart) — and in that case every file in the bucket would look unused. The cost of this guard:
 * if every skill is deleted and purged, their last files stay until one skill exists again.
 */
export async function sweepSkillBytes(opts: SweepOptions = {}): Promise<BytesSweep> {
  const clock = opts.clock ?? Date.now;
  const store = opts.store ?? getObjectStore();
  const limit = Math.max(2, opts.listLimit ?? LIST_LIMIT);
  const out: BytesSweep = { files: 0, bytes: 0, state: "skipped", errors: [] };

  const started = clock();
  const cutoff = started - SWEEP_GRACE_MS;
  const before = new Date(cutoff).toISOString();
  const hardStop = started + SWEEP_MAX_MS;
  const softStop = started + Math.min(Math.max(0, opts.budgetMs ?? SWEEP_BUDGET_MS), SWEEP_MAX_MS);

  let live: Live;
  try {
    live = await readLive();
  } catch (e) {
    out.errors.push(`no unused file was removed: ${(e as Error).message}`);
    return out;
  }
  if (live.digests.size === 0) return out;

  /** Old by its listing? A date that cannot be read is left for `deleteIfOlder` to judge with its own look. */
  const looksOld = (l: ObjectListing) => { const t = Date.parse(l.updatedAt); return !Number.isFinite(t) || t < cutoff; };
  let outOfTime = false;
  const remove = async (page: ObjectListing[]): Promise<void> => {
    await eachLimit(page, POOL, async (l) => {
      if (clock() >= hardStop) { outOfTime = true; return; }
      if (await store.deleteIfOlder(l.key, before)) { out.files++; out.bytes += l.size; }
    });
  };

  const docs = await getDocStore();
  const sweepUnit = async (unit: number): Promise<void> => {
    if (unit === 0) {
      await listSplit(store, "skills/manifests/", HEX, limit, (page) => remove(page.filter((l) => {
        const m = MANIFEST_KEY.exec(l.key);
        return m !== null && !live.digests.has(m[1]) && looksOld(l);
      })));
    } else if (unit === 1) {
      await listSplit(store, "skills/staging/", ID_CHARS, limit, async (page) => {
        const old = page.filter((l) => STAGING_KEY.test(l.key) && looksOld(l));
        // An upload whose row still exists is `sweepUploads`' to close, with its row. Only what a
        // vanished row left behind is removed here (the row carries a database TTL as a backstop).
        const open = new Set<string>();
        for (const id of new Set(old.map((l) => STAGING_KEY.exec(l.key)![1]))) {
          if (await docs.get(SKILL_UPLOADS, id)) open.add(id);
        }
        await remove(old.filter((l) => !open.has(STAGING_KEY.exec(l.key)![1])));
      });
    } else {
      const shard = (unit - 2).toString(16).padStart(2, "0");
      // Every name in folder `ab` starts with `ab` (contract `skillBlobKey`): asking for that prefix
      // leaves out a hash filed in the wrong folder, and makes a split divide at once.
      await listSplit(store, `skills/blobs/${shard}/${shard}`, HEX, limit, (page) => remove(page.filter((l) => {
        const m = BLOB_KEY.exec(l.key);
        return m !== null && !live.blobs.has(m[2]) && looksOld(l);
      })));
    }
  };

  // >>> WHY a saved starting point: a run that keeps running out of time would otherwise look at
  // the same first folders every day and never reach the last ones.
  const saved = await docs.get<{ next?: unknown }>(SETTINGS, SWEEP_CURSOR).catch(() => null);
  const first = typeof saved?.next === "number" && Number.isInteger(saved.next) && saved.next >= 0 && saved.next < UNITS ? saved.next : 0;
  let looked = 0;
  for (; looked < UNITS; looked++) {
    const now = clock();
    // The budget never stops the FIRST part: every run gets somewhere, however long the rows took to read.
    if (now >= hardStop || (looked > 0 && now >= softStop)) break;
    try {
      await sweepUnit((first + looked) % UNITS);
    } catch (e) {
      out.errors.push(`unused files: ${(e as Error).message}`);
    }
    if (outOfTime) break;
  }
  out.state = looked === UNITS ? "done" : "partial";
  const next = out.state === "done" ? 0 : (first + looked) % UNITS;
  if (next !== first) await docs.set(SETTINGS, SWEEP_CURSOR, { next, at: new Date().toISOString() }).catch(() => {});
  if (out.files) audit("skill.sweep", { actor: "housekeeping", detail: `${out.files} unused file${out.files === 1 ? "" : "s"}, ${out.bytes} bytes` });
  return out;
}

/**
 * The skills part of housekeeping. Never throws: each half is tried, and the first failure is
 * reported in `error` so the cron route and the Files settings page can show it.
 */
export async function sweepSkills(now: number = Date.now(), bytes: SweepOptions = {}): Promise<SkillsSweepReport> {
  const report: SkillsSweepReport = { uploads: 0, purged: 0, files: 0, bytes: 0, sweep: "skipped" };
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
  try {
    // >>> RULE: `now` is NOT passed on. What counts as an old file is decided against the real
    // clock (or the one a test hands in through `bytes`), never against a date a caller made up.
    const b = await sweepSkillBytes(bytes);
    report.files = b.files;
    report.bytes = b.bytes;
    report.sweep = b.state;
    errors.push(...b.errors);
  } catch (e) {
    errors.push(`unused files: ${(e as Error).message}`);
  }
  if (errors.length) {
    report.error = (errors.length > 1 ? `${errors[0]} (and ${errors.length - 1} more)` : errors[0]).slice(0, 300);
    for (const m of errors) console.error("[housekeeping] skills:", m);
  }
  return report;
}
