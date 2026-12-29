import "server-only";
import { nanoid } from "nanoid";
import type { Principal } from "./auth/principal";
import { listUsers } from "./auth/users";
import { knownApps } from "./deviceData";
import { forgetProjectPath } from "./devices";
import { draftKey } from "./promptTemplate";
import { getDocStore, getObjectStore, getStore } from "./store";
import { PROMPT_DRAFTS, SETTINGS, SHARES, documentationRemoved, documentationReports, gitSnapshots, projectFacets } from "./store/collections";
import { setMany } from "./store/docs";
import type { TABLES } from "./store/rows";
import type { Purged, TrashEntry } from "./store/types";
import { withNames } from "./whoDidIt";

/**
 * Deleting for good: one entry of the Bin, all of it, or what has been in it longer than the retention.
 *
 * >>> WHY one file: the page's two buttons and the nightly run each did the steps after the purge on
 * their own, and each left something of a deleted project behind (#card1563).
 */

/**
 * What happens to the tables when a project is deleted for good. `true`: its rows go, with the Bin
 * entry that holds them or by `store.forgetProject`. A text says why the table keeps what it has.
 *
 * >>> RULE: a new table, collection or folder gets its line here in the same change.
 * test/bin.test.ts fails until it has one, and fills each place to see that it is empty afterwards.
 */
export const TABLE_FATE: Record<(typeof TABLES)[number], true | string> = {
  projects: true, project_group_members: true, boards: true, board_columns: true, cards: true, card_moves: true,
  project_items: true, project_log: true, project_sop: true, project_memory: true, project_roadmap: true, project_docs: true,
  project_notes: true, project_cheatsheets: true, project_folders: true, project_assets: true, project_icons: true,
  app_connections: true, trash: true,
  counters: "the next free numbers. A number is never given twice",
  project_groups: "a group can hold other projects",
  claude_session_names: "goes with its Claude session",
  drive_nodes: "the Drive belongs to the workspace",
  abbreviations: "text shortcuts of the workspace",
  api_keys: "access of the workspace",
  forge_credentials: "git sign-ins of the workspace",
};

/**
 * How many entries the page of the Bin shows, the newest first. >>> WHY so many: each version of a text that Claude replaces
 * is one (#card1581). With 200, a card that a person deleted was off the page after a few busy days.
 */
export const BIN_SHOWN = 500;

/** `project`: the name of its project, which can be in the Bin as well. Null: it belongs to none. */
export type BinEntry = TrashEntry & { project: string | null };

/** What the page of the Bin shows `reader`. It reads one row for each project that something was deleted in, and one for each other person. */
export async function binEntries(reader: Principal | null): Promise<BinEntry[]> {
  const store = await getStore(), entries = await withNames(reader, await store.listTrash(BIN_SHOWN), (e) => [e.deletedBy, e.deletedAt]);
  const names = new Map(entries.filter((e) => e.kind === "project").map((e) => [e.entityId, e.label]));
  const others = new Set(entries.map((e) => e.projectId).filter((id) => id !== null && !names.has(id)) as string[]);
  await Promise.all([...others].map(async (id) => { const p = await store.getProjectInfo(id); if (p) names.set(id, p.name); }));
  return entries.map((e) => ({ ...e, project: (e.projectId && names.get(e.projectId)) || null }));
}

/** Removes what a place holds of one project. */
type Forget = (projectId: string) => Promise<unknown>;

const all = (part: (projectId: string) => string): Forget => async (id) => (await getDocStore()).deleteWhere(part(id));

