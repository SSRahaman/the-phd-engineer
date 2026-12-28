import "server-only";
import { eachLimit } from "./pool";
import { audit } from "../auth/audit";
import { loadConfig } from "../config";
import { tell } from "../live";
import { getDocStore } from "../store";
import { DEVICES, SKILL_INSTALLS, SKILLS, skillVersions } from "../store/collections";
import { loadManifest, manifestDigest, missingBlobs, putManifest, readBlob } from "./blobs";
import { checkSkillMd, looksSecret, versionFlags, indexPath, missingLinks } from "./content";
import {
  checkSkillName, cleanTags, diffFiles, isTextPath, publishesAtOnce, seqId, SEQ_MAX, SKILL_FLAGS, SKILL_LIMITS, SkillError, skillError, versionLabel,
  type SkillCommitResult, type SkillDetail, type SkillDoc, type SkillFile, type SkillFlag, type SkillInstallView, type SkillRef,
  type SkillsList, type SkillSummary, type SkillVersionDoc,
} from "./contract";

/**
 * The skills library's rules: how a version comes to exist, who may publish it, what a caller
 * may see. Every way of putting a skill in (an upload session, a .zip, text from Claude) ends in
 * `finalizeVersion`; every read starts at `resolveVersion`.
 *
 * >>> RULE (the one that matters most): ONLY THE OWNER PUBLISHES. A version that arrives with a
 * token — the CLI, Claude over MCP, a script — or from a team member at the dashboard is an
 * UPDATE REQUEST: stored as `pending`, it changes nothing any device or model sees until the
 * owner, signed in at the dashboard, publishes it. A skill is instructions Claude will follow in
 * every project and on every machine that installs it; an access token that leaks, a model that
 * was talked into something, or a new team member's mistake must not be able to rewrite them.
 * (Until 20 Dec 2026 the rule read "a person": a member's upload was published as it arrived.)
 *
 * >>> RULE: a caller with read permission only ever sees PUBLISHED versions — in the list, the
 * detail, a file, a search, the MCP tools. Pending and rejected versions are visible to callers
 * who may write (a person reviewing, or Claude checking what it proposed).
 */

/** Who is acting: a person at the dashboard ("you") or a token ("ai"), with a name for the record. */
export interface Who {
  by: "you" | "ai";
  name: string;
  userId: string | null;
  /**
   * Is this the OWNER, signed in at the dashboard? Never true for a token, whoever made it.
   * >>> RULE: only the owner's own upload is published as it arrives, and only the owner publishes,
   * rejects, deletes, restores and changes a skill's settings. Required, so that nothing that
   * builds a `Who` can forget to decide it.
   */
  owner: boolean;
}

/** A stored skill row. `title` and a null `deletedAt` are stored; the wire shapes leave nulls out. */
type StoredSkill = Omit<SkillDoc, "deletedAt" | "deletedBy"> & { deletedAt?: string | null; deletedBy?: string | null };
type StoredVersion = SkillVersionDoc & { title?: string };

const nowIso = () => new Date().toISOString();
const isDeleted = (s: StoredSkill | null): boolean => Boolean(s?.deletedAt);

export function requireName(name: unknown): string {
  const check = checkSkillName(name);
  if (!check.ok) throw skillError(check.code, check.message);
  return check.name;
}

async function skillRow(name: string): Promise<StoredSkill | null> {
  return (await getDocStore()).get<StoredSkill>(SKILLS, name);
}

/** Every kept version of a skill, oldest first (ids are zero-padded sequence numbers). */
async function versionRows(name: string): Promise<StoredVersion[]> {
  return (await getDocStore()).query<StoredVersion>(skillVersions(name), { limit: SKILL_LIMITS.versionsKept + 20 });
}

const refOf = (v: StoredVersion): SkillRef => ({ seq: v.seq, digest: v.digest, label: v.label, at: v.publishedAt ?? v.createdAt, by: v.publishedBy ?? v.createdBy });

function summaryOf(s: StoredSkill, canWrite: boolean, devices = { installed: 0, behind: 0 }): SkillSummary {
  return {
    name: s.name, title: s.title, description: s.description, tags: s.tags,
    published: s.published,
    pending: canWrite ? s.pending : null,   // a read-only caller is never told a change is waiting
    files: s.files, bytes: s.bytes, versions: canWrite ? s.versions : s.published ? 1 : 0,
    autoInstall: s.autoInstall, devices,
    createdAt: s.createdAt, updatedAt: s.updatedAt, updatedBy: s.updatedBy,
    ...(s.deletedAt ? { deletedAt: s.deletedAt } : {}),
  };
}

/**
 * Bring the skill row in line with its version rows. Called after every change of state, so the
 * row can never claim a published or pending version that the rows do not show.
 */
async function refreshSkill(name: string, who: Who): Promise<StoredSkill> {
  const docs = await getDocStore();
  const rows = await versionRows(name);
  const published = rows.findLast((r) => r.state === "published") ?? null;
  const newestPending = rows.findLast((r) => r.state === "pending") ?? null;
  const pending = newestPending && (!published || newestPending.seq > published.seq) ? newestPending : null;
  const shown = published ?? rows.at(-1);
  const patch = {
    published: published ? refOf(published) : null,
    pending: pending ? { ...refOf(pending), flags: pending.flags, note: pending.note, from: pending.by, changes: pending.changes } : null,
    versions: rows.length,
    ...(shown ? { title: shown.title ?? name, description: shown.description, files: shown.files, bytes: shown.bytes } : {}),
    ...(rows.length ? { seq: Math.max(rows.at(-1)!.seq, (await skillRow(name))?.seq ?? 0) } : {}),
    updatedAt: nowIso(),
    updatedBy: who.name,
  };
  await docs.patch(SKILLS, name, patch);
  resetPublishedSkillNames();
  const row = await skillRow(name);
  if (!row) throw skillError("not_found");
  return row;
}

/** Text files small enough to check, and the ones among them that look like they hold a credential. */
async function secretPaths(files: readonly SkillFile[], base: { files: readonly SkillFile[]; flagPaths: readonly string[] } | null): Promise<string[]> {
  /*
    >>> WHY the previous version is consulted: a large skill has thousands of files and an update
    changes a few. A file whose bytes are unchanged (same SHA-256) keeps the answer it got last
    time, so an update reads only what is new.
  */
  const known = new Map<string, boolean>();
  if (base) {
    const flagged = new Set(base.flagPaths);
    for (const f of base.files) if (isTextPath(f.path) && f.size <= SKILL_LIMITS.textFileBytes) known.set(f.sha256, flagged.has(f.path) || known.get(f.sha256) === true);
  }
  const out: string[] = [];
  for (const f of files) {
    if (f.size === 0 || f.size > SKILL_LIMITS.textFileBytes || !isTextPath(f.path)) continue;
    let secret = known.get(f.sha256);
    if (secret === undefined) {
      secret = looksSecret((await readBlob(f)).toString("utf8"));
      known.set(f.sha256, secret);
    }
    if (secret) out.push(f.path);
  }
  return out;
}

/**
 * May a version of this size be added under this name? Asked BEFORE any byte is uploaded (an
 * upload session, a .zip, text) and again when the version is stored.
 * >>> RULE: a deleted skill's name is not free. Its rows and files are kept for 30 days so it can
 * be restored; a new skill under the same name would be mixed into that history.
 */
export async function checkRoom(name: string, bytes: number): Promise<void> {
  const quota = loadConfig().skills.quotaBytes;
  if (!quota) {
    if (isDeleted(await skillRow(name))) throw skillError("conflict", "A skill with this name was deleted. Restore it first, or choose another name.");
    return;
  }
  const all = await (await getDocStore()).query<StoredSkill>(SKILLS, { limit: 2000 });
  if (isDeleted(all.find((s) => s.name === name) ?? null)) {
    throw skillError("conflict", "A skill with this name was deleted. Restore it first, or choose another name.");
  }
  // The library's total size: every other skill's shown version, plus this one.
  const others = all.filter((s) => s.name !== name && !isDeleted(s)).reduce((n, s) => n + (s.bytes || 0), 0);
  if (others + bytes > quota) throw skillError("quota");
}