/** The same for the document collections, by the name of the collection. They are worked off in this order. */
export const COLLECTION_FATE: Record<string, Forget | string> = {
  // Before `projectFacets`, which knows the apps of a bench.
  promptDrafts: forgetDrafts,
  viewerShares: async (id) => (await getDocStore()).deleteWhere(SHARES, { where: [["targetId", "==", id]] }),
  devices: forgetProjectPath,
  gitSnapshots: all(gitSnapshots),
  projectFacets: all(projectFacets),
  documentationReports: all(documentationReports),
  documentationRemoved: all(documentationRemoved),
  claudeSessions: "a person's own history, as when a computer is removed. They delete it under Sessions",
  claudeTurns: "goes with its Claude session",
  claudeParts: "goes with its Claude session",
  claudeFiles: "what a computer has. Its next sync replaces the list",
  attachments: "a picture can be shown elsewhere too. The nightly run deletes the ones that nothing shows",
  settings: "settings of the workspace",
  users: "people, not projects", sessions: "people, not projects", tokens: "people, not projects", invites: "people, not projects",
  oauthClients: "apps that sign in", oauthCodes: "good for minutes", deviceCodes: "good for minutes", rateLimits: "good for minutes",
  devicePauses: "computers, not projects",
  audit: "who gave or took access. It ends after 180 days",
  live: "good for minutes", mcpCalls: "good for ten minutes", agentState: "by session. It expires", claudeClaims: "by session. It expires",
  skills: "the library of the workspace", skillVersions: "the library of the workspace", skillUploads: "the library of the workspace",
  skillInstalls: "what a computer has",
};

/** The same for the folders of the file store. */
export const FOLDER_FATE: Record<string, ((projectId: string) => Promise<number>) | string> = {
  "assets/": (id) => deleteFiles(`assets/${id}/`),
  "documentation/": (id) => deleteFiles(`documentation/${id}/`),
  // One file for the project and one for each app: `<id>.json`, `<id>__app-shop.json`, `<id>__shop.json`.
  "prompt-templates/": (id) => deleteFiles(`prompt-templates/${id}.json`, `prompt-templates/${id}__`),
  "feature-docs/": (id) => deleteFiles(`feature-docs/${id}.json`, `feature-docs/${id}__`),
  "rich/": "goes with its row in `attachments`",
  "drive/": "the Drive belongs to the workspace",
  "claude/sessions/": "goes with its Claude session",
  "claude/files/": "what a computer has",
  "gcp-docs/": "product notes of the workspace", "gcp-icons/": "icons of the workspace",
  "skills/blobs/": "the library of the workspace", "skills/manifests/": "the library of the workspace", "skills/staging/": "the library of the workspace",
};

/** Files deleted at the same time. */
const AT_ONCE = 20;

/** Tries every key, and throws at the end when one could not be deleted. */
async function deleteKeys(keys: string[]): Promise<void> {
  const objects = getObjectStore();
  let failed: unknown = null;
  for (let i = 0; i < keys.length; i += AT_ONCE) {
    await Promise.all(keys.slice(i, i + AT_ONCE).map((k) => objects.delete(k).catch((e) => { failed ??= e; })));
  }
  if (failed) throw failed;
}

/** Keys asked for in one step. */
const LIST_PAGE = 1000;

/**
 * Delete every file whose key starts like this.
 * >>> WHY it looks until none is left: a folder store says nothing about a file the disk did not let go. Such a file
 * comes first again in the next look, which ends this with an error. Without that, 1,000 of them are asked for without end.
 */
async function deleteFiles(...starts: string[]): Promise<number> {
  let n = 0;
  for (const start of starts) {
    for (let first = ""; ;) {
      const keys = (await getObjectStore().list(start, LIST_PAGE)).map((o) => o.key);
      if (!keys.length) break;
      if (keys[0] === first) throw new Error("a file could not be deleted");
      first = keys[0];
      await deleteKeys(keys);
      n += keys.length;
    }
  }
  return n;
}

/**
 * The requests people typed in the project's Prompt tab and did not send.
 * A draft from before 27 Dec 2026 does not say which project it is for, and its key is a hash. The key
 * is made again for each person and app, or that draft would stay for ever: drafts do not expire.
 */
async function forgetDrafts(projectId: string): Promise<void> {
  const docs = await getDocStore();
  await docs.deleteWhere(PROMPT_DRAFTS, { where: [["projectId", "==", projectId]] });
  const apps = ["", ...(await knownApps(projectId))];
  const people = [["local", "local"], ...(await listUsers()).map((u) => ["user", u.id])];
  for (const [kind, owner] of people) await Promise.all(apps.map((app) => docs.delete(PROMPT_DRAFTS, draftKey(kind, owner, projectId, app))));
}