/** The skill's summary when its newest version already has this digest — an upload that would change nothing. */
export async function unchangedSkill(name: string, digest: string): Promise<SkillSummary | null> {
  const skill = await skillRow(name);
  if (!skill || isDeleted(skill)) return null;
  const newest = (await versionRows(name)).at(-1);
  return newest && newest.digest === digest ? summaryOf(skill, true) : null;
}

/** The files of the newest version (waiting or published) — what a text change starts from. */
export async function newestFiles(name: string): Promise<SkillFile[] | null> {
  const skill = await skillRow(name);
  if (!skill || isDeleted(skill)) return null;
  const newest = (await versionRows(name)).at(-1);
  return newest ? (await loadManifest(newest.digest)).files : null;
}

export interface FinalizeInput {
  name: string;
  /** A checked, sorted file list (`checkManifestFiles`) whose blobs are ALL in `skills/blobs/`. */
  files: SkillFile[];
  note?: string;
  who: Who;
  /** Paths a client or the .zip reader left out (system files and the like), to report back. */
  skipped?: string[];
}

const lineOf = (note?: string) => (note ?? "").replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();

/**
 * Refuses the note of a version that is no text or too long.
 * >>> RULE: whatever takes a note asks this first, before a file is stored, and never at the end of an upload. The end of a long
 * one was cut, and that is where Claude names its sources (#card1796).
 */
export function checkNote(note: unknown): void {
  if (note != null && typeof note !== "string") throw skillError("bad_request", "note is a short line of text.");
  const { length } = lineOf(note ?? undefined), most = SKILL_LIMITS.noteChars;
  if (length > most) throw skillError("too_large", `The note is too long: ${length.toLocaleString("en")} characters, and ${most} is the most. Nothing was saved.`);
}

/**
 * The one way a version comes to exist (docs/designs/skills-library.md §4).
 * Refuses a SKILL.md that breaks the rules (422, every reason); otherwise stores the version and
 * publishes it at once ONLY for a person and ONLY when no blocking review flag is set.
 */