// >>> RESTRICTION: the id becomes part of folder names. An empty one would name the folder of every project.
const isProjectId = (id: string) => /^[\w-]{1,200}$/.test(id);
const noteOf = (projectId: string) => `purge-${projectId}`;

/** Files in one note. The names of 2,000 take 800 KB at most, and Firestore stores no document over 1 MB. */
const FILES_PER_NOTE = 2000;

/**
 * Note what is about to go: these projects, and the files that the entries name. A note leaves when nothing of it is left,
 * so the nightly run goes on after a failure or a restart. Resolves the ids of the notes about files.
 * >>> RULE: before the entries leave the Bin. After that nothing else says which projects and files they were.
 */
async function noteUnfinished({ keys, projects }: Purged): Promise<string[]> {
  const files = [...new Set(keys)], notes: Array<{ id: string; data: { unfinishedPurge: string; keys: string[] } }> = [];
  for (let i = 0; i < files.length; i += FILES_PER_NOTE) notes.push({ id: `purge-files-${nanoid()}`, data: { unfinishedPurge: "files of the Bin", keys: files.slice(i, i + FILES_PER_NOTE) } });
  await setMany(await getDocStore(), SETTINGS, [...projects.filter(isProjectId).map((id) => ({ id: noteOf(id), data: { unfinishedPurge: id } })), ...notes]);
  return notes.map((n) => n.id);
}

/**
 * Remove what a deleted project left outside its Bin entry. Safe to repeat. Resolves how many files went.
 * >>> RULE: never for a project that is there or can still be restored. `store.forgetProject` says so.
 */
async function forgetProject(projectId: string): Promise<number> {
  if (!isProjectId(projectId)) return 0;
  let files = 0, failed = false;
  if (await (await getStore()).forgetProject(projectId)) {
    for (const [place, fate] of [...Object.entries(COLLECTION_FATE), ...Object.entries(FOLDER_FATE)]) {
      if (typeof fate === "string") continue;
      try {
        const n = await fate(projectId);
        if (place in FOLDER_FATE) files += Number(n);
      } catch (e) {
        failed = true;
        console.error(`[bin] ${place} of a deleted project:`, e instanceof Error ? e.message : e);
      }
    }
  }
  if (!failed) await (await getDocStore()).delete(SETTINGS, noteOf(projectId));
  return files;
}

/** A purge took entries out of the Bin: remove their files, and what the projects among them left behind. `notes` are the ones about these files. */
async function finish({ keys, projects, later }: Purged, notes: string[]): Promise<number> {
  try {
    await deleteKeys(keys);
    const docs = await getDocStore();
    if (!later) for (const id of notes) await docs.delete(SETTINGS, id);
  } catch (e) { console.error("[bin] files:", e instanceof Error ? e.message : e); }
  let files = keys.length;
  for (const id of projects) {
    files += await forgetProject(id).catch((e) => { console.error("[bin] project:", e instanceof Error ? e.message : e); return 0; });
  }
  return files;
}

/** Let `purge` take entries out of the Bin, noted before, and do what is left to do after it. */
async function removeForGood(purge: (before: (all: Purged) => Promise<void>) => Promise<Purged>): Promise<{ files: number; left: number; none?: true }> {
  let notes: string[] = [];
  const gone = await purge(async (all) => { notes = await noteUnfinished(all); });
  return { files: await finish(gone, notes), left: gone.left ?? 0, none: gone.none };
}

/** Delete one entry of the Bin for good, or several at once. Resolves how many files went with them, or null when none of them is there. */
export async function deleteForGood(entries: string | string[]): Promise<number | null> {
  const store = await getStore(), gone = await removeForGood((before) => store.purgeTrash(entries, before));
  return gone.none ? null : gone.files;
}