export async function finalizeVersion(input: FinalizeInput): Promise<SkillCommitResult> {
  const name = requireName(input.name);
  const { files, who } = input;
  const docs = await getDocStore();
  const note = lineOf(input.note);
  const bytes = files.reduce((n, f) => n + f.size, 0);

  const existing = await skillRow(name);
  if (isDeleted(existing)) throw skillError("conflict", "A skill with this name was deleted. Restore it first, or choose another name.");

  const mdFile = files.find((f) => f.path === "SKILL.md");
  if (!mdFile) throw skillError("bad_manifest", "A skill needs a SKILL.md at its top level.");
  // Every file's bytes must be in the bucket before a row names them — checked a few at a time, and
  // ALL that are missing are named, so a client sends them in one go instead of one per attempt.
  const lacking = await missingBlobs(files);
  if (lacking.length) throw skillError("incomplete", undefined, { missing: lacking.slice(0, 500).map((f) => ({ sha256: f.sha256, size: f.size })) });
  const mdBytes = await readBlob(mdFile);
  const md = checkSkillMd(name, mdBytes);
  if (!md.ok) throw skillError("skill_content", undefined, { reasons: md.reasons });

  const rows = await versionRows(name);
  const newest = rows.at(-1) ?? null;
  const digest = manifestDigest(name, files);
  if (newest && newest.digest === digest && existing) {
    // The same files as the newest version: nothing to store. Safe to call twice (a retried commit).
    return { skill: summaryOf(existing, true), version: newest, published: newest.state === "published", flags: newest.flags, unchanged: true, ...(input.skipped?.length ? { skipped: input.skipped } : {}) };
  }

  await checkRoom(name, bytes);

  const published = rows.findLast((r) => r.state === "published") ?? null;
  const publishedFiles = published ? (await loadManifest(published.digest)).files : [];
  /*
    >>> WHY a missing file list is tolerated ONLY when the skill has no row: version rows under a
    name with no skill row are what an interrupted first upload left behind (the version row is
    created before the skill row). Nothing lists them, so the daily sweep (gc.ts) may have removed
    their file list — and that must not make the name unusable for ever. With a skill row, a file
    list that cannot be read is a real fault and is reported as one.
  */
  const newestFiles = !newest ? null
    : newest === published ? publishedFiles
    : await loadManifest(newest.digest).then((m) => m.files, (e: unknown) => { if (existing) throw e; return null; });
  const flagPaths = await secretPaths(files, newest && newestFiles ? { files: newestFiles, flagPaths: newest.flagPaths } : null);
  // The two files Claude finds its way by must not send it to a file the skill does not hold.
  const guides = [{ path: "SKILL.md", text: mdBytes.toString("utf8") }];
  const index = files.find((f) => f.path === indexPath(files));
  if (index && index.size <= SKILL_LIMITS.textFileBytes) guides.push({ path: index.path, text: (await readBlob(index)).toString("utf8") });
  const missing = missingLinks(guides, files);
  const flags = versionFlags(md.flags, files, flagPaths, missing);
  const diff = diffFiles(publishedFiles, files);
  await putManifest(name, files);

  const at = nowIso();
  const publishNow = publishesAtOnce(who.by, flags, who.owner);
  let seq = Math.max(existing?.seq ?? 0, newest?.seq ?? 0) + 1;
  let row: StoredVersion | null = null;
  for (let attempt = 0; attempt < 8 && !row; attempt++, seq++) {
    if (seq > SEQ_MAX) throw skillError("conflict", "This skill has had too many versions. Delete it and create it again.");
    const candidate: StoredVersion = {
      seq, digest, label: versionLabel(md.version, seq), title: md.title, description: md.description,
      files: files.length, bytes, note, state: "pending", flags, flagPaths, ...(missing.length ? { missingLinks: missing } : {}),
      changes: { added: diff.added.length, changed: diff.changed.length, removed: diff.removed.length },
      createdAt: at, createdBy: who.name, by: who.by,
    };
    // `create` is atomic: two uploads finishing at the same moment get two different numbers.
    if (await docs.create(skillVersions(name), seqId(seq), { ...candidate })) row = candidate;
  }
  if (!row) throw skillError("conflict");

  if (!existing) {
    const fresh: StoredSkill = {
      name, title: md.title, description: md.description, tags: [], published: null, pending: null,
      seq: row.seq, versions: 1, files: files.length, bytes, autoInstall: false,
      createdAt: at, createdBy: who.name, updatedAt: at, updatedBy: who.name, deletedAt: null, deletedBy: null,
    };
    await docs.create(SKILLS, name, { ...fresh });
  }

  let skill: StoredSkill;
  if (publishNow) {
    skill = await setPublished(name, row.seq, who);
    row = { ...row, state: "published", publishedAt: skill.published?.at, publishedBy: who.name };
  } else {
    skill = await refreshSkill(name, who);
    const sender = who.by === "ai" ? "Claude proposed" : who.owner ? "You added" : `${who.name} asked for`;
    tell({ area: "skills", by: who.by, entityId: name, text: `${sender} a change to the skill "${name}" (${row.label}). It waits for the owner to publish it.` });
  }
  await pruneVersions(name);
  return { skill: summaryOf(skill, true), version: row, published: publishNow, flags, unchanged: false, ...(input.skipped?.length ? { skipped: input.skipped } : {}) };
}

/** Keep the newest `versionsKept` rows — but never drop the published version or the newest pending one. */
async function pruneVersions(name: string): Promise<void> {
  const rows = await versionRows(name);
  let extra = rows.length - SKILL_LIMITS.versionsKept;
  if (extra <= 0) return;
  const docs = await getDocStore();
  const newestPending = rows.findLast((r) => r.state === "pending");
  for (const r of rows) {
    if (extra <= 0) break;
    if (r.state === "published" || r === newestPending) continue;
    await docs.delete(skillVersions(name), seqId(r.seq));
    extra--;
  }
  await docs.patch(SKILLS, name, { versions: Math.min(rows.length, SKILL_LIMITS.versionsKept) });
}