/** Delete everything in the Bin for good. Resolves how many files went with it, and how many entries are left (`Purged.left`). */
export async function emptyBin(): Promise<{ files: number; left: number }> {
  const store = await getStore();
  return removeForGood((before) => store.emptyTrash(before));
}

/**
 * Do what an earlier purge could not. A file that a row or an entry names by now stays. One note that fails does not stop the others.
 * `left`: one of them is still there.
 */
async function finishEarlier(): Promise<{ files: number; left: boolean }> {
  const store = await getStore(), docs = await getDocStore();
  const unfinished = () => docs.query<{ unfinishedPurge: string; keys?: string[] }>(SETTINGS, { where: [["unfinishedPurge", ">", ""]] });
  const notes = await unfinished();
  let files = 0;
  for (const { id, unfinishedPurge, keys } of notes) {
    try { files += await (keys ? finish({ keys: await store.unreferenced(keys), projects: [] }, [id]) : finish({ keys: [], projects: [unfinishedPurge] }, [])); }
    catch (e) { console.error("[bin] an earlier purge:", e instanceof Error ? e.message : e); }
  }
  // Asked by id: somebody may have purged something else meanwhile.
  const tried = new Set(notes.map((n) => n.id));
  return { files, left: tried.size > 0 && (await unfinished()).some((n) => tried.has(n.id)) };
}

/** Entries read in the first step. A night with nothing to do reads no more than these. */
const STEP = 20;
/** Entries read in each step after it. */
const NEXT_STEP = 100;
/** Entries removed in one night. The next night goes on from the old end. */
const PER_NIGHT = 500;
/**
 * Entries that name a file. Those of one step go together.
 * >>> WHY: to delete an asset, every other asset of its project in the Bin is asked whether it names the same file
 * (`unreferenced`). Every version that an upload replaced is an entry (#card1581). One by one, 500 of 3,000 would be 3 million
 * billed reads in one night.
 */
const HAS_FILE: ReadonlySet<string> = new Set(["asset", "drive"]);

/**
 * The nightly run: finish what an earlier purge could not, then remove the entries that have been in
 * the Bin longer than `retentionDays` (0 = never), from the oldest on.
 * >>> WHY from the old end: the run read the newest 500 entries, so behind 500 of them an older one stayed for ever.
 * `error` is the first thing that could not be removed: it stays longer than the owner chose, and Settings → Cloud says so (#card1921).
 */
export async function cleanBin(retentionDays: number): Promise<{ purged: number; objects: number; error?: string }> {
  const store = await getStore(), earlier = await finishEarlier();
  const done: Awaited<ReturnType<typeof cleanBin>> = { purged: 0, objects: earlier.files };
  if (earlier.left) done.error = "Files of something that was deleted for good are still in the file storage.";
  if (!(retentionDays > 0)) return done;
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  const stuck = new Set<string>();   // could not be removed tonight
  while (done.purged + stuck.size < PER_NIGHT) {
    const tried = done.purged + stuck.size, step = Math.min(tried ? NEXT_STEP : STEP, PER_NIGHT - tried);
    const oldest = (await store.listTrash(step + stuck.size, "oldest")).filter((e) => !stuck.has(e.id));
    const due = oldest.filter((e) => e.deletedAt <= cutoff), files = due.filter((e) => HAS_FILE.has(e.kind)).map((e) => e.id);
    let together = files.length > 1;
    if (together) {
      try { done.objects += await deleteForGood(files) ?? 0; done.purged += files.length; }
      catch (e) { together = false; console.error("[bin] entries:", e instanceof Error ? e.message : e); }   // one of them cannot go: each on its own
    }
    for (const entry of due) {
      if (together && HAS_FILE.has(entry.kind)) continue;
      try {
        done.objects += await deleteForGood(entry.id) ?? 0;
        done.purged++;
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        stuck.add(entry.id);
        done.error ??= `An entry of the Bin could not be deleted for good: ${why}`;
        console.error("[bin] entry:", why);
      }
    }
    if (due.length < oldest.length || oldest.length < step) return done;
  }
  return done;
}