/** Make version `seq` the published one. The caller has already decided this is allowed. */
async function setPublished(name: string, seq: number, who: Who): Promise<StoredSkill> {
  const docs = await getDocStore();
  const rows = await versionRows(name);
  const target = rows.find((r) => r.seq === seq);
  if (!target) throw skillError("no_version");
  const at = nowIso();
  for (const r of rows) {
    if (r.seq === seq) continue;
    // The version that was live, and every proposal older than the one being published, are now history.
    if (r.state === "published" || (r.state === "pending" && r.seq < seq)) await docs.patch(skillVersions(name), seqId(r.seq), { state: "superseded" });
  }
  await docs.patch(skillVersions(name), seqId(seq), { state: "published", publishedAt: at, publishedBy: who.name });
  const skill = await refreshSkill(name, who);
  tell({ area: "skills", by: who.by, entityId: name, text: `The skill "${name}" is now at ${target.label}. Devices update on their next session.` });
  audit("skill.publish", { actor: who.name, userId: who.userId, detail: `${name} ${target.label} (version ${seq})` });
  return skill;
}

/* ── the owner's decisions (the routes call these only after `ownerCaller()`) ── */

function requireOwner(who: Who): void {
  // Defence in depth: the routes already answer 403 to a token and to a member before calling in here.
  if (who.by !== "you" || !who.owner) throw new Error("only the owner, signed in at the dashboard, may do this");
}

async function liveSkill(name: unknown): Promise<StoredSkill> {
  const row = await skillRow(requireName(name));
  if (!row || isDeleted(row)) throw skillError("not_found");
  return row;
}

/** Publish a version — the newest proposal, or an older version to go back to. */
export async function publishVersion(name: string, seq: number, who: Who): Promise<SkillSummary> {
  requireOwner(who);
  const skill = await liveSkill(name);
  if (skill.published?.seq === seq) return summaryOf(skill, true);
  return summaryOf(await setPublished(skill.name, seq, who), true);
}

export async function rejectVersion(name: string, seq: number, who: Who): Promise<SkillSummary> {
  requireOwner(who);
  const skill = await liveSkill(name);
  const docs = await getDocStore();
  const row = await docs.get<StoredVersion>(skillVersions(skill.name), seqId(seq));
  if (!row) throw skillError("no_version");
  if (row.state !== "pending") throw skillError("conflict", "Only a version that is waiting can be rejected.");
  await docs.patch(skillVersions(skill.name), seqId(seq), { state: "rejected", rejectedAt: nowIso(), rejectedBy: who.name });
  audit("skill.reject", { actor: who.name, userId: who.userId, detail: `${skill.name} ${row.label} (version ${seq})` });
  tell({ area: "skills", by: who.by, entityId: skill.name, text: `A proposed change to the skill "${skill.name}" was rejected.` });
  return summaryOf(await refreshSkill(skill.name, who), true);
}

/**
 * "Update all": publish every waiting version in one go.
 * >>> RULE: a version with a BLOCKING review flag (it pre-approves tools, defines hooks, runs a
 * command on load, or may hold a secret) is NOT published by this button. One click cannot stand
 * in for looking at each of those; they come back in `needsReview` and are published one by one.
 */
export async function publishAll(who: Who): Promise<{ published: { name: string; seq: number; label: string }[]; needsReview: { name: string; seq: number; flags: SkillFlag[] }[] }> {
  requireOwner(who);
  const skills = (await (await getDocStore()).query<StoredSkill>(SKILLS, { limit: 2000 })).filter((s) => !isDeleted(s) && s.pending);
  const published: { name: string; seq: number; label: string }[] = [];
  const needsReview: { name: string; seq: number; flags: SkillFlag[] }[] = [];
  for (const s of skills) {
    const p = s.pending!;
    if (p.flags.some((f) => SKILL_FLAGS[f].blocks)) { needsReview.push({ name: s.name, seq: p.seq, flags: p.flags }); continue; }
    await setPublished(s.name, p.seq, who);
    published.push({ name: s.name, seq: p.seq, label: p.label });
  }
  return { published, needsReview };
}

/** One explicit selection, never an implied whole library. Report failures for a safe retry. */
export async function setSkillAutoSync(input: unknown, enabled: unknown, who: Who) {
  requireOwner(who);
  if (!Array.isArray(input) || !input.length || input.length > 2000 || typeof enabled !== "boolean")
    throw skillError("bad_request", "Choose published skills and whether to enable auto-sync. Nothing was saved.");
  const names = [...new Set(input.map(requireName))];
  const store = await getDocStore();
  const failed: string[] = [];
  const changed: string[] = [];
  const updatedAt = nowIso();
  await eachLimit(names, 8, async (name) => {
    try {
      const skill = await skillRow(name);
      if (!skill?.published || skill.deletedAt) { failed.push(name); return; }
      if (skill.autoInstall === enabled) return;
      await store.patch(SKILLS, name, { autoInstall: enabled, updatedAt, updatedBy: who.name });
      changed.push(name);
    } catch { failed.push(name); }
  });
  if (changed.length) {
    const text = `Auto-sync ${enabled ? "enabled" : "disabled"} for ${changed.length} skill${changed.length === 1 ? "" : "s"}.`;
    audit("skill.auto_install", { actor: who.name, userId: who.userId, detail: text + " " + changed.sort().join(", ").slice(0, 350) });
    tell({ area: "skills", by: who.by, entityId: changed[0], text });
  }
  return { changed: changed.length, failed: failed.sort() };
}

export async function patchSkill(name: string, change: { tags?: unknown; autoInstall?: unknown }, who: Who): Promise<SkillSummary> {
  requireOwner(who);
  const skill = await liveSkill(name);
  const patch: Record<string, unknown> = {};
  if (change.tags !== undefined) {
    const tags = cleanTags(change.tags);
    if (!tags) throw skillError("bad_request", `Tags are up to ${SKILL_LIMITS.tagsMax} short words: lower-case letters, digits and hyphens.`);
    patch.tags = tags;
  }
  if (change.autoInstall !== undefined) {
    if (typeof change.autoInstall !== "boolean") throw skillError("bad_request", "autoInstall must be true or false. Nothing was saved.");
    patch.autoInstall = change.autoInstall;
    if (change.autoInstall !== skill.autoInstall) audit("skill.auto_install", { actor: who.name, userId: who.userId, detail: `${skill.name}: ${change.autoInstall ? "auto-sync enabled" : "manual only"}` });
  }
  if (!Object.keys(patch).length) return summaryOf(skill, true);
  await (await getDocStore()).patch(SKILLS, skill.name, { ...patch, updatedAt: nowIso(), updatedBy: who.name });
  tell({ area: "skills", by: who.by, entityId: skill.name, text: `The skill "${skill.name}" was changed.` });
  return summaryOf((await skillRow(skill.name))!, true);
}

/** Soft delete: gone from every list and tool at once; the rows and files stay for 30 days. */
export async function deleteSkill(name: string, who: Who): Promise<void> {
  requireOwner(who);
  const skill = await liveSkill(name);
  await (await getDocStore()).patch(SKILLS, skill.name, { deletedAt: nowIso(), deletedBy: who.name });
  resetPublishedSkillNames();
  audit("skill.delete", { actor: who.name, userId: who.userId, detail: skill.name });
  tell({ area: "skills", by: who.by, entityId: skill.name, text: `The skill "${skill.name}" was deleted. It can be restored for ${SKILL_LIMITS.deletedDays} days.` });
}

export async function restoreSkill(name: string, who: Who): Promise<SkillSummary> {
  requireOwner(who);
  const row = await skillRow(requireName(name));
  if (!row || !row.deletedAt) throw skillError("not_found");
  if (Date.now() - Date.parse(row.deletedAt) > SKILL_LIMITS.deletedDays * 86_400_000) throw skillError("not_found");
  await (await getDocStore()).patch(SKILLS, row.name, { deletedAt: null, deletedBy: null, updatedAt: nowIso(), updatedBy: who.name });
  resetPublishedSkillNames();
  audit("skill.restore", { actor: who.name, userId: who.userId, detail: row.name });
  tell({ area: "skills", by: who.by, entityId: row.name, text: `The skill "${row.name}" was restored.` });
  return summaryOf((await skillRow(row.name))!, true);
}

/* ── reading ── */

export interface Viewer {
  /** May this caller see pending and older versions? (write permission) */
  canWrite: boolean;
  /** May this caller publish? (the owner, signed in — never a member, never a token) */
  canPublish: boolean;
}

/**
 * The version a caller asked for — the gate every read goes through.
 * No `seq`: the published version (for a caller who may write and a skill with none yet, the newest).
 * With `seq`: that version, for a caller who may write; a read-only caller gets it only when it IS
 * the published one. Anything else is "not found" — never "forbidden", which would confirm it exists.
 */
export async function resolveVersion(name: unknown, seq: number | undefined, viewer: Pick<Viewer, "canWrite">): Promise<{ skill: StoredSkill; version: StoredVersion }> {
  const skill = await liveSkill(name);
  const docs = await getDocStore();
  let wanted = seq;
  if (wanted === undefined) {
    if (skill.published) wanted = skill.published.seq;
    else if (viewer.canWrite) wanted = skill.seq;
    else throw skillError("not_found");
  } else if (!viewer.canWrite && skill.published?.seq !== wanted) {
    throw skillError(skill.published ? "no_version" : "not_found");
  }
  if (!skill.published && !viewer.canWrite) throw skillError("not_found");
  let version: StoredVersion | null = null;
  try { version = await docs.get<StoredVersion>(skillVersions(skill.name), seqId(wanted)); } catch { version = null; }
  if (!version && seq === undefined && viewer.canWrite) version = (await versionRows(skill.name)).at(-1) ?? null;
  if (!version) throw skillError("no_version");
  return { skill, version };
}

async function installCounts(): Promise<Map<string, { digests: string[] }>> {
  const rows = await (await getDocStore()).query<{ name: string; digest: string }>(SKILL_INSTALLS, { limit: 5000 });
  const by = new Map<string, { digests: string[] }>();
  for (const r of rows) {
    const e = by.get(r.name) ?? { digests: [] };
    e.digests.push(r.digest);
    by.set(r.name, e);
  }
  return by;
}

const NAMES_MS = 60_000;
let namesKept: { docs: unknown; at: number; names: string[] } | null = null;
/** Called where a skill's published version can change, so this server's next prompt knows it. */
export const resetPublishedSkillNames = (): void => { namesKept = null; };

/**
 * The names of the published skills, in order.
 * >>> WHY kept for a minute: every composed prompt and every card Claude moves asks for them, and
 * the database bills each skill in the library each time. Another server's change can be missing
 * for that minute; the prompt says what to do with a skill that cannot be loaded.
 */
export async function publishedSkillNames(): Promise<string[]> {
  const docs = await getDocStore();
  if (namesKept?.docs === docs && Date.now() - namesKept.at < NAMES_MS) return namesKept.names;
  const rows = await docs.query<StoredSkill>(SKILLS, { limit: 2000 });
  const names = rows.filter((s) => s.published && !isDeleted(s)).map((s) => s.name).sort();
  namesKept = { docs, at: Date.now(), names };
  return names;
}

export async function listSkills(opts: { q?: string; tag?: string; state?: string }, viewer: Viewer): Promise<SkillsList> {
  const rows = await (await getDocStore()).query<StoredSkill>(SKILLS, { limit: 2000 });
  const all = rows.filter((s) => !isDeleted(s));
  // >>> WHY the deleted ones are listable at all: a deleted skill can be restored for 30 days, and
  // "restore" that no screen can reach is not a feature. Only the owner sees them,
  // and only when they ask (`state=deleted`); nothing else in this answer counts them.
  const cutoff = Date.now() - SKILL_LIMITS.deletedDays * 86_400_000;
  const gone = viewer.canPublish ? rows.filter((s) => isDeleted(s) && Date.parse(s.deletedAt!) > cutoff) : [];
  const visible = viewer.canWrite ? all : all.filter((s) => s.published);
  const q = (opts.q ?? "").trim().toLowerCase().slice(0, 200);
  const tag = (opts.tag ?? "").trim().toLowerCase();
  const installs = await installCounts();
  const skills = (opts.state === "deleted" ? gone : visible)
    .filter((s) => !q || s.name.includes(q) || s.title.toLowerCase().includes(q) || s.description.toLowerCase().includes(q) || s.tags.some((t) => t.includes(q)))
    .filter((s) => !tag || s.tags.includes(tag))
    .filter((s) => opts.state === "pending" ? Boolean(s.pending) && viewer.canWrite : opts.state === "published" ? Boolean(s.published) : true)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((s) => {
      const digests = installs.get(s.name)?.digests ?? [];
      return summaryOf(s, viewer.canWrite, { installed: digests.length, behind: s.published ? digests.filter((d) => d !== s.published!.digest).length : 0 });
    });
  const cfg = loadConfig().skills;
  return {
    skills,
    totals: { skills: visible.length, bytes: visible.reduce((n, s) => n + (s.bytes || 0), 0), pending: viewer.canWrite ? visible.filter((s) => s.pending).length : 0, deleted: gone.length },
    limits: { skillBytes: cfg.maxBytes, quotaBytes: cfg.quotaBytes, fileBytes: SKILL_LIMITS.fileBytes, filesPerSkill: SKILL_LIMITS.filesPerSkill },
    canPublish: viewer.canPublish,
    directUpload: false,
  };
}

/**
 * What the workspace search reads (lib/search): the newest `limit` PUBLISHED skills.
 * >>> RULE: published only, and nothing else of the row. The row's title and description are those
 * of the published version (`refreshSkill`), so a change that is still waiting for a person never
 * reaches search — search is open to every caller with read permission, and such a caller is
 * never told that a change is waiting.
 * >>> WHY not `listSkills`: it also counts installs on every device (thousands of reads), which a
 * search has no use for.
 */
export async function publishedSkillsForSearch(limit: number): Promise<{ rows: Pick<SkillDoc, "name" | "title" | "description" | "tags" | "updatedAt">[]; capped: boolean }> {
  const max = Math.min(Math.max(Math.floor(Number(limit)) || 0, 1), 2000);
  const rows = await (await getDocStore()).query<StoredSkill>(SKILLS, { limit: 2000 });
  const live = rows.filter((s) => !isDeleted(s) && Boolean(s.published))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.name < b.name ? -1 : 1));
  return {
    rows: live.slice(0, max).map((s) => ({ name: s.name, title: s.title, description: s.description, tags: s.tags, updatedAt: s.updatedAt })),
    capped: live.length > max,
  };
}

/** For the page of a skill: null when there is none, also under a name that no skill can have (#card1720). Somebody typed that address, and `skillDetail` says 400 to it. */
export async function findSkill(name: string, seq: number | undefined, viewer: Viewer): Promise<SkillDetail | null> {
  if (!checkSkillName(name).ok) return null;
  return skillDetail(name, seq, viewer).catch((e: unknown) => { if (e instanceof SkillError && e.status === 404) return null; throw e; });
}

export async function skillDetail(name: unknown, seq: number | undefined, viewer: Viewer): Promise<SkillDetail> {
  const { skill, version } = await resolveVersion(name, seq, viewer);
  const docs = await getDocStore();
  const manifest = await loadManifest(version.digest);
  const md = manifest.files.find((f) => f.path === "SKILL.md");
  const rows = await versionRows(skill.name);
  const versions = (viewer.canWrite ? rows : rows.filter((r) => r.state === "published")).reverse();

  const installRows = await docs.query<{ deviceId: string; name: string; seq: number; label: string; digest: string; scope: "user" | "project"; lite: boolean; at: string }>(
    SKILL_INSTALLS, { where: [["name", "==", skill.name]], limit: 500 });
  const installs: SkillInstallView[] = [];
  for (const r of installRows) {
    const device = await docs.get<{ name?: string }>(DEVICES, r.deviceId).catch(() => null);
    installs.push({
      deviceId: r.deviceId, deviceName: device?.name || "A device", seq: r.seq, label: r.label, digest: r.digest, scope: r.scope, lite: r.lite, at: r.at,
      behind: Boolean(skill.published) && r.digest !== skill.published!.digest,
    });
  }
  const behind = installs.filter((i) => i.behind).length;
  return {
    skill: summaryOf(skill, viewer.canWrite, { installed: installs.length, behind }),
    versions,
    shown: { seq: version.seq, digest: version.digest, label: version.label },
    files: manifest.files,
    skillMd: md ? (await readBlob(md)).toString("utf8") : "",
    installs,
    canPublish: viewer.canPublish,
  };
}
