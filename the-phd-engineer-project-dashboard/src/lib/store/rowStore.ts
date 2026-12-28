import { hasFramework } from "../frameworks";
import "server-only";
import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import { freeName, lookedFor, short } from "../fileName";
import { plural } from "../fmt";
import { withoutEndSlashes } from "../longText";
import { words } from "../search/words";
import { imageKey } from "./bucketLayout";
import { DEFAULT_FOLDERS, isDefaultFolder } from "./defaults";
import type {
  AppAccount, DataStore, Project, Board, BoardColumn, Card, CardMove, CardPatch, CardWas, ApiKey, ForgeCredential, ForgeCredentialFull, Abbr,
  ProjectIndex, RoadmapItem, HumanFeedback, AssetFolder, Asset,
  IconConfig, PaletteColor, Cheatsheet, DocSyncFields, Doc, DocHash, DriveNode, ProjectGroup, GroupMember, Purged, TrashEntry,
  NoteDoc, ClaudeSessionMark, AppConnectionView, ResolvedRef, CardKind, SearchRows, SearchPage, FullBoard, BoardInfo, CardInfo, AddedKind, DoneBy, ContentCounts,
} from "./types";
import { cardEditNote } from "./types";
import {
  toProject, toGroup, toLog, toSop, toNote, toAppConnection, toTrash, toFolder, toAsset, toIcon,
  toCheatsheet, toDoc, toDocInfo, DOC_INFO, docHash, toDrive, toMemory, toRoadmap, toBoard, toColumn, toCardMove, toCard, toCardInfo, CARD_INFO,
  toSessionMark, toApiKey, toForge, toAbbr, toCardKind, personColumn, withPerson,
} from "./rowMap";
import { RestoreBlocked, explainDeletedAgain, explainHalfBack, explainHalfGone, explainLeadsNowhere, explainOverwritten, explainRestoreFailure, explainRetired, explainStillDeleted, isRestoreBlocked } from "./trashErrors";
import { restorableTables, retiredFeatureOf, withoutRetiredColumns } from "./rawRows";
import { compareCells, isMissingRow, isStaleDoc, isTaken, pkOf, rowMatches, sortRows, StaleDoc, type FindOpts, type Row, type RowDriver, type RowOp, type RowWhere } from "./rows";

/**
 * The DataStore — every domain rule of the dashboard, on top of a row driver (Firestore; see
 * rows.ts for why there is a seam at all).
 *
 * >>> RULE (a document database does no domain work for you, so all of it is here, explicitly):
 * - no cascades — when a parent goes, its children are deleted here, children first;
 * - no joins — related rows are fetched by key and stitched in code;
 * - no database ordering — every list is sorted here (`sortRows`);
 * - no unique constraints — a slot that must be unique is checked here before the insert;
 * - no foreign keys — "what it belonged to is gone" is checked here before a restore.
 *
 * >>> RULE (order of ops inside one `write`): a small write is all-or-nothing, but a very large
 * one (a whole project going to the bin) is committed in pieces. So ops are always ordered to be
 * SAFE IF CUT SHORT: the bin snapshot is written before anything is deleted, children are deleted
 * before their parent, and parents are inserted before their children.
 */

/** >>> RULE: never `__…__`. Firestore keeps such names for itself, and one save in 17 million failed (#card1797). */
const id = (): string => { const made = nanoid(12); return /^__.*__$/.test(made) ? id() : made; };

/*
  A strictly increasing clock (per process).
  >>> WHY: a document database has no insertion order, so two events written in the same
  millisecond (a card's "created" and its first "edited") would list in a random order. Never
  handing out the same instant twice removes the tie instead of having to break it.
*/
let lastTick = 0;
const now = (): string => {
  lastTick = Math.max(Date.now(), lastTick + 1);
  return new Date(lastTick).toISOString();
};

const trimOrNull = (v: string | null | undefined): string | null => v?.trim() || null;
const str = (v: unknown): string | null => (v == null ? null : String(v));

/**
 * The fingerprint (SHA-256) of a page's text and the `updated_at` it was made for, as two columns of the page.
 * A sync check compares these, and loading every text to work them out again cost 19 MB each time (#card1369).
 * >>> RULE: every save of a page writes both. They count only while the time is still the page's own (`docHash`):
 * the release before this one goes on saving pages without them while both run, and so may an import.
 */
const textHash = (content: unknown, updatedAt: unknown): Row => ({ content_hash: createHash("sha256").update(String(content ?? "")).digest("hex"), content_hash_at: updatedAt });
/** So many texts are held at one time while missing fingerprints are made, and so many are stored in one write. */
const HASH_BATCH = 200;

/** Columns a project LIST leaves behind — the per-project index blobs can run to megabytes. */
const PROJECT_HEAVY = ["tree_json", "dep_json", "docs_json"] as const;

/*
  What search reads, per kind: the table, the column that says "newest", what to leave behind and
  how a row becomes its domain shape. See `listForSearch`.
  >>> WHY `order` is one plain column and never comes with a filter: an order on a single column
  needs no composite index in Firestore, so this read works on a fresh database. A filter beside
  it would need an index per table, and without one the driver falls back to reading the whole
  table. (That is why deleted memory entries are dropped here, in code.)
  >>> `columns` has no time column and is small (a handful per board): it is read without an order.
*/
type SearchRead<K extends keyof SearchRows> = {
  table: string; order: string | null; omit?: readonly string[];
  keep?: (r: Row) => boolean; map: (r: Row) => SearchRows[K];
};
const SEARCH_READS: { [K in keyof SearchRows]: SearchRead<K> } = {
  projects: { table: "projects", order: "updated_at", omit: [...PROJECT_HEAVY, "features_json", "libraries_json", "tech_json", "palette_json", "setup_guide", "ai_philosophy", "ui_philosophy"], map: toProject },
  boards: { table: "boards", order: "updated_at", map: toBoard },
  columns: { table: "board_columns", order: null, map: toColumn },
  cards: { table: "cards", order: "updated_at", map: toCard },
  notes: { table: "project_notes", order: "updated_at", omit: ["doc_json", "header", "footer"], map: toNote },
  docs: { table: "project_docs", order: "updated_at", map: toDoc },
  memory: { table: "project_memory", order: "created_at", keep: (r) => r.deleted_at == null, map: toMemory },
  roadmap: { table: "project_roadmap", order: "created_at", map: toRoadmap },
  sop: { table: "project_sop", order: "created_at", map: toSop },
  cheatsheets: { table: "project_cheatsheets", order: "updated_at", map: toCheatsheet },
  abbreviations: { table: "abbreviations", order: "created_at", map: toAbbr },
  drive: { table: "drive_nodes", order: "updated_at", map: toDrive },
};
/** The counter behind `countHumanNotes`. */
const HUMAN_NOTES = "human_notes";
/** The most rows one search read may ask for, whatever the caller passes. */
const SEARCH_READ_MAX = 5000;

/** `Project` field → `projects` column, for the fields a patch may touch. */
const PROJECT_COLUMNS: Record<string, string> = {
  name: "name", rootPath: "root_path", description: "description", repoUrl: "repo_url",
  forgeCredentialId: "forge_credential_id", githubUrl: "github_url", gitlabUrl: "gitlab_url",
  homepage: "homepage", setupGuide: "setup_guide", aiPhilosophy: "ai_philosophy",
  uiPhilosophy: "ui_philosophy", brandColor: "brand_color", framework: "framework",
  frappeApp: "frappe_app", benchPath: "bench_path", groupId: "group_id", groupRole: "group_role",
  groupAppRef: "group_app_ref",
};

/** child table → [foreign-key column, parent table]. What "what it belonged to is gone" means. */
const PARENTS: Record<string, Array<[column: string, parent: string]>> = {
  boards: [["project_id", "projects"]],
  board_columns: [["board_id", "boards"]],
  cards: [["column_id", "board_columns"]],
  card_moves: [["card_id", "cards"]],
  project_docs: [["project_id", "projects"]],
  project_notes: [["project_id", "projects"]],
  project_sop: [["project_id", "projects"]],
  project_roadmap: [["project_id", "projects"]],
  project_memory: [["project_id", "projects"]],
  project_log: [["project_id", "projects"]],
  project_assets: [["project_id", "projects"]],
  project_folders: [["project_id", "projects"]],
  project_icons: [["project_id", "projects"]],
  project_cheatsheets: [["project_id", "projects"]],
  drive_nodes: [["parent_id", "drive_nodes"]],
  app_connections: [["project_id", "projects"], ["connected_id", "projects"]],
};

/** table → column sets that must stay unique. Checked on restore (and on the writes below). */
const UNIQUES: Record<string, string[][]> = {
  projects: [["name"], ["slug"]],
  project_assets: [["project_id", "folder", "name", "app_ref"]],
  project_folders: [["project_id", "path"]],
  project_icons: [["project_id", "scope", "key"]],
  project_cheatsheets: [["project_id", "library"]],
  app_connections: [["project_id", "app_ref", "connected_id", "connected_app"]],
};

/** Where the id can come from outside (`syncId`, `wrongId`), so that a new thing can get the id of a deleted one. */
const ID_COMES_AGAIN = new Set(["project_docs", "project_notes"]);
/** No deletion takes this long. After it, one that is not finished was cut off. */
const DELETION_MS = 10 * 60_000;
/**
 * So long after a deletion or a restore began, an entry whose thing is there cannot be deleted for good. One of the two was cut off
 * then, and the entry alone holds the rest.
 * >>> WHY not for ever: an entry that only lost the last step of its restore would never leave the Bin, not even at night.
 */
const HALF_WAY_MS = 24 * 60 * 60_000;
/** What can hold so many rows that its deletion goes in pieces on Firestore: the kind of its entry in the Bin, and its table. */
const IN_PIECES: Record<string, string> = { project: "projects", board: "boards", column: "board_columns", card: "cards", drive: "drive_nodes" };

/** Where a thing of each kind is kept (`isThere`). */
const TABLE_OF: Record<AddedKind, string> = {
  project: "projects", board: "boards", card: "cards", feedback: "card_moves", log: "project_log", sop: "project_sop", memory: "project_memory",
  roadmap: "project_roadmap", doc: "project_docs", folder: "project_folders", drive: "drive_nodes", connection: "app_connections",
};

/** Tables whose rows belong to a project and go with it (bin snapshot + delete). */
const PROJECT_OWNED = [
  "project_docs", "project_notes", "project_sop", "project_roadmap", "project_memory", "project_log",
  "project_assets", "project_folders", "project_icons", "project_cheatsheets",
] as const;

const uniqueErr = (table: string, cols: string[]) => new Error(`UNIQUE constraint failed: ${cols.map((c) => `${table}.${c}`).join(", ")}`);
/** The lane a card should go to is not there. `laneGone` in lib/api.ts makes the answer of it. */
const noLane = () => new Error("FOREIGN KEY constraint failed: cards.column_id");
/** The lane belongs to another board, and with it to another project as a rule. The same function answers it. */
const otherBoard = () => new Error("This lane is on another board than the card");
/** The Drive folder that something should go into is not there. `intoFolder` in lib/api.ts makes the answer of it. */
const noFolder = () => new Error("FOREIGN KEY constraint failed: drive_nodes.parent_id");

export class RowStore implements DataStore {
  readonly backend: string;
  protected readonly d: RowDriver;
  constructor(d: RowDriver) { this.d = d; this.backend = d.backend; }

  close() { this.d.close?.(); }
  async ping() { await this.d.ping(); }

  async init() {
    await this.d.init();
    // One-time data fixes, each guarded by a `counters` flag so it runs ONCE per workspace
    // (init runs on every boot — and on every cold start in the cloud, where it must stay cheap).
    const steps: Array<[flag: string, run: () => Promise<void>]> = [
      ["card_refs_backfilled", () => this.backfillCardRefs()],
      ["gm_backfilled", () => this.backfillGroupMembers()],
      ["abbr_seeded", () => this.seedDefaultAbbreviations()],
      ["items_to_cards", () => this.migrateItemsToCards()],
    ];
    const done = await Promise.all(steps.map(([flag]) => this.d.counter(flag)));
    for (let i = 0; i < steps.length; i++) {
      if (done[i] != null) continue;
      await steps[i][1]();
      await this.d.bump(steps[i][0]);
    }
  }

  // ── small helpers ────────────────────────────────────────────────────────────
  /** Next sequential human-friendly ref for a prefix, e.g. nextRef("card") → "card34". */
  private async nextRef(prefix: string): Promise<string> { return `${prefix}${await this.d.bump(prefix)}`; }
  /**
   * Update a row that must exist; null when it does not (a driver's update of a missing row is an error).
   * `was` holds what the caller saw in the row: `StaleDoc` when it is something else by now, or when somebody
   * writes the row at the same moment. The same words sent again are no conflict: the answer to the first save was lost.
   */
  private async patch(table: string, rid: string, patch: Row, was?: Row): Promise<Row | null> {
    const cur = await this.d.get(table, rid);
    if (!cur) return null;
    // "", null and an empty list all say that nothing is there.
    const words = (v: unknown) => (v === "[]" ? null : v || null), seen = Object.entries(was ?? {}), holds = (col: string, saw: unknown) => words(cur[col]) === words(saw);
    if (seen.some(([col, saw]) => !holds(col, saw) && !holds(col, patch[col]))) throw new StaleDoc();
    return this.unlessGone(table, rid, async () => {
      await this.d.write([{ op: "update", table, id: rid, patch, expectedUpdatedAt: seen.length ? (cur.updated_at as string) ?? null : undefined }]);
      return { ...cur, ...patch };
    });
  }
  /**
   * What `write` answers, or null when the row it is about is gone. Somebody can delete a row between the read
   * and the write, and that is "not found" for the caller, not a failure of the server (#card1435).
   * >>> WHY it looks again: the write can hold other rows too, and a missing one of those is a failure.
   */
  private async unlessGone<T>(table: string, rid: string, write: () => Promise<T>): Promise<T | null> {
    try { return await write(); } catch (e) {
      if ((isMissingRow(e) || isStaleDoc(e)) && !(await this.d.get(table, rid))) return null;
      throw e;
    }
  }
  private del = (table: string, rows: Row[]): RowOp[] => rows.map((r) => ({ op: "delete" as const, table, id: String(r[pkOf(table)]) }));
  private ins = (table: string, rows: Row[]): RowOp[] => rows.map((row) => ({ op: "insert" as const, table, row }));
  /** Next free position in an ordered list (max + 1, or 0). */
  private static nextPos(rows: Row[]): number {
    return rows.reduce((m, r) => Math.max(m, Number(r.position ?? -1)), -1) + 1;
  }

  // ── one-time data fixes ──────────────────────────────────────────────────────
  /** Give cards made before refs existed a sequential #card ref, oldest first. */
  private async backfillCardRefs() {
    const bare = sortRows((await this.d.find("cards")).filter((r) => !r.ref), ["created_at", "asc"], ["position", "asc"]);
    for (const r of bare) await this.d.write([{ op: "update", table: "cards", id: r.id as string, patch: { ref: await this.nextRef("card") } }]);
  }
  /* Seed project_group_members from the legacy per-project columns. Reversible: the columns keep
     the same data, so this only ADDS the row form — nothing is dropped. */
  private async backfillGroupMembers() {
    const have = new Set((await this.d.find("project_group_members")).map((m) => `${m.group_id}:${m.project_id}`));
    const rows = (await this.d.find("projects", undefined, { omit: PROJECT_HEAVY })).filter((p) => p.group_id && !have.has(`${p.group_id}:${p.id}`));
    await this.d.write(this.ins("project_group_members", rows.map((p) => ({
      id: id(), group_id: p.group_id, project_id: p.id, role: p.group_role ?? null, app_ref: p.group_app_ref ?? null, created_at: now(),
    }))));
  }
  /**
   * Seed the default `$`-menu abbreviations (prj/mod/sec/dir) so the editor suggests them out of
   * the box. The once-flag means a default a user deleted is not re-added on the next boot.
   */
  private async seedDefaultAbbreviations() {
    const have = new Set((await this.d.find("abbreviations")).map((a) => a.key));
    const defaults: [string, string][] = [["prj", "project"], ["mod", "module"], ["sec", "section"], ["dir", "dir"]];
    await this.d.write(this.ins("abbreviations", defaults.filter(([k]) => !have.has(k)).map(([key, value]) => ({ id: id(), key, value, created_at: now() }))));
  }

  /*
    ── tasks & issues → cards (one time) ─────────────────────────────────────────────────────────
    The dashboard used to keep a second list of work beside the board (`project_items`: task /
    issue / improvement). Cards are now the only unit of work, tagged `kind`. Every old item is
    MOVED onto its project's board — never dropped:
    - it keeps its lane when that lane still exists; otherwise open work goes to the first lane
      and closed / resolved work to the last one (the board's "done" end);
    - task → kind "task"; issue → kind "bug"; improvement → kind "task" + the tag "improvement";
    - what it concerned (`dir_ref`) becomes a tag;
    - >>> its REF BECOMES THE CARD'S REF. `#task34` and `#bug7` are written all over logs, notes
      and memory; keeping the ref is what keeps every one of those mentions resolving.
    The `project_items` table is left exactly as it was (no DROP, ever) — it is simply not read again.
    Only a project that is deleted for good takes its rows along (`forgetProject`).
  */
  private async migrateItemsToCards() {
    const items = await this.d.find("project_items");
    if (!items.length) return;
    const byProject = new Map<string, Row[]>();
    for (const it of items) byProject.set(it.project_id as string, [...(byProject.get(it.project_id as string) ?? []), it]);
    for (const [projectId, rows] of byProject) {
      const project = await this.d.get("projects", projectId);
      if (!project) continue;                       // an orphan of a project that is gone
      const { lanes, ops } = await this.lanesForItems(projectId, String(project.name ?? "Project"));
      ops.push(...(await this.itemCardOps(rows, lanes, await this.d.find("cards", { column_id: lanes.map((l) => l.id as string) }))));
      await this.d.write(ops);
    }
  }
  /** The lanes old items land in: the project's oldest board (made now if it has none). */
  private async lanesForItems(projectId: string, projectName: string): Promise<{ lanes: Row[]; ops: RowOp[] }> {
    const board = sortRows(await this.d.find("boards", { project_id: projectId }), ["created_at", "asc"])[0];
    if (board) {
      const lanes = sortRows(await this.d.find("board_columns", { board_id: board.id as string }), ["position", "asc"]);
      if (lanes.length) return { lanes, ops: [] };
    }
    const made = this.boardOps(projectId, `${projectName} board`);
    return { lanes: made.lanes, ops: made.ops };
  }
  /** Card rows (+ their "created" history row) for a set of legacy items. Skips a ref already on a card. */
  private async itemCardOps(items: Row[], lanes: Row[], cardsInLanes: Row[]): Promise<RowOp[]> {
    const ops: RowOp[] = [];
    if (!lanes.length) return ops;
    const taken = new Set((await this.d.find("cards", { ref: items.map((i) => String(i.ref ?? "")).filter(Boolean) })).map((c) => c.ref));
    const nextPos = new Map<string, number>(lanes.map((l) => [l.id as string, RowStore.nextPos(cardsInLanes.filter((c) => c.column_id === l.id))]));
    for (const it of sortRows(items, ["created_at", "asc"])) {
      if (it.ref && taken.has(it.ref)) continue;
      const open = it.status === "open";
      const lane = lanes.find((l) => l.id === it.column_id) ?? (open ? lanes[0] : lanes[lanes.length - 1]);
      const tags = [it.kind === "improvement" ? "improvement" : null, trimOrNull(str(it.dir_ref))?.slice(0, 80) ?? null].filter(Boolean) as string[];
      const position = nextPos.get(lane.id as string) ?? 0;
      nextPos.set(lane.id as string, position + 1);
      /* >>> WHY a derived id: an item from before refs existed has nothing else to recognise it by.
         With the card's id derived from the item's, running this twice (an import that was
         interrupted and started again) finds the card already there instead of making a twin. */
      const cardId = `i_${it.id}`;
      if (await this.d.get("cards", cardId)) continue;
      ops.push({ op: "insert", table: "cards", row: {
        id: cardId, ref: (it.ref as string) || (await this.nextRef("card")), column_id: lane.id, app_ref: trimOrNull(str(it.app_ref)),
        title: it.title, body: it.body ?? null, tags: JSON.stringify(tags), priority: null,
        kind: it.kind === "issue" ? "bug" : "task", position,
        created_at: it.created_at, updated_at: it.updated_at ?? it.created_at,
      } });
      ops.push({ op: "insert", table: "card_moves", row: {
        id: id(), card_id: cardId, kind: "create", from_col: null, to_col: lane.title ?? null,
        note: `Moved onto the board from Tasks & Issues${open ? "" : ` (it was ${it.status})`}`, by: "ai", created_at: it.created_at,
      } });
    }
    return ops;
  }

  // ── projects ─────────────────────────────────────────────────────────────────
  /* >>> A LIST carries no file tree, dependency graph or docs index (`dirTree`/`depGraph` null,
     `docs` empty): those run to megabytes per project and no list shows them. `getProject` has them. */
  async listProjects() {
    return sortRows(await this.d.find("projects", undefined, { omit: PROJECT_HEAVY }), ["updated_at", "desc"]).map(toProject);
  }
  async getProject(pid: string) {
    const r = await this.d.get("projects", pid);
    return r ? toProject(r) : null;
  }
  async getProjectInfo(pid: string) {
    const [r] = await this.d.find("projects", { id: [pid] }, { omit: PROJECT_HEAVY });
    return r ? toProject(r) : null;
  }
  private async assertFree(table: string, row: Row, exceptId?: string) {
    for (const cols of UNIQUES[table] ?? []) {
      const where = Object.fromEntries(cols.map((c) => [c, (row[c] ?? null) as string | number | null]));
      if ((await this.d.find(table, where, { limit: 2 })).some((r) => r[pkOf(table)] !== exceptId)) throw uniqueErr(table, cols);
    }
  }
  /** A board + its lifecycle lanes, as ops (so a project and its board are created together). */
  private boardOps(projectId: string | null, title: string): { boardId: string; lanes: Row[]; ops: RowOp[] } {
    const boardId = id();
    const ts = now();
    // To do → Working on it → Testing → UAT → Done. UAT is the lane a human may act on
    // (feedback / rework); the rest stay AI-only. `kind` survives a rename of the lane.
    const titles: [string, string | null][] = [["To do", null], ["Working on it", null], ["Testing", null], ["UAT", "uat"], ["Done", null]];
    const lanes: Row[] = titles.map(([t, kind], i) => ({ id: id(), board_id: boardId, title: t, position: i, color: null, kind }));
    return { boardId, lanes, ops: [{ op: "insert", table: "boards", row: { id: boardId, project_id: projectId, title, created_at: ts, updated_at: ts } }, ...this.ins("board_columns", lanes)] };
  }
  async createProject(input: { name: string; slug: string; rootPath?: string | null; repoUrl?: string | null; forgeCredentialId?: string | null }) {
    const ts = now();
    const row: Row = {
      id: id(), ref: "", name: input.name, slug: input.slug, root_path: input.rootPath ?? null,
      description: null, repo_url: input.repoUrl ?? null, forge_credential_id: input.forgeCredentialId ?? null, app_accounts: null, github_url: null, gitlab_url: null, homepage: null,
      setup_guide: null, size_bytes: null, file_count: null, indexed_at: null,
      tech_json: "[]", tree_json: null, features_json: "[]", libraries_json: "[]", docs_json: null, dep_json: null,
      ai_philosophy: null, ui_philosophy: null, brand_color: null, palette_json: null, logo_asset_id: null,
      framework: null, frappe_app: null, bench_path: null, group_id: null, group_role: null, group_app_ref: null,
      created_at: ts, updated_at: ts,
    };
    await this.assertFree("projects", row);          // >>> RULE (user directive): a project name is unique
    row.ref = await this.nextRef("proj");
    // >>> RULE (user directive): every project gets a linked board at birth, so the AI can start
    // filing work immediately — and its default (system) asset folders.
    await this.d.write([
      { op: "insert", table: "projects", row },
      ...this.boardOps(row.id as string, `${input.name} board`).ops,
      ...this.ins("project_folders", DEFAULT_FOLDERS.map((path) => ({ id: id(), project_id: row.id, path, created_at: ts }))),
    ]);
    return toProject(row);
  }
  async updateProject(pid: string, patch: Partial<Pick<Project, "name" | "rootPath" | "description" | "repoUrl" | "forgeCredentialId" | "githubUrl" | "gitlabUrl" | "homepage" | "setupGuide" | "aiPhilosophy" | "uiPhilosophy" | "brandColor" | "framework" | "frappeApp" | "benchPath" | "groupId" | "groupRole" | "groupAppRef">>, expectedUpdatedAt?: string, was?: Record<string, unknown>) {
    const cur = await this.d.get("projects", pid);
    if (!cur) return null;
    const set: Row = { updated_at: now() };
    for (const [field, column] of Object.entries(PROJECT_COLUMNS)) {
      const v = (patch as Record<string, unknown>)[field];
      if (v !== undefined) set[column] = v;
    }
    const next = { ...cur, ...set };
    // An older form may still hold the words from before somebody changed them (#card1562). "" and null both say that nothing is there.
    const seen = Object.entries(PROJECT_COLUMNS).filter(([field, column]) => typeof was?.[field] === "string" && set[column] !== undefined);
    if (seen.some(([field, column]) => (cur[column] ?? "") !== was![field] && (cur[column] ?? "") !== (set[column] ?? ""))) throw new StaleDoc();
    if (seen.length) expectedUpdatedAt ??= String(cur.updated_at);
    if (set.name !== undefined && set.name !== cur.name) await this.assertFree("projects", { name: set.name, slug: null }, pid).catch((e) => { if (/projects\.name/.test((e as Error).message)) throw e; });
    const ops: RowOp[] = [{ op: "update", table: "projects", id: pid, patch: set, expectedUpdatedAt }];
    /*
      Keep an auto-created board's title in step with a project rename.
      >>> RULE: only boards still carrying the generated `<old name> board` title are renamed —
      a board the user titled themselves is theirs, and must never be clobbered by a rename.
    */
    if (typeof set.name === "string" && set.name !== cur.name) {
      for (const b of await this.d.find("boards", { project_id: pid, title: `${cur.name} board` })) {
        ops.push({ op: "update", table: "boards", id: b.id as string, patch: { title: `${set.name} board`, updated_at: now() } });
      }
    }
    // Keep the members table (the read source) in step with the legacy columns.
    if (patch.groupId !== undefined || patch.groupRole !== undefined || patch.groupAppRef !== undefined) {
      ops.push(...this.del("project_group_members", await this.d.find("project_group_members", { project_id: pid })));
      if (next.group_id) ops.push({ op: "insert", table: "project_group_members", row: { id: id(), group_id: next.group_id, project_id: pid, role: next.group_role ?? null, app_ref: next.group_app_ref ?? null, created_at: now() } });
    }
    return this.unlessGone("projects", pid, async () => { await this.d.write(ops); return toProject(next); });
  }
  /*
    >>> WHY this write counts only while the project is the one that was read, and looks again if not: the column holds the
    accounts of all apps. Two owners choosing for two apps in the same moment would undo one of the choices.
  */
  async setAppAccount(pid: string, app: string, pair: AppAccount | null, tries = 5): Promise<Project | null> {
    const cur = await this.d.get("projects", pid);
    if (!cur) return null;
    const all = { ...toProject(cur).appAccounts };
    if (pair) all[app] = pair; else delete all[app];
    const patch = this.appAccountsPatch(all);
    try {
      return await this.unlessGone("projects", pid, async () => {
        await this.d.write([{ op: "update", table: "projects", id: pid, patch, expectedUpdatedAt: String(cur.updated_at) }]);
        return toProject({ ...cur, ...patch });
      });
    } catch (e) {
      if (tries > 1 && isStaleDoc(e)) return this.setAppAccount(pid, app, pair, tries - 1);
      throw e;
    }
  }
  private appAccountsPatch = (all: Record<string, AppAccount>): Row => ({ app_accounts: Object.keys(all).length ? JSON.stringify(all) : null, updated_at: now() });
  async saveProjectIndex(pid: string, index: ProjectIndex) {
    const ts = now();
    const next = await this.patch("projects", pid, {
      size_bytes: index.sizeBytes, file_count: index.fileCount, tech_json: JSON.stringify(index.techStack),
      tree_json: JSON.stringify(index.dirTree), features_json: JSON.stringify(index.features),
      libraries_json: JSON.stringify(index.libraries), docs_json: JSON.stringify(index.docs),
      dep_json: JSON.stringify(index.depGraph), indexed_at: ts, updated_at: ts,
    });
    return next ? toProject(next) : null;
  }
  /**
   * >>> WHY the pages are looked at and not counted: a picture is a row of the same table, and rows from before 21 Dec 2026 lack
   * the two columns that tell. Firestore does not count those as empty, and the question before a deletion would name too few.
   * The driver keeps this list, and a project that was linked by mistake has none.
   */
  async countContents(pid: string, standardSteps: ReadonlySet<string>): Promise<ContentCounts | null> {
    const of = { project_id: pid }, count = (table: string, more?: RowWhere) => this.d.count(table, { ...of, ...more });
    const [project, boards, sop, folders, docs, notes, memory, log, roadmap, files, cheatsheets, ...rest] = await Promise.all([
      this.getProjectInfo(pid), this.listBoards(pid), this.d.find("project_sop", of, { only: ["text"] }), this.d.find("project_folders", of, { only: ["path"] }), count("project_docs"),
      count("project_notes"), count("project_memory", { deleted_at: null }), count("project_log"), count("project_roadmap"), count("project_assets"), count("project_cheatsheets"),
      count("project_icons"), count("app_connections"), this.d.count("app_connections", { connected_id: pid }),
    ]);
    if (!project) return null;
    const lanes = boards.length ? await this.d.find("board_columns", { board_id: boards.map((b) => b.id) }, { only: ["id"] }) : [];
    const pages = docs ? (await this.allDocRows(pid)).filter((r) => !r.image_hash) : [];
    return {
      cards: lanes.length ? await this.d.count("cards", { column_id: lanes.map((l) => l.id as string) }) : 0,
      notes, memory, log, roadmap, files, steps: sop.filter((s) => !standardSteps.has(String(s.text))).length,
      pages: pages.length, ownPages: pages.filter((r) => !r.source_time).length,
      texts: cheatsheets + [project.description, project.setupGuide, project.aiPhilosophy, project.uiPhilosophy].filter((text) => text?.trim()).length,
      other: rest.reduce((n, more) => n + more, Math.max(0, boards.length - 1) + folders.filter((f) => !isDefaultFolder(String(f.path))).length
        + project.palette.length + [project.logoAssetId, project.brandColor].filter(Boolean).length),
    };
  }
  /*
    A deleted project goes to the bin as ONE entry holding every row it owned.
    >>> RULE: its older entries stay as they are. What was deleted before is not among these rows, and it was in no
    entry any more when the project came back: a card, or the older version of a file. While the project is in the bin, a
    restore of one says to restore the project first. They go when the project is deleted for good (`forgetProject`).
    >>> RULE: the project's own row goes last, and only as it was read. Somebody can rename it or choose its account in this
    moment, and the bin would hold the older one (#card1675). Then all of it is read again. `cut` is the entry of a try that was
    refused half way: more than 400 rows go in several commits on Firestore.
  */
  async deleteProject(pid: string, who?: DoneBy, tries = 5, cut?: Row): Promise<boolean> {
    const project = await this.d.get("projects", pid);
    if (!project) return this.inBin(pid);
    const boards = await this.d.find("boards", { project_id: pid });
    const { cols, cards, moves } = await this.boardContents(boards.map((b) => b.id as string));
    const owned: Record<string, Row[]> = {};
    await Promise.all(PROJECT_OWNED.map(async (t) => { owned[t] = await this.d.find(t, { project_id: pid }); }));
    // Both ENDS of a connection reference a project, so take the inbound ones too — once each
    // (a link between two apps of the SAME bench matches both queries).
    const conns = new Map<string, Row>();
    for (const r of [...(await this.d.find("app_connections", { project_id: pid })), ...(await this.d.find("app_connections", { connected_id: pid }))]) conns.set(r.id as string, r);
    // >>> NOT drive_nodes: the Drive is GLOBAL — a project owns its assets, not the Drive.
    const left: Record<string, Row[]> = { projects: [project], boards, board_columns: cols, cards, card_moves: moves, ...owned, app_connections: [...conns.values()] };
    const snapshot = cut ? RowStore.withGone(left, cut) : left;
    const members = await this.d.find("project_group_members", { project_id: pid });
    const entry = this.trashOp("project", pid, String(project.name || "Project"), null, `${plural(snapshot.boards.length, "board")} · ${plural(snapshot.cards.length, "card")} · ${plural(snapshot.project_notes.length, "note")}`, snapshot, who);
    try {
      await this.d.write([
        ...(cut ? this.del("trash", [cut]) : []), entry,
        ...this.del("card_moves", moves), ...this.del("cards", cards), ...this.del("board_columns", cols), ...this.del("boards", boards),
        ...PROJECT_OWNED.flatMap((t) => this.del(t, owned[t])),
        ...this.del("app_connections", [...conns.values()]), ...this.del("project_group_members", members),
        RowStore.delAsRead("projects", project),
      ]);
    } catch (e) {
      if (!isStaleDoc(e) || tries <= 1) throw e;
      const half = "row" in entry && (await this.d.get("trash", String(entry.row.id)));
      return this.deleteProject(pid, who, tries - 1, half || cut);
    }
    await this.placeLate(snapshot.board_columns, undefined, who);
    return true;
  }
  /** The rows that are `left` of a project, and with them those that only the entry `cut` still has. */
  private static withGone(left: Record<string, Row[]>, cut: Row): Record<string, Row[]> {
    const before = JSON.parse(String(cut.snapshot)) as Record<string, Row[]>;
    return Object.fromEntries(Object.entries(left).map(([table, rows]) => {
      const here = new Set(rows.map((r) => r.id));
      return [table, [...rows, ...(before[table] ?? []).filter((r) => !here.has(r.id))]];
    }));
  }
  /** Every lane, card and history row under a set of boards. */
  private async boardContents(boardIds: string[]): Promise<{ cols: Row[]; cards: Row[]; moves: Row[] }> {
    const cols = boardIds.length ? await this.d.find("board_columns", { board_id: boardIds }) : [];
    const cards = cols.length ? await this.d.find("cards", { column_id: cols.map((c) => c.id as string) }) : [];
    const moves = cards.length ? await this.d.find("card_moves", { card_id: cards.map((c) => c.id as string) }) : [];
    return { cols, cards, moves };
  }

  // ── project groups (a product/system of related projects that share services) ──
  private async withMembers(groups: Row[]) {
    if (!groups.length) return [];
    const members = await this.d.find("project_group_members", { group_id: groups.map((g) => g.id as string) });
    const projects = members.length ? await this.d.find("projects", { id: [...new Set(members.map((m) => m.project_id as string))] }, { omit: PROJECT_HEAVY }) : [];
    const byId = new Map(projects.map((p) => [p.id as string, p]));
    return groups.map((g) => ({
      ...toGroup(g),
      members: members.filter((m) => m.group_id === g.id && byId.has(m.project_id as string))
        .map((m): GroupMember => {
          const p = byId.get(m.project_id as string)!;
          return { id: p.id as string, name: p.name as string, ref: (p.ref as string) ?? "", role: (m.role as string) ?? null, framework: (p.framework as string) ?? null, app: (m.app_ref as string) ?? null };
        })
        .sort((a, b) => compareCells(a.name, b.name)),
    }));
  }
  async listGroups() { return this.withMembers(sortRows(await this.d.find("project_groups"), ["updated_at", "desc"])); }
  async getGroup(gid: string) {
    const g = await this.d.get("project_groups", gid);
    return g ? (await this.withMembers([g]))[0] : null;
  }
  async createGroup(input: { name: string; description?: string | null }) {
    const ts = now();
    const row: Row = { id: id(), ref: await this.nextRef("grp"), name: input.name, description: input.description ?? null, created_at: ts, updated_at: ts };
    await this.d.write([{ op: "insert", table: "project_groups", row }]);
    return toGroup(row);
  }
  async updateGroup(gid: string, patch: Partial<Pick<ProjectGroup, "name" | "description">>, was?: { description: string }) {
    const set: Row = { updated_at: now() };
    if (patch.name != null) set.name = patch.name;
    if (patch.description !== undefined) set.description = patch.description;
    const next = await this.patch("project_groups", gid, set, was);
    return next ? toGroup(next) : null;
  }
  async deleteGroup(gid: string) {
    // Detach members first (never orphan a project), then drop the group.
    const there = await this.d.get("project_groups", gid);
    const detached = await this.d.find("projects", { group_id: gid }, { omit: PROJECT_HEAVY });
    await this.d.write([
      ...detached.map((p): RowOp => ({ op: "update", table: "projects", id: p.id as string, patch: { group_id: null, group_role: null } })),
      ...this.del("project_group_members", await this.d.find("project_group_members", { group_id: gid })),
      { op: "delete", table: "project_groups", id: gid },
    ]);
    return !!there;      // a group does not go to the Bin
  }

  // ── project cloud memory ─────────────────────────────────────────────────────
  // >>> RULE: memory deletes are SOFT (deleted_at) so a note can be revived — nothing the next
  // session might need is lost for good. `listMemory` shows only live notes.
  async listMemory(projectId: string, app?: string | null) {
    const rows = await this.d.find("project_memory", { project_id: projectId, app_ref: trimOrNull(app) });
    return sortRows(rows.filter((r) => r.deleted_at == null), ["created_at", "desc"]).map(toMemory);
  }
  async listDeletedMemory(projectId: string) {
    return sortRows((await this.d.find("project_memory", { project_id: projectId })).filter((r) => r.deleted_at != null), ["deleted_at", "desc"]).map(toMemory);
  }
  async addMemory(input: { projectId: string; content: string; author: string; personId?: string | null; appRef?: string | null }) {
    const row: Row = { id: id(), project_id: input.projectId, content: input.content, author: input.author, ...personColumn({ by: input.author, personId: input.personId }), app_ref: trimOrNull(input.appRef), created_at: now(), deleted_at: null };
    await this.d.write([{ op: "insert", table: "project_memory", row }]);
    return toMemory(row);
  }
  async deleteMemory(mid: string) {
    const cur = await this.d.get("project_memory", mid);
    if (cur && cur.deleted_at == null) await this.unlessGone("project_memory", mid, () => this.d.write([{ op: "update", table: "project_memory", id: mid, patch: { deleted_at: now() } }]));
    return !!cur;
  }
  async reviveMemory(mid: string) {
    const next = await this.patch("project_memory", mid, { deleted_at: null });
    return next ? toMemory(next) : null;
  }

  // ── roadmap ──────────────────────────────────────────────────────────────────
  /* `app` scopes to one app of a Frappe bench; omitted = the project's own roadmap. */
  async listRoadmap(projectId: string, app?: string | null) {
    return sortRows(await this.d.find("project_roadmap", { project_id: projectId, app_ref: trimOrNull(app) }), ["position", "asc"], ["created_at", "asc"]).map(toRoadmap);
  }
  async addRoadmapItem(input: { projectId: string; title: string; detail?: string | null; status?: RoadmapItem["status"]; appRef?: string | null }) {
    const a = trimOrNull(input.appRef);
    const row: Row = {
      id: id(), project_id: input.projectId, title: input.title, detail: input.detail ?? null, status: input.status ?? "planned",
      position: RowStore.nextPos(await this.d.find("project_roadmap", { project_id: input.projectId, app_ref: a })), app_ref: a, created_at: now(),
    };
    await this.d.write([{ op: "insert", table: "project_roadmap", row }]);
    return toRoadmap(row);
  }
  async setRoadmapStatus(rid: string, status: RoadmapItem["status"]) {
    const next = await this.patch("project_roadmap", rid, { status });
    return next ? toRoadmap(next) : null;
  }
  async deleteRoadmapItem(rid: string, who?: DoneBy) {
    const r = await this.d.get("project_roadmap", rid);
    if (!r) return this.inBin(rid);
    await this.d.write([this.trashOp("roadmap", rid, String(r.title || "Roadmap item"), str(r.project_id), str(r.status), { project_roadmap: [r] }, who), { op: "delete", table: "project_roadmap", id: rid }]);
    return true;
  }

  async isThere(kind: AddedKind, id: string) {
    const r = await this.d.get(TABLE_OF[kind], id);
    return !!r && !r.deleted_at;
  }

  // ── refs (#proj7 / #card12 / the legacy #task34 · #bug7 · #imp3) ──────────────
  async resolveRef(ref: string): Promise<ResolvedRef | null> {
    const clean = ref.replace(/^#/, "").trim();
    if (!clean) return null;
    if (clean.startsWith("proj")) {
      const r = (await this.d.find("projects", { ref: clean }, { limit: 1 }))[0];
      return r ? { type: "project", entity: toProject(r) } : null;
    }
    const c = (await this.d.find("cards", { ref: clean }, { limit: 1 }))[0];
    if (!c) return null;
    const lane = await this.d.get("board_columns", c.column_id as string);
    const board = lane ? await this.d.get("boards", lane.board_id as string) : null;
    return { type: "card", entity: toCard(c), boardId: str(board?.id), projectId: str(board?.project_id), lane: str(lane?.title) };
  }

  // ── AI/human working log ─────────────────────────────────────────────────────
  async listLog(projectId: string, limit = 100) {
    return (await this.d.find("project_log", { project_id: projectId }, { orderBy: ["created_at", "desc"], limit })).map(toLog);
  }
  async addLog(input: { projectId: string; actor: string; personId?: string | null; action: string; sessionId?: string | null }) {
    const row: Row = { id: id(), project_id: input.projectId, actor: input.actor, ...personColumn({ by: input.actor, personId: input.personId }), action: input.action, session_id: input.sessionId || null, created_at: now() };
    await this.d.write([{ op: "insert", table: "project_log", row }]);
    return toLog(row);
  }
  /** Recent human UAT feedback/rework across this project's boards (the human→AI channel). */
  async listHumanFeedback(projectId: string, limit = 20, boards?: BoardInfo[]) {
    const known = boards ?? (await Promise.all((await this.listBoards(projectId)).map((b) => this.getBoardInfo(b.id)))).filter((b) => b !== null);
    const cardById = new Map(known.flatMap((b) => b.cards.map((c) => [c.id, { title: c.title, boardId: b.id }] as const)));
    if (!cardById.size) return [];
    // >>> Feedback is what a person SAID about a card: a note they left, or the remarks on a move
    // (sending it back from UAT). Their edits and the cards they created are history, not a
    // message to the AI — counting those made "3 pending" out of someone fixing a typo.
    const moves = (await this.d.find("card_moves", { card_id: [...cardById.keys()], by: "you" })).filter(RowStore.isHumanNote);
    return sortRows(moves, ["created_at", "desc"]).slice(0, limit).map((m): HumanFeedback => {
      const card = cardById.get(m.card_id as string)!;
      return withPerson({ cardId: m.card_id as string, cardTitle: card.title, boardId: card.boardId, kind: m.kind as "move" | "feedback", note: (m.note as string) ?? null, createdAt: m.created_at as string }, m);
    });
  }
  private static isHumanNote(m: Row): boolean {
    return m.by === "you" && (m.kind === "feedback" || m.kind === "move") && typeof m.note === "string" && m.note.trim() !== "";
  }
  async countHumanNotes() { return (await this.d.counter(HUMAN_NOTES)) ?? 0; }
  /**
   * Write a history row with the change it tells of (`ops`), set the time of the card's board, and count
   * the row when a person said something in it. `lane` is the lane the card is in now.
   * >>> WHY the board's time: Home reads no finished cards (currentWork), so an edit of one or a note on it
   * shows in the project's last time only through its board (#card1435).
   * >>> RULE: every new row a person's note is in goes through here. Claude is told of a note when the
   * count has changed (agentBriefing.ts), so the note is counted on both sides of the write. Before it:
   * when counting fails nothing is stored, and the person can try again. After it: a prompt between the
   * two has seen the new count and not the note. `restoreTrash` counts the notes that come back.
   */
  private async writeEvent(ops: RowOp[], event: Row, lane: Row | null): Promise<void> {
    const says = RowStore.isHumanNote(event);
    if (says) await this.d.bump(HUMAN_NOTES);
    const board: RowOp[] = lane ? [{ op: "update", table: "boards", id: lane.board_id as string, patch: { updated_at: event.created_at } }] : [];
    await this.d.write([...ops, ...board, { op: "insert", table: "card_moves", row: event }]);
    if (says) await this.d.bump(HUMAN_NOTES).catch(() => {});
  }

  // ── project SOP ──────────────────────────────────────────────────────────────
  /* `app` scopes to one app of a Frappe bench; omitted/null = the project's own SOP.
     >>> Steps are numbered WITHIN their scope, so each app's list reads #1, #2, … of its own. */
  async listSop(projectId: string, app?: string | null) {
    return sortRows(await this.d.find("project_sop", { project_id: projectId, app_ref: trimOrNull(app) }), ["position", "asc"]).map(toSop);
  }
  async addSopStep(input: { projectId: string; text: string; dirRef?: string | null; skillRef?: string | null; appRef?: string | null }) {
    const a = trimOrNull(input.appRef);
    const row: Row = {
      id: id(), project_id: input.projectId, position: RowStore.nextPos(await this.d.find("project_sop", { project_id: input.projectId, app_ref: a })),
      text: input.text, dir_ref: trimOrNull(input.dirRef), skill_ref: trimOrNull(input.skillRef), app_ref: a, created_at: now(), updated_at: now(),
    };
    await this.d.write([{ op: "insert", table: "project_sop", row }]);
    return toSop(row);
  }
  async getSopStep(sid: string) { const r = await this.d.get("project_sop", sid); return r ? toSop(r) : null; }
  /** Edit a step in place (text / dirRef / skillRef) — a SOP is refined over time. */
  async updateSopStep(sid: string, patch: { text?: string; dirRef?: string | null; skillRef?: string | null }, textWas?: string) {
    const set: Row = { updated_at: now() };
    if (patch.text !== undefined) set.text = patch.text;
    if (patch.dirRef !== undefined) set.dir_ref = trimOrNull(patch.dirRef);
    if (patch.skillRef !== undefined) set.skill_ref = trimOrNull(patch.skillRef);
    const next = await this.patch("project_sop", sid, set, textWas === undefined ? undefined : { text: textWas });
    return next ? toSop(next) : null;
  }
  async deleteSopStep(sid: string, who?: DoneBy) {
    const r = await this.d.get("project_sop", sid);
    if (!r) return this.inBin(sid);
    await this.d.write([
      this.trashOp("sop", sid, `SOP step: ${words(r.text, 80)}`, str(r.project_id), `step ${Number(r.position) + 1}`, { project_sop: [r] }, who),
      { op: "delete", table: "project_sop", id: sid },
    ]);
    return true;
  }

  // ── notes ────────────────────────────────────────────────────────────────────
  async listNotes(projectId: string, app?: string | null) {
    return sortRows(await this.d.find("project_notes", { project_id: projectId, app_ref: trimOrNull(app) }), ["pinned", "desc"], ["updated_at", "desc"]).map(toNote);
  }
  async findNote(nid: string) {
    const r = await this.d.get("project_notes", nid);
    return r ? toNote(r) : null;
  }
  async createNote(input: { id?: string; projectId: string; title: string; content: string; appRef?: string | null; format?: "doc" | "md"; doc?: NoteDoc | null; header?: string | null; footer?: string | null; tags?: string[]; pageNumbers?: boolean; pinned?: boolean }) {
    const ts = now();
    const row: Row = {
      id: input.id ?? id(), project_id: input.projectId, app_ref: trimOrNull(input.appRef), title: input.title, content: input.content,
      format: input.format === "doc" ? "doc" : "md", doc_json: input.doc ? JSON.stringify(input.doc) : null,
      header: input.header ?? null, footer: input.footer ?? null, tags: JSON.stringify(input.tags ?? []), page_numbers: input.pageNumbers ? 1 : 0, pinned: input.pinned ? 1 : 0, created_at: ts, updated_at: ts,
    };
    await this.d.write([{ op: "insert", table: "project_notes", row }]);
    return toNote(row);
  }
  async updateNote(nid: string, patch: { title?: string; content?: string; pinned?: boolean; doc?: NoteDoc | null; header?: string | null; footer?: string | null; tags?: string[]; pageNumbers?: boolean }, base?: string) {
    // >>> `format` is deliberately NOT patchable — it is chosen at creation and locked.
    const set: Row = {};
    if (patch.title !== undefined) set.title = patch.title;
    if (patch.content !== undefined) set.content = patch.content;
    if (patch.pinned !== undefined) set.pinned = patch.pinned ? 1 : 0;
    if (patch.doc !== undefined) set.doc_json = patch.doc ? JSON.stringify(patch.doc) : null;
    if (patch.header !== undefined) set.header = patch.header;
    if (patch.footer !== undefined) set.footer = patch.footer;
    if (patch.tags !== undefined) set.tags = JSON.stringify(patch.tags);
    if (patch.pageNumbers !== undefined) set.page_numbers = patch.pageNumbers ? 1 : 0;
    if (base === undefined) {
      const next = await this.patch("project_notes", nid, { ...set, updated_at: now() });
      return next ? toNote(next) : null;
    }
    const r = await this.d.get("project_notes", nid);
    if (!r) return null;
    // A save whose answer was lost is sent again. What is there already is no conflict.
    if (Object.entries(set).every(([column, value]) => value === (r[column] ?? null))) return toNote(r);
    if (base !== r.updated_at) throw new StaleDoc();
    set.updated_at = now();
    return this.unlessGone("project_notes", nid, async () => {
      await this.d.write([{ op: "update", table: "project_notes", id: nid, patch: set, expectedUpdatedAt: base }]);
      return toNote({ ...r, ...set });
    });
  }
  async deleteNote(nid: string, who?: DoneBy) {
    const r = await this.d.get("project_notes", nid);
    if (!r) return this.inBin(nid);
    await this.d.write([this.trashOp("note", nid, String(r.title || "Note"), str(r.project_id), null, { project_notes: [r] }, who), { op: "delete", table: "project_notes", id: nid }]);
    return true;
  }

  /* ── the BIN ───────────────────────────────────────────────────────────────────
     Deleting SNAPSHOTS the entity's raw rows; restore re-inserts them with their original ids,
     so the thing reappears exactly where it was (same lane + position, same parent). */
  private trashOp(kind: TrashEntry["kind"], entityId: string, label: string, projectId: string | null, origin: string | null, snapshot: Record<string, Row[]>, who: DoneBy = { by: "you" }): RowOp {
    return { op: "insert", table: "trash", row: { id: id(), kind, entity_id: entityId, project_id: projectId, label: short(label, 300), origin, snapshot: JSON.stringify(snapshot), deleted_by: who.by, ...personColumn(who), deleted_at: now() } };
  }
  /**
   * What a file held before another one of its name took its place: in the Bin, as a file of its own (#card1581). The file
   * itself keeps its id, because links, shared folders, the logo and the icons name it.
   * >>> RULE: written together with the new version, which has a storage name of its own. Nothing is stored over a file's bytes.
   */
  private async replacedOp(kind: "asset" | "drive", was: Row, who?: DoneBy): Promise<RowOp> {
    const table = kind === "asset" ? "project_assets" : "drive_nodes", older = { ...was, id: id() };
    return this.trashOp(kind, older.id, String(was.name), str(was.project_id), `${kind === "asset" ? was.folder : await this.placeOf(was)} · replaced by a newer file`, { [table]: [older] }, who);
  }
  /** The folders an item of the Drive is in, for the page of the Bin. Every project has a CLAUDE.md there, and the name alone says nothing. */
  private async placeOf(node: Row): Promise<string> {
    if (!node.parent_id) return "top of the Drive";
    return (await this.drivePath(String(node.parent_id))).map((f) => f.name).join(" / ") || "a deleted folder";
  }
  async listTrash(limit = 200, from: "newest" | "oldest" = "newest") {
    return (await this.d.find("trash", undefined, { orderBy: ["deleted_at", from === "oldest" ? "asc" : "desc"], limit: Math.min(limit, 500), omit: ["snapshot"] })).map(toTrash);
  }
  /*
    >>> ALL OR NOTHING, and never by overwriting. A restore that cannot fully happen — the parent
    was purged, or something newer now occupies a unique slot — is refused BEFORE anything is
    written, with a sentence the person can act on, and the bin entry stays. Nothing here may
    "replace": restoring a binned file over the live file that took its name would destroy newer
    work to undo an older delete.
  */
  async restoreTrash(tid: string, triesLeft = 10): Promise<(TrashEntry & { atTop?: true; as?: string }) | null> {
    const t = await this.d.get("trash", tid);
    // Firestore keeps a large snapshot in parts. An entry without it was deleted while it was read.
    if (typeof t?.snapshot !== "string") return null;
    const snap = JSON.parse(t.snapshot) as Record<string, Row[]>;
    // An entry that is ONLY a removed feature (a binned mind-map) has nowhere to go — say so,
    // and leave it in the bin to be purged, rather than delete it and call that a restore.
    const retired = retiredFeatureOf(snap);
    if (retired) throw new RestoreBlocked(explainRetired(retired, t));
    const tables = restorableTables(snap).filter((table) => table !== "project_items");
    const ops: RowOp[] = [], inDrive = t.kind === "drive" ? snap.drive_nodes?.[0] : undefined, file = RowStore.fileIn(t, snap);
    let atTop: true | undefined, connectedTo: string | undefined;
    // >>> RULE: a restore that was cut off goes on here (#card1655). What it is about is there then, and its entry too. What is
    // missing still comes back, and what is there stays as it is, because somebody may have changed it since. It was called
    // "something newer occupies its place. Remove that first", and that was the restored thing itself.
    // A page of the documentation and a note can get their old id when they are sent again. Such a one is the restored one only
    // while nobody has changed it. Any other one is refused as before, or its older words would leave the Bin and be gone.
    const root = tables[0], was = snap[root]?.find((r) => r[pkOf(root)] === t.entity_id), there = was ? await this.d.get(root, String(t.entity_id)) : null;
    const begun = there != null && (!ID_COMES_AGAIN.has(root) || there.updated_at === was?.updated_at);
    // >>> RULE: never while the deletion still goes on. On Firestore a large one goes in pieces, and what the entry is about goes last,
    // so it looks like a restore that was cut off. The restore then took the entry away and the deletion took the rest: a project
    // of 1,000 cards was gone for good. Only a restore writes `restoring`, and it begins when all of the deletion is done.
    if (begun && !t.restoring && Date.now() - Date.parse(String(t.deleted_at)) < DELETION_MS) {
      // Somebody else can have begun since the entry was read. Asked without the snapshot, which can be 19 MB.
      const [marked] = await this.d.find("trash", { id: [tid] }, { omit: ["snapshot"] });
      if (!marked) return null;
      if (!marked.restoring) throw new RestoreBlocked(explainStillDeleted(t));
    }
    const idsOf = (rows: Row[], pk: string) => rows.map((r) => String(r[pk]));
    // Before #card1581 a file uploaded again under its name had the storage name of the deleted one. This would come back with its bytes.
    if (file?.project_id && (await this.d.find("project_assets", { object_key: str(file.object_key) })).some((r) => r.id !== file.id)) throw new RestoreBlocked(explainOverwritten(t));
    try {
      // The folder was deleted for good, so nothing can bring it back, and this could never leave the Bin.
      if (!begun && inDrive?.parent_id && (await this.folderGone(String(inDrive.parent_id)))) { inDrive.parent_id = null; atTop = true; }
      if (file) file.name = begun ? there.name : await this.freeFileName(file);
      if (begun && inDrive?.parent_id && !there.parent_id) atTop = true;     // the first try put it there, for the reason above
      // >>> WHY: no page shows or changes a slug. A newer project keeps it also after it was renamed, as the refusal asks, and this one could never come back.
      for (const p of snap.projects ?? []) p.slug = await freeName(String(p.slug), async (slugs) => (await this.d.find("projects", { slug: slugs }, { only: ["slug"] })).map((r) => String(r.slug)), "-");
      const inSnap = (table: string, key: unknown) => (snap[table] ?? []).some((r) => r[pkOf(table)] === key);
      // An open page can store something in a project that is in the Bin. That is newer, so it keeps the place (#card1664).
      const newer = async (table: string) => (root === "projects" && UNIQUES[table] && table !== root ? (await this.d.find(table, { project_id: String(t.entity_id) })).filter((r) => !inSnap(table, r[pkOf(table)])) : []);
      const exists = new Map<string, boolean>();
      const present = async (table: string, key: string) => {
        const k = `${table}:${key}`;
        if (!exists.has(k)) exists.set(k, (await this.d.get(table, key)) != null);
        return exists.get(k)!;
      };
      for (const [n, table] of tables.entries()) {
        const pk = pkOf(table), late = await newer(table), back = new Set(begun ? idsOf(await this.d.find(table, { [pk]: idsOf(snap[table], pk) }, { only: [pk] }), pk) : []);
        // An open page can send its note or page again while the project is in the Bin. That one has the id then, and nobody can
        // open or remove it there. So the older one gets another id, unless both say the same.
        if (!begun && n && ID_COMES_AGAIN.has(table)) for (const sent of await this.d.find(table, { [pk]: idsOf(snap[table], pk).filter((rid) => rid.startsWith("new-")) })) {
          const older = snap[table].find((r) => r[pk] === sent[pk])!;
          if (older.title === sent.title && older.content === sent.content) back.add(String(sent[pk])); else older[pk] = id();
        }
        rows: for (const row of snap[table] ?? []) {
          if (back.has(String(row[pk]))) continue;
          // The entity itself (first table) must not already be back; its children carry ids
          // that can only exist if it is.
          if (n === 0 && !begun && (await present(table, String(row[pk])))) throw uniqueErr(table, [pk]);
          for (const [col, parent] of PARENTS[table] ?? []) {
            const key = row[col];
            if (key == null || inSnap(parent, key)) continue;
            if (!(await present(parent, String(key)))) {
              // >>> RULE: a connection to a project that was deleted for good is left out. It leads nowhere, and with it the
              // project that it comes along with could never leave the Bin, until the nightly run deleted that one too.
              if (table === "app_connections" && (await this.projectGone(String(key)))) {
                if (n > 0) continue rows;
                throw new RestoreBlocked(explainLeadsNowhere(t));
              }
              if (parent === "projects") connectedTo = String(key);
              throw new Error(`FOREIGN KEY constraint failed: ${table}.${col}`);
            }
            // What the entity itself comes back to is written along, before it, for the reason `laneStays` gives.
            if (n === 0) ops.push({ op: "update", table: parent, id: String(key), patch: { [pkOf(parent)]: key } });
          }
          const owned = (PARENTS[table] ?? []).some(([col, parent]) => inSnap(parent, row[col]));
          if (!owned) await this.assertFree(table, row);
          if (late.some((r) => UNIQUES[table].some((cols) => cols.every((c) => (r[c] ?? null) === (row[c] ?? null))))) {
            // An icon, a folder or a command sheet has one place, and a save replaces what is there. A file is kept under the next free name.
            if (table !== "project_assets") continue;
            const beside = [...late, ...snap[table]].filter((r) => r.folder === row.folder && (r.app_ref ?? null) === (row.app_ref ?? null)).map((r) => r.name);
            row.name = await freeName(String(row.name), async (names) => names.filter((name) => beside.includes(name)), "-");
          }
          ops.push({ op: "insert", table, row: withoutRetiredColumns(table, row) });
        }
      }
      ops.push(...(await this.restoredItemOps(snap)));
      // >>> RULE: the entry itself is written first. When it is gone by now, somebody is deleting it for
      // good, and what comes back would lose its files, its prompt and its guests (#card1563).
      await this.d.write([{ op: "update", table: "trash", id: tid, patch: { restoring: now() }, expectedUpdatedAt: null }, ...ops]);
    } catch (e) {
      if (isRestoreBlocked(e)) throw e;
      // Somebody else restores the same entry at this moment. What they did not bring back by the next look comes back then.
      // An entry without a `root` holds a task from before tasks were cards, and `itemCardOps` leaves out the card that is there.
      if (isTaken(e) && triesLeft && (!root || (was && (begun || (!there && (await this.d.get(root, String(t.entity_id)))))))) {
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 300));
        return this.restoreTrash(tid, triesLeft - 1);
      }
      // A row was gone when the restore was stored. If the entry is still here, it was the one that this belongs to.
      const alone = (isMissingRow(e) || isStaleDoc(e)) && (await this.d.get("trash", tid));
      const own = t.project_id != null && !(await this.getProjectInfo(String(t.project_id))), first = own ? String(t.project_id) : connectedTo;
      // By its name: the Bin can hold several projects.
      const [project] = first ? await this.d.find("trash", { entity_id: first }, { limit: 1, omit: ["snapshot"] }) : [];
      throw new RestoreBlocked(explainRestoreFailure(alone ? new Error("FOREIGN KEY constraint failed") : e, t, project && { name: String(project.label), own }));
    }
    // >>> RULE: the entry stays when the thing was deleted again while it came back in pieces. Of 1,000 cards, the 600 that were
    // stored after that deletion were on no board and in no entry. With the newer entry they are on their board again.
    if (was && !(await this.d.find(root, { [pkOf(root)]: [String(t.entity_id)] }, { only: [pkOf(root)] })).length) throw new RestoreBlocked(explainDeletedAgain(t));
    // Everything is back. An entry that stayed could not take any of it along (`forgetProject`, `unreferenced`).
    await this.d.write([{ op: "delete", table: "trash", id: tid }]);
    await this.rejoinGroups(begun && root === "projects" ? [there] : snap.projects ?? []);
    // Last, and never an error: everything is back, and a second try would find no bin entry.
    if ((snap.card_moves ?? []).some(RowStore.isHumanNote)) await this.d.bump(HUMAN_NOTES).catch(() => {});
    return { ...toTrash(t), atTop, as: file && file.name !== t.label ? String(file.name) : undefined };
  }
  /** Is this folder of the Drive neither there nor in the Bin, alone or inside another one? */
  private async folderGone(fid: string): Promise<boolean> {
    if (await this.d.get("drive_nodes", fid) || (await this.d.find("trash", { entity_id: fid }, { limit: 1, omit: ["snapshot"] })).length) return false;
    // Not in an entry of its own. It can be inside another folder's, and only the words of the entries say so.
    return !(await this.d.find("trash", { kind: "drive" })).some((t) => (JSON.parse(String(t.snapshot)) as Record<string, Row[]>).drive_nodes?.some((r) => r.id === fid));
  }
  /** The one asset or Drive file that this entry is about. A folder, and a project with its assets, have none. */
  private static fileIn(entry: Row, snap: Record<string, Row[]>): Row | undefined {
    const rows = entry.kind === "asset" ? snap.project_assets : entry.kind === "drive" ? snap.drive_nodes : undefined;
    return rows?.length === 1 && (entry.kind === "asset" || rows[0].kind === "file") ? rows[0] : undefined;
  }
  /** Which files of this name, or of one of these names, are where `file` is: in its folder of the Drive, or in its folder of the project. */
  private filesNamed(file: Row, name: string | string[]): Promise<Row[]> {
    return "folder" in file ? this.d.find("project_assets", { project_id: str(file.project_id), folder: str(file.folder), app_ref: trimOrNull(str(file.app_ref)), name })
      : this.d.find("drive_nodes", { parent_id: str(file.parent_id), kind: "file", name });
  }
  /** The name of `file` where it is or comes back to: its own, or the next free one, "plan 2.md". An asset's name has no spaces. */
  private freeFileName(file: Row): Promise<string> {
    return freeName(String(file.name), async (names) => (await this.filesNamed(file, names)).map((r) => String(r.name)), "folder" in file ? "-" : " ");
  }
  /** A bin entry from before tasks & issues were folded into the board comes back as CARDS. */
  private async restoredItemOps(snap: Record<string, Row[]>): Promise<RowOp[]> {
    const ops: RowOp[] = [];
    const byProject = new Map<string, Row[]>();
    for (const it of snap.project_items ?? []) byProject.set(it.project_id as string, [...(byProject.get(it.project_id as string) ?? []), it]);
    for (const [projectId, items] of byProject) {
      // The lanes may be in this very snapshot (a whole project) or already live (a single item).
      const snapBoard = sortRows((snap.boards ?? []).filter((b) => b.project_id === projectId), ["created_at", "asc"])[0];
      const snapLanes = snapBoard ? sortRows((snap.board_columns ?? []).filter((c) => c.board_id === snapBoard.id), ["position", "asc"]) : [];
      if (snapLanes.length) {
        ops.push(...(await this.itemCardOps(items, snapLanes, (snap.cards ?? []).filter((c) => snapLanes.some((l) => l.id === c.column_id)))));
        continue;
      }
      const project = (snap.projects ?? []).find((p) => p.id === projectId) ?? (await this.d.get("projects", projectId));
      if (!project) throw new Error("FOREIGN KEY constraint failed: project_items.project_id");
      const found = await this.lanesForItems(projectId, String(project.name ?? "Project"));
      ops.push(...found.ops, ...(await this.itemCardOps(items, found.lanes, await this.d.find("cards", { column_id: found.lanes.map((l) => l.id as string) }))));
    }
    return ops;
  }
  /** A restored project rejoins its group — or forgets it, if the group is gone. */
  private async rejoinGroups(projects: Row[]) {
    for (const p of projects) {
      if (!p.group_id) continue;
      if (await this.d.get("project_groups", p.group_id as string)) {
        const has = await this.d.find("project_group_members", { group_id: p.group_id as string, project_id: p.id as string }, { limit: 1 });
        if (!has.length) await this.d.write([{ op: "insert", table: "project_group_members", row: { id: id(), group_id: p.group_id, project_id: p.id, role: p.group_role ?? null, app_ref: p.group_app_ref ?? null, created_at: now() } }]);
      } else {
        await this.d.write([{ op: "update", table: "projects", id: p.id as string, patch: { group_id: null, group_role: null, group_app_ref: null } }]);
      }
    }
  }
  /** Object-store keys held by the rows of a snapshot (asset rows, drive files, documentation pictures) — deleted only on purge. */
  private static keysIn(rows: Row[]): string[] {
    return rows.map((r) => (r.object_key as string) || (r.image_hash ? imageKey(String(r.project_id), String(r.image_hash)) : "")).filter(Boolean);
  }
  /** Every row a snapshot holds. None when it is broken. */
  private static rowsIn(snapshotJson: unknown): Row[] {
    try { return Object.values(JSON.parse(String(snapshotJson)) as Record<string, Row[]>).flat().filter(Boolean); } catch { return []; }
  }
  /*
    >>> A key may be SHARED with something still alive. Until 27 Dec 2026 an asset's key was made of its
    folder + name, so a file uploaded again under its name had the very key a binned entry still
    remembers, and purging that entry would delete the LIVE file's bytes. A restore that broke off
    leaves its entry beside what came back. Anything another row — or another bin entry — still
    points at is therefore never handed back for deletion.
    The picture of a documentation page is named by its hash, so two pages can share one file.
    >>> WHY only some entries are read: `assets/<project>/…` can be named only by its own project. A Drive file is named by an
    entry of its own or of a folder above it, and `nodes` are the ids of all of them. Reading the whole bin made the removal
    of one file cost a read for every entry in it (#card1563). Who does not know the ids leaves `nodes` out.
    >>> RULE: every row is looked for before the bin is read. What is deleted in between has gone into it.
  */
  async unreferenced(keys: string[], nodes?: string[]): Promise<string[]> {
    const free: Array<{ key: string; where: RowWhere[]; named: string }> = [];
    for (const key of new Set(keys)) {
      const [, folder, pid, name] = /^(assets|documentation)\/([^/]+)\/(.+)$/.exec(key) ?? [], picture = folder === "documentation";
      const shown = picture ? this.d.find("project_docs", { project_id: pid, image_hash: name }, { limit: 1, only: ["id"] })
        : this.d.find(folder ? "project_assets" : "drive_nodes", { object_key: key }, { limit: 1 });
      if ((await shown).length) continue;
      const where: RowWhere[] = folder ? [{ project_id: pid, kind: picture ? "doc" : "asset" }, { entity_id: pid }] : [nodes ? { entity_id: nodes } : { kind: "drive" }];
      free.push({ key, where, named: JSON.stringify(picture ? name : key) });
    }
    const binned = new Map<string, Promise<string[]>>();
    const inBin = (where: RowWhere) => {
      const at = JSON.stringify(where);
      if (!binned.has(at)) binned.set(at, this.d.find("trash", where).then((rows) => rows.map((t) => String(t.snapshot ?? ""))));
      return binned.get(at)!;
    };
    const out: string[] = [];
    for (const { key, where, named } of free) if (!(await Promise.all(where.map(inBin))).flat().some((s) => s.includes(named))) out.push(key);
    return out;
  }
  /**
   * Those entries of the Bin whose thing is there. The thing itself goes with the last piece of a deletion and comes with the first
   * one of a restore, which leaves its mark in the entry then. So one that is there is half way.
   */
  private async thingThere(entries: Row[]): Promise<Row[]> {
    const open = entries.filter((t) => IN_PIECES[String(t.kind)]);
    const there = await Promise.all([...new Set(open.map((t) => String(t.kind)))].map(async (kind) =>
      (await this.d.find(IN_PIECES[kind], { id: open.filter((t) => t.kind === kind).map((t) => String(t.entity_id)) }, { only: ["id"] })).map((r) => `${kind} ${r.id}`)));
    return open.filter((t) => there.flat().includes(`${t.kind} ${t.entity_id}`));
  }
  /** Why such an entry stays, and what to do with it. */
  private static halfWay(t: Row): string {
    return (t.restoring ? explainHalfBack : Date.now() - Date.parse(String(t.deleted_at)) < DELETION_MS ? explainStillDeleted : explainHalfGone)(t);
  }
  /**
   * Delete these entries, then say what is left to do. A project's own files are not looked up one by one: they go by folder.
   * >>> RULE: never an entry whose thing is still being deleted (#card1664). Its files were left out then, because a row still named
   * them, and a project still counted as there. After the last piece nothing knew of them any more, and they stayed for ever.
   * >>> RULE: nor one whose thing is there in part, because its restore or its deletion was cut off. It alone holds the rest: 508 of
   * 900 cards were gone for good.
   */
  private async purge(all: Row[], before?: (all: Purged) => Promise<void>): Promise<Purged> {
    const young = (t: Row) => Date.now() - Date.parse(String(t.restoring || t.deleted_at)) < HALF_WAY_MS;
    const keysOf = new Map<Row, string[]>(), several: Row[] = [];
    for (const t of all) {
      const rows = RowStore.rowsIn(t.snapshot), keys = RowStore.keysIn(rows);
      keysOf.set(t, keys);
      // Each look costs a read. One row goes and comes whole, and an old entry without a file goes in any case.
      if (rows.length !== 1 && (keys.length || young(t))) several.push(t);
    }
    const there = await this.thingThere(several), busy = there.filter(young), entries = all.filter((t) => !busy.includes(t));
    if (busy.length && !entries.length) throw new RestoreBlocked(RowStore.halfWay(busy[0]));
    const own = entries.filter((t) => t.kind === "project"), others = entries.filter((t) => t.kind !== "project");
    const projects = own.map((t) => String(t.entity_id));
    const elsewhere = own.flatMap((t) => keysOf.get(t)!.filter((k) => !k.startsWith(`assets/${t.entity_id}/`) && !k.startsWith(imageKey(String(t.entity_id), ""))));
    const files = [...others.flatMap((t) => keysOf.get(t)!), ...elsewhere];
    await before?.({ keys: files, projects });
    // Delete FIRST, then ask what is still referenced.
    await this.d.write(this.del("trash", entries));
    // >>> RULE: the files of a thing that came back meanwhile wait for the night (`later`). Its restore began after `there` was asked,
    // and rows that are still to come name them: of 900 files, 502 lost their bytes. Without the entry no other restore can begin.
    const back = new Set((await this.thingThere(several.filter((t) => !there.includes(t) && keysOf.get(t)!.length))).flatMap((t) => keysOf.get(t)!));
    const keys = await this.unreferenced(files.filter((k) => !back.has(k)), await this.withFoldersAbove(others.flatMap((t) => (t.kind === "drive" ? RowStore.rowsIn(t.snapshot) : []))));
    return { keys, projects, ...(busy.length && { left: busy.length }), ...(back.size && { later: true as const }) };
  }
  /** The ids of these files and folders of the Drive, and of every folder above them. One read for each folder that is not among them. */
  private async withFoldersAbove(rows: Row[]): Promise<string[]> {
    const ids = new Set(rows.map((r) => String(r.id))), above = new Set(rows.map((r) => r.parent_id).filter((p) => p != null && !ids.has(String(p))).map(String));
    for (const folder of above) {                        // it comes by what is added on the way as well
      const next = (await this.d.get("drive_nodes", folder))?.parent_id;
      if (next != null) above.add(String(next));
    }
    return [...ids, ...above];
  }
  async purgeTrash(ids: string | string[], before?: (all: Purged) => Promise<void>): Promise<Purged> {
    const entries = (await Promise.all([ids].flat().map((tid) => this.d.get("trash", tid)))).filter((t) => t !== null);
    return entries.length ? this.purge(entries, before) : { keys: [], projects: [], none: true };
  }
  async emptyTrash(before?: (all: Purged) => Promise<void>) { return this.purge(await this.d.find("trash"), before); }
  /** One row for a project that is there, which nearly every caller asks about. */
  async projectGone(pid: string) {
    return !(await this.getProjectInfo(pid)) && !(await this.inBin(pid));
  }
  private async inBin(what: string) { return (await this.d.find("trash", { entity_id: what }, { limit: 1, omit: ["snapshot"] })).length > 0; }
  async forgetProject(pid: string) {
    if (!(await this.projectGone(pid))) return false;
    // `project_items` holds the tasks from before they became cards; the deletion never took them along.
    // The other tables can hold what an open page saved after the deletion, a new board for example, and the Bin what it
    // deleted again: without the project nothing can be restored from such an entry.
    const boards = await this.d.find("boards", { project_id: pid }, { only: ["id"] });
    const { cols, cards, moves } = await this.boardContents(boards.map((b) => b.id as string));
    const rows = [
      this.del("card_moves", moves), this.del("cards", cards), this.del("board_columns", cols), this.del("boards", boards),
      ...(await Promise.all([...PROJECT_OWNED, "project_items", "project_group_members", "app_connections", "trash"].map(async (t) => this.del(t, await this.d.find(t, { project_id: pid }, { only: ["id"] }))))),
      this.del("app_connections", await this.d.find("app_connections", { connected_id: pid }, { only: ["id"] })),
    ];
    if (rows.some((ops) => ops.length)) await this.d.write(rows.flat());
    return true;
  }

  /*
    ── app-wise connections (a Frappe bench only) ────────────────────────────────────────────────
    One row is a directed statement — "app X of this bench works with project Y" — and it is READ
    from BOTH ends. Storing the mirror image as a second row would only create two records that can
    disagree; reading from the other side costs nothing and can never drift.
  */
  async listAppConnections(projectId: string, app?: string | null) {
    const a = trimOrNull(app);
    const owned = await this.d.find("app_connections", a ? { project_id: projectId, app_ref: a } : { project_id: projectId });
    /*
      Who points AT us. When an APP is in scope, "at us" means at THAT app (connected_app) or at the
      project as a whole (connected_app = ''). Without this the filter leaked: every app of a bench
      saw every other app's connections, because a same-bench row has project_id = connected_id.
    */
    const inbound = (await this.d.find("app_connections", { connected_id: projectId }))
      .filter((r) => !a || r.connected_app === a || (r.connected_app ?? "") === "");
    // >>> DEDUPE BY ROW ID: a link between two apps of the SAME bench satisfies both queries.
    const rows = [...new Map([...owned, ...inbound].map((r) => [r.id as string, r])).values()];
    const farIds = [...new Set(rows.map((r) => (r.project_id !== projectId ? r.project_id : r.connected_id) as string))];
    const far = new Map((farIds.length ? await this.d.find("projects", { id: farIds }, { omit: PROJECT_HEAVY }) : []).map((p) => [p.id as string, p]));
    return rows
      .map((r): AppConnectionView | null => {
        // Two apps of one bench: for the second one, the first is the far end. It was told that it is connected to itself (#card1718).
        const inboundRow = r.project_id !== projectId || (!!a && r.app_ref !== a), c = toAppConnection(r, inboundRow);
        const other = far.get(inboundRow ? c.projectId : c.connectedId);
        if (!other) return null;                    // the far end is gone — the connection means nothing
        // The folder to actually OPEN — resolved exactly as lib/connections.ts does it, so the
        // screen and the AI's briefing never quote two different paths for the same connection.
        const farApp = inboundRow ? c.appRef : c.connectedApp;
        const farBench = (other.bench_path as string) || (hasFramework(other.framework as string, "frappe") ? (other.root_path as string) : null);
        const view: AppConnectionView = {
          ...c, inbound: inboundRow,
          otherName: (other.name as string) ?? "(unknown)", otherRef: (other.ref as string) ?? "",
          otherFramework: (other.framework as string) ?? null,
          otherRootPath: farApp && farBench ? `${withoutEndSlashes(String(farBench))}/apps/${farApp}` : ((other.root_path as string) ?? null),
        };
        if (inboundRow) { view.ownerName = view.otherName; view.ownerRef = view.otherRef; }
        return view;
      })
      .filter((v): v is AppConnectionView => v !== null)
      // Two apps of one bench have one name here. PostgreSQL moved a link that was changed to the end, and with it a line of Claude's brief.
      .sort((x, y) => Number(x.inbound) - Number(y.inbound) || x.otherName.localeCompare(y.otherName) || compareCells(x.appRef, y.appRef) || compareCells(x.id, y.id));
  }
  /** `role`: what the connected project is to the app. `appRole`: what the app is to that project. */
  async addAppConnection(input: { projectId: string; appRef: string; connectedId: string; connectedApp?: string | null; role?: string | null; appRole?: string | null; note?: string | null }) {
    const ts = now();
    // >>> '' not NULL for "the whole project": two NULLs never collide, so NULL would let the
    // same connection be added twice.
    const row: Row = { id: id(), project_id: input.projectId, app_ref: input.appRef, connected_id: input.connectedId, connected_app: input.connectedApp || "", role: input.role ?? null, app_role: input.appRole ?? null, note: input.note ?? null, created_at: ts, updated_at: ts };
    await this.assertFree("app_connections", row);
    await this.d.write([{ op: "insert", table: "app_connections", row }]);
    return toAppConnection(row);
  }
  /** `inbound`: the words come from the page of the connected project, so the role is the one of the app. */
  async updateAppConnection(cid: string, patch: { role?: string | null; note?: string | null }, was?: { role?: string; note?: string }, inbound = false) {
    const cur = await this.d.get("app_connections", cid), mine = inbound ? "app_role" : "role", one = cur?.app_role === undefined;
    const set: Row = { updated_at: now() }, saw: Row = {};
    // Until now both pages showed one role. The other page keeps it.
    if (patch.role !== undefined) Object.assign(set, one && { app_role: cur?.role ?? null }, { [mine]: patch.role });
    if (patch.note !== undefined) set.note = patch.note;
    if (was?.role !== undefined) saw[one ? "role" : mine] = was.role;
    if (was?.note !== undefined) saw.note = was.note;
    const next = await this.patch("app_connections", cid, set, saw);
    return next ? toAppConnection(next, inbound) : null;
  }
  async deleteAppConnection(cid: string, who?: DoneBy): Promise<boolean> {
    const r = await this.d.get("app_connections", cid);
    if (!r) return this.inBin(cid);
    const far = await this.d.get("projects", r.connected_id as string);
    await this.d.write([
      this.trashOp("connection", cid, `${r.app_ref} → ${(far?.name as string) ?? "a project"}`, str(r.project_id), str(r.role), { app_connections: [r] }, who),
      { op: "delete", table: "app_connections", id: cid },
    ]);
    return true;
  }
  // ── asset folders ────────────────────────────────────────────────────────────
  async listFolders(projectId: string) { return sortRows(await this.d.find("project_folders", { project_id: projectId }), ["path", "asc"]).map(toFolder); }
  async createFolder(input: { projectId: string; path: string }): Promise<AssetFolder> {
    const have = (await this.d.find("project_folders", { project_id: input.projectId, path: input.path }, { limit: 1 }))[0];
    if (have) return toFolder(have);
    const row: Row = { id: id(), project_id: input.projectId, path: input.path, created_at: now() };
    await this.d.write([{ op: "insert", table: "project_folders", row }]);
    return toFolder(row);
  }
  async deleteFolder(fid: string): Promise<"deleted" | "stays" | "none"> {
    // >>> RESTRICTION: system default folders (assets/icons/live-codebase) are permanent — never
    // delete one, even if asked. Its assets are left intact.
    const r = await this.d.get("project_folders", fid);
    if (!r) return "none";
    if (isDefaultFolder(r.path as string)) return "stays";
    await this.d.write([{ op: "delete", table: "project_folders", id: fid }]);
    return "deleted";
  }

  // ── assets ───────────────────────────────────────────────────────────────────
  async listAssets(projectId: string, folder?: string, app?: string | null) {
    // App-scoped like docs/memory: a given app's assets when `app` is set, else the bench's own.
    const where = { project_id: projectId, app_ref: trimOrNull(app), ...(folder ? { folder } : {}) };
    return sortRows(await this.d.find("project_assets", where), ["created_at", "desc"]).map(toAsset);
  }
  async listAllAssets() {
    return sortRows((await this.d.find("project_assets")).filter((r) => r.app_ref == null), ["created_at", "desc"]).map(toAsset);
  }
  async getAsset(aid: string) { const r = await this.d.get("project_assets", aid); return r ? toAsset(r) : null; }
  async getAssetAt(projectId: string, folder: string, name: string, app?: string | null) {
    const [r] = await this.filesNamed({ project_id: projectId, folder, app_ref: app }, name);
    return r ? toAsset(r) : null;
  }
  freeAssetName(projectId: string, folder: string, name: string, app?: string | null) { return this.freeFileName({ project_id: projectId, folder, app_ref: app, name }); }
  /**
   * >>> WHY id-stable: re-uploading a file (a new logo) must KEEP the same asset id so every
   * reference to it (project.logoAssetId, icon configs) stays valid. So this upserts on
   * (project, folder, name, app): update the existing row's bytes, or insert a fresh one.
   */
  async upsertAsset(input: { projectId: string; folder: string; name: string; key: string; contentType: string; size: number; appRef?: string | null } & Partial<DoneBy>) {
    const row = { project_id: input.projectId, folder: input.folder, name: input.name, app_ref: trimOrNull(input.appRef), object_key: input.key, content_type: input.contentType, size: input.size };
    const { row: saved, replaced } = await this.putFile("asset", row, { tags: "[]" }, { by: input.by ?? "you", personId: input.personId });
    return { ...toAsset(saved), replaced };
  }
  /**
   * A file under its name: a new one, or a new version of the one that is there, which goes into the Bin as it was. `row` names
   * the bytes, which are stored already. `more`: what only a new file gets.
   */
  private async putFile(kind: "asset" | "drive", row: Row, more: Row, who: DoneBy, tries = 5): Promise<{ row: Row; replaced: boolean }> {
    const table = kind === "asset" ? "project_assets" : "drive_nodes", ts = now();
    const place = kind === "drive" ? await this.folderStays(str(row.parent_id)) : [], [there] = await this.filesNamed(row, String(row.name));
    const next: Row = there ? { ...there, ...row, updated_at: ts } : { id: id(), ...more, ...row, created_at: ts, updated_at: ts };
    const { object_key, content_type, size } = row;
    try {
      await this.d.write([...place, ...(there
        ? [await this.replacedOp(kind, there, who), { op: "update" as const, table, id: String(there.id), patch: { object_key, content_type, size, updated_at: ts }, expectedUpdatedAt: str(there.updated_at) }]
        : [{ op: "insert" as const, table, row: next }])]);
    } catch (e) {
      const taken = /UNIQUE constraint failed/.test(String(e));
      if (!taken && !isStaleDoc(e) && !isMissingRow(e)) throw e;
      // The answer to a write can get lost. It is sent again then, and refused because it is stored. >>> RULE: without this look,
      // the next try would put the new version itself into the Bin.
      const [stored] = await this.filesNamed(row, String(row.name));
      if (stored?.object_key === object_key) return { row: stored, replaced: !!there };
      // The file, or its folder, is replaced, renamed, moved or deleted in this moment. What is there now decides.
      if (!taken && tries > 1) return this.putFile(kind, row, more, who, tries - 1);
      throw e;
    }
    return { row: next, replaced: !!there };
  }
  async updateAsset(aid: string, patch: { tags?: string[] }, tagsWas?: string[]) {
    const set: Row = { updated_at: now() };
    if (patch.tags !== undefined) set.tags = JSON.stringify(patch.tags);
    const next = await this.patch("project_assets", aid, set, tagsWas && { tags: JSON.stringify(tagsWas) });
    return next ? toAsset(next) : null;
  }
  async moveAsset(aid: string, toFolderPath: string, seen: Asset) {
    const set = { folder: toFolderPath, updated_at: now() };
    return this.unlessGone("project_assets", aid, async () => {
      await this.d.write([{ op: "update", table: "project_assets", id: aid, patch: set, expectedUpdatedAt: seen.updatedAt }]);
      return { ...seen, folder: toFolderPath, updatedAt: set.updated_at };
    });
  }
  async deleteAsset(aid: string, who?: DoneBy, tries = 5): Promise<boolean> {
    // >>> The OBJECT BYTES are deliberately NOT removed here — they stay until the bin entry is
    // purged, so a restored asset still resolves to its file.
    const r = await this.d.get("project_assets", aid);
    if (!r) return this.inBin(aid);
    try {
      await this.d.write([this.trashOp("asset", aid, String(r.name || "Asset"), str(r.project_id), `${r.folder}${r.app_ref ? ` · ${r.app_ref}` : ""}`, { project_assets: [r] }, who), RowStore.delAsRead("project_assets", r)]);
    } catch (e) {
      if (isStaleDoc(e) && tries > 1) return this.deleteAsset(aid, who, tries - 1);
      throw e;
    }
    return true;
  }
  /**
   * Delete a row as it was read, and refuse if it was changed. >>> RULE: a new version of a file can come in this moment, and it has
   * a storage name of its own. The entry in the Bin would name the older one, and nothing the newer.
   */
  private static delAsRead(table: string, r: Row): RowOp { return { op: "delete", table, id: String(r.id), expectedUpdatedAt: str(r.updated_at) ?? undefined }; }
  async setProjectLogo(projectId: string, assetId: string | null) {
    const next = await this.patch("projects", projectId, { logo_asset_id: assetId });
    return next ? toProject(next) : null;
  }
  async setProjectPalette(projectId: string, palette: PaletteColor[], was?: PaletteColor[]) {
    const next = await this.patch("projects", projectId, { palette_json: JSON.stringify(palette), updated_at: now() }, was && { palette_json: JSON.stringify(was) });
    return next ? toProject(next) : null;
  }

  // ── icon configs ─────────────────────────────────────────────────────────────
  async listIconConfig(projectId: string) { return sortRows(await this.d.find("project_icons", { project_id: projectId }), ["scope", "asc"], ["key", "asc"]).map(toIcon); }
  async setIconConfig(input: { projectId: string; scope: IconConfig["scope"]; key: string; assetId: string }) {
    const have = (await this.d.find("project_icons", { project_id: input.projectId, scope: input.scope, key: input.key }, { limit: 1 }))[0];
    if (have) {
      await this.d.write([{ op: "update", table: "project_icons", id: have.id as string, patch: { asset_id: input.assetId } }]);
      return toIcon({ ...have, asset_id: input.assetId });
    }
    const row: Row = { id: id(), project_id: input.projectId, scope: input.scope, key: input.key, asset_id: input.assetId };
    await this.d.write([{ op: "insert", table: "project_icons", row }]);
    return toIcon(row);
  }
  async deleteIconConfig(iid: string) {
    if (!(await this.d.get("project_icons", iid))) return false;
    await this.d.write([{ op: "delete", table: "project_icons", id: iid }]);
    return true;
  }

  /*
    ── the marks a person put on a Claude session (the transcript itself is read-only) ──
    >>> A row lives while ANY mark is set. Clearing the last one deletes it, so an untouched
    session leaves no trace — `mark()` is the single place that rule is enforced.
    >>> WHY a write counts only while the row is the one that was read, and a new row has the session's id: a name and a
    star can be set in the same moment. The first two became two rows, of which one hid the other, two cleared at once
    left an empty row, and a star was lost with the name that was cleared (#card1566).
  */
  async listClaudeSessionMarks(ids?: string[]) { return sortRows(await this.d.find("claude_session_names", ids && { session_id: ids }), ["updated_at", "desc"]).map(toSessionMark); }
  private async mark(sid: string, patch: { name?: string | null; starred?: boolean }, tries = 5): Promise<ClaudeSessionMark | null> {
    const table = "claude_session_names", cur = (await this.d.find(table, { session_id: sid }, { limit: 1 }))[0];
    const name = patch.name !== undefined ? (patch.name?.trim() || "") : ((cur?.name as string) ?? "");
    const starred = patch.starred !== undefined ? patch.starred : !!Number(cur?.starred ?? 0);
    const row: Row = { id: cur?.id ?? sid, session_id: sid, name, starred: starred ? 1 : 0, updated_at: now() };
    const was = { table, id: String(row.id), expectedUpdatedAt: str(cur?.updated_at) ?? undefined };
    try {
      if (name || starred) await this.d.write([cur ? { op: "update", ...was, patch: row } : { op: "insert", table, row }]);
      else if (cur) await this.d.write([{ op: "delete", ...was }]);
    } catch (e) {
      if (tries > 1 && (isStaleDoc(e) || isMissingRow(e) || /UNIQUE constraint failed/.test(String(e)))) return this.mark(sid, patch, tries - 1);
      throw e;
    }
    return name || starred ? toSessionMark(row) : null;
  }
  async setClaudeSessionName(sid: string, name: string | null) { return this.mark(sid, { name }); }
  async setClaudeSessionStar(sid: string, starred: boolean) { return this.mark(sid, { starred }); }

  // ── per-library cheatsheets ──────────────────────────────────────────────────
  async listCheatsheets(projectId: string) { return sortRows(await this.d.find("project_cheatsheets", { project_id: projectId }), ["library", "asc"]).map(toCheatsheet); }
  async getCheatsheet(projectId: string, library: string) {
    const r = (await this.d.find("project_cheatsheets", { project_id: projectId, library }, { limit: 1 }))[0];
    return r ? toCheatsheet(r) : null;
  }
  async setCheatsheet(input: { projectId: string; library: string; content: string; version?: string | null }): Promise<Cheatsheet> {
    const have = (await this.d.find("project_cheatsheets", { project_id: input.projectId, library: input.library }, { limit: 1 }))[0];
    const set = { content: input.content, version: trimOrNull(input.version), updated_at: now() };
    if (have) {
      await this.d.write([{ op: "update", table: "project_cheatsheets", id: have.id as string, patch: set }]);
      return toCheatsheet({ ...have, ...set });
    }
    const row: Row = { id: id(), project_id: input.projectId, library: input.library, ...set };
    await this.d.write([{ op: "insert", table: "project_cheatsheets", row }]);
    return toCheatsheet(row);
  }
  async deleteCheatsheet(cid: string) {
    if (!(await this.d.get("project_cheatsheets", cid))) return false;
    await this.d.write([{ op: "delete", table: "project_cheatsheets", id: cid }]);
    return true;
  }

  // ── authored documentation ───────────────────────────────────────────────────
  private static docOrder(rows: Row[], kind?: "dev" | "user"): Row[] {
    return kind ? sortRows(rows, ["title", "asc"]) : sortRows(rows, ["kind", "asc"], ["title", "asc"]);
  }
  async listDocs(projectId: string, kind?: "dev" | "user", app?: string | null) {
    const rows = await this.d.find("project_docs", { project_id: projectId, app_ref: trimOrNull(app), ...(kind ? { kind } : {}) });
    return RowStore.docOrder(rows, kind).map(toDoc);
  }
  /** ALL pages of the project without their text: that is the list the driver keeps (FindOpts.keep). */
  private allDocRows(projectId: string) { return this.d.find("project_docs", { project_id: [projectId] }, { only: DOC_INFO, keep: true }); }
  /** The rows of a list without text, picked from all of them. */
  private async docRows(projectId: string, kind?: "dev" | "user", app?: string | null): Promise<Row[]> {
    return (await this.allDocRows(projectId)).filter((r) => rowMatches(r, { app_ref: trimOrNull(app), ...(kind ? { kind } : {}) }));
  }
  async listDocInfo(projectId: string, kind?: "dev" | "user", app?: string | null) {
    return RowStore.docOrder(await this.docRows(projectId, kind, app), kind).map(toDocInfo);
  }
  async listDocHashes(projectId: string): Promise<DocHash[]> {
    return RowStore.docOrder(await this.withHashes(await this.docRows(projectId))).map((r) => ({ ...toDocInfo(r), hash: docHash(r)! }));
  }
  /** Pages that are being read for a missing fingerprint, by id and version, each with the batch it is in. */
  private readonly hashing = new Map<string, Promise<Map<unknown, Row>>>();
  /**
   * These pages, each with a fingerprint. The text of a page is read only when it has none, and once: people who
   * look at the same moment share the reading. A page that is gone by then is left out.
   */
  private async withHashes(rows: Row[]): Promise<Row[]> {
    const version = (r: Row) => `${r.id} ${r.updated_at}`;
    const bare = rows.filter((r) => !docHash(r) && !this.hashing.has(version(r)));
    let batch = Promise.resolve(new Map<unknown, Row>());
    for (let i = 0; i < bare.length; i += HASH_BATCH) {
      const some = bare.slice(i, i + HASH_BATCH);
      batch = batch.then(() => this.hashTexts(some.map((r) => r.id as string)));
      for (const r of some) this.hashing.set(version(r), batch);
    }
    const forget = () => { for (const r of bare) this.hashing.delete(version(r)); };
    batch.then(forget, forget);
    const found = await Promise.all(rows.map(async (r) => (docHash(r) ? r : (await this.hashing.get(version(r)))!.get(r.id))));
    return found.filter((r) => r !== undefined);
  }
  /**
   * Read these pages as they are now, and store the fingerprints they lack.
   * >>> RULE: the write leaves `updated_at` alone, because a sync compares it, and it names no version it expects.
   * When a page is saved at the same moment, this pair lands on a newer text. Its time then differs, so it does not
   * count, and the page is read once more. With a condition, one such page would refuse the whole batch.
   */
  private async hashTexts(ids: string[]): Promise<Map<unknown, Row>> {
    const found = new Map<unknown, Row>(), missing: RowOp[] = [];
    for (const { content, ...r } of await this.d.find("project_docs", { id: ids })) {
      const made = docHash(r) ? {} : textHash(content, r.updated_at);
      if (!docHash(r)) missing.push({ op: "update", table: "project_docs", id: r.id as string, patch: made });
      found.set(r.id, { ...r, ...made });
    }
    // The answer is right without it, so a write that fails costs one more reading and is no error on someone's screen.
    await this.d.write(missing).catch((e) => console.warn(`[store] ${missing.length} fingerprints of pages were not stored, so these pages are read again: ${e instanceof Error ? e.message : e}`));
    return found;
  }
  async getDoc(did: string) { const r = await this.d.get("project_docs", did); return r ? toDoc(r) : null; }
  async createDoc(input: DocSyncFields & { syncId?: string; projectId: string; kind: "dev" | "user"; title: string; content: string; appRef?: string | null }): Promise<Doc> {
    const ts = now();
    const row: Row = { id: input.syncId ?? id(), project_id: input.projectId, kind: input.kind, title: input.title, content: input.content, app_ref: trimOrNull(input.appRef), updated_at: ts,
      sync_path: input.syncPath ?? null, source_time: input.sourceTime ?? null, image_hash: input.imageHash ?? null, ...textHash(input.content, ts) };
    await this.d.write([{ op: "insert", table: "project_docs", row }]);
    return toDoc(row);
  }
  async updateDoc(did: string, patch: DocSyncFields & { title?: string; content?: string }, expectedUpdatedAt?: string) {
    const set: Row = { updated_at: now(), source_time: patch.sourceTime ?? null };
    if (expectedUpdatedAt && String(set.updated_at) <= expectedUpdatedAt) set.updated_at = new Date(Date.parse(expectedUpdatedAt) + 1).toISOString();
    if (patch.syncPath) set.sync_path = patch.syncPath;
    if (patch.imageHash) set.image_hash = patch.imageHash;
    if (patch.title != null) set.title = patch.title;
    if (patch.content != null) set.content = patch.content;
    // A save without a text keeps the one that is there. Only a save that names its version knows which one that is.
    const text = patch.content ?? (expectedUpdatedAt === undefined ? null : (await this.d.get("project_docs", did))?.content);
    if (text != null) Object.assign(set, textHash(text, set.updated_at));
    if (expectedUpdatedAt !== undefined) {
      return this.unlessGone("project_docs", did, async () => {
        await this.d.write([{ op: "update", table: "project_docs", id: did, patch: set, expectedUpdatedAt }]);
        return this.getDoc(did);
      });
    }
    const next = await this.patch("project_docs", did, set);
    return next ? toDoc(next) : null;
  }
  async deleteDoc(did: string, expectedUpdatedAt?: string, who?: DoneBy) {
    const r = await this.d.get("project_docs", did);
    if (!r) return;
    await this.unlessGone("project_docs", did, () => this.d.write([this.trashOp("doc", did, String(r.title || "Doc"), str(r.project_id), `${r.kind} doc`, { project_docs: [r] }, who), { op: "delete", table: "project_docs", id: did, expectedUpdatedAt }]));
  }

  // ── Drive (workspace file manager) ───────────────────────────────────────────
  /** Folders first, then by name ignoring case — how every Drive listing reads. */
  private static driveOrder(rows: Row[]): Row[] {
    const key = (r: Row) => String(r.name ?? "").toLowerCase();
    return [...rows].sort((a, b) => (a.kind === "file" ? 1 : 0) - (b.kind === "file" ? 1 : 0) || compareCells(key(a), key(b)) || compareCells(a.id, b.id));
  }
  async listDrive(parentId: string | null) { return RowStore.driveOrder(await this.d.find("drive_nodes", { parent_id: parentId })).map(toDrive); }
  async listDriveFiles(limit: number) { return (await this.d.find("drive_nodes", { kind: "file" }, { limit })).map(toDrive); }
  async searchDrive(query: string, limit = 200) {
    const q = lookedFor(query);
    return RowStore.driveOrder((await this.d.find("drive_nodes")).filter((r) => lookedFor(String(r.name ?? "")).includes(q))).slice(0, limit).map(toDrive);
  }
  async getDriveNode(nid: string) { const r = await this.d.get("drive_nodes", nid); return r ? toDrive(r) : null; }
  async findDriveFile(parentId: string | null, name: string) { const [r] = await this.filesNamed({ parent_id: parentId }, name); return r ? toDrive(r) : null; }
  freeDriveName(parentId: string | null, name: string) { return this.freeFileName({ parent_id: parentId, name }); }
  /**
   * What is put into a folder writes the folder along, with nothing new in it, for the reason `laneStays` gives: a file in a folder
   * that is deleted in that moment would be on no page. A folder that is gone, or is none, is refused.
   */
  private async folderStays(parentId: string | null): Promise<RowOp[]> {
    if (parentId === null) return [];
    if ((await this.d.get("drive_nodes", parentId))?.kind !== "folder") throw noFolder();
    return [{ op: "update", table: "drive_nodes", id: parentId, patch: { id: parentId } }];
  }
  async drivePath(nid: string) {
    const out: DriveNode[] = [];
    let cur = await this.getDriveNode(nid);
    while (cur) { out.unshift(cur); cur = cur.parentId ? await this.getDriveNode(cur.parentId) : null; if (out.length > 50) break; }
    return out;
  }
  /** A node and everything under it, ROOT FIRST (so a restore re-creates parents before children). */
  private async subtreeRows(nid: string): Promise<Row[]> {
    const root = await this.d.get("drive_nodes", nid);
    if (!root) return [];
    const out: Row[] = [root];
    // Nothing lies in a file, and a query costs one read also when it finds nothing.
    for (let i = 0; i < out.length && out.length <= 5000; i++) if (out[i].kind !== "file") out.push(...(await this.d.find("drive_nodes", { parent_id: out[i].id as string })));
    return out;
  }
  async driveSubtree(nid: string) { return (await this.subtreeRows(nid)).map(toDrive); }
  async createDriveFolder(input: { parentId: string | null; name: string; color?: string | null; addedBy?: string; personId?: string | null }): Promise<DriveNode> {
    const ts = now(), who = { by: input.addedBy ?? "you", personId: input.personId };
    const row: Row = { id: id(), parent_id: input.parentId, kind: "folder", name: input.name, object_key: null, content_type: null, size: 0, color: input.color ?? null, added_by: who.by, ...personColumn(who), created_at: ts, updated_at: ts };
    await this.unlessNoFolder(input.parentId, async () => this.d.write([...(await this.folderStays(input.parentId)), { op: "insert", table: "drive_nodes", row }]));
    return toDrive(row);
  }
  async upsertDriveFile(input: { parentId: string | null; name: string; key: string; contentType: string; size: number; addedBy?: string; personId?: string | null }) {
    const who = { by: input.addedBy ?? "you", personId: input.personId };
    const row = { parent_id: input.parentId, kind: "file", name: input.name, object_key: input.key, content_type: input.contentType, size: input.size };
    const { row: saved, replaced } = await this.putFile("drive", row, { color: null, added_by: who.by, ...personColumn(who) }, who);
    return Object.assign(toDrive(saved), { replaced });
  }
  async editDriveFile(seen: DriveNode, next: { key: string; contentType: string; size: number }) {
    const updatedAt = now();
    return this.unlessGone("drive_nodes", seen.id, async () => {
      await this.d.write([{ op: "update", table: "drive_nodes", id: seen.id, patch: { object_key: next.key, content_type: next.contentType, size: next.size, updated_at: updatedAt }, expectedUpdatedAt: seen.updatedAt }]);
      return withPerson({ ...seen, objectKey: next.key, contentType: next.contentType, size: next.size, updatedAt }, { person_id: seen.personId });
    });
  }
  async updateDriveNode(nid: string, patch: { name?: string; color?: string | null; parentId?: string | null }) {
    const set: Row = { updated_at: now() };
    if (patch.name != null) set.name = patch.name;
    if (patch.color !== undefined) set.color = patch.color;
    if (patch.parentId === undefined) { const next = await this.patch("drive_nodes", nid, set); return next ? toDrive(next) : null; }
    const parentId = patch.parentId, r = await this.d.get("drive_nodes", nid);
    if (!r) return null;
    set.parent_id = parentId;
    return this.unlessGone("drive_nodes", nid, async () => {
      await this.unlessNoFolder(parentId, async () => this.d.write([...(await this.folderStays(parentId)), { op: "update", table: "drive_nodes", id: nid, patch: set }]));
      return toDrive({ ...r, ...set });
    });
  }
  /** A folder that is deleted between the look at it and the write is one that is not there. */
  private async unlessNoFolder(parentId: string | null, write: () => Promise<void>) {
    try { await write(); } catch (e) {
      if (isMissingRow(e) && parentId !== null && !(await this.d.get("drive_nodes", parentId))) throw noFolder();
      throw e;
    }
  }
  /** `cut` is the entry of a try that was refused half way. */
  async deleteDriveNode(nid: string, who?: DoneBy, tries = 5, cut?: Row): Promise<boolean> {
    // Snapshot the WHOLE subtree and keep every file's bytes until purge.
    const left = await this.subtreeRows(nid);
    if (!left.length) return this.inBin(nid);
    const root = left[0], gone = cut ? await this.goneWith(cut, left) : [], rows = [...left, ...gone];
    const entry = this.trashOp("drive", nid, String(root.name || "Drive item"), null, `${await this.placeOf(root)}${root.kind === "folder" ? ` · folder with ${plural(rows.length - 1, "item")}` : ""}`, { drive_nodes: rows }, who);
    try {
      await this.d.write([
        ...(gone.length ? this.del("trash", [cut!]) : []), entry,
        ...[...left].reverse().map((r) => (r.kind === "file" ? RowStore.delAsRead("drive_nodes", r) : this.del("drive_nodes", [r])[0])),       // deepest first
      ]);
    } catch (e) {
      if (!isStaleDoc(e) || tries <= 1) throw e;
      const half = "row" in entry && (await this.d.get("trash", String(entry.row.id)));
      return this.deleteDriveNode(nid, who, tries - 1, half || cut);
    }
    // What came into one of these folders after they were read would be on no page. It goes into the Bin too.
    const folders = rows.filter((r) => r.kind === "folder").map((r) => String(r.id));
    const late = folders.length ? await this.d.find("drive_nodes", { parent_id: folders }, { only: ["id"] }) : [];
    for (const { id: lateId } of late) await this.deleteDriveNode(String(lateId), who, tries - 1);
    return true;
  }

  /**
   * What only the entry `cut` still has. On Firestore more than 400 rows go in several commits. When a later one is refused, the
   * first ones are stored: without this, one folder had two entries, and neither could come back while the other was there.
   * A row that is somewhere else by now was moved there, and is not deleted.
   */
  private async goneWith(cut: Row, left: Row[]): Promise<Row[]> {
    const here = new Set(left.map((r) => r.id)), gone = RowStore.rowsIn(cut.snapshot).filter((r) => !here.has(r.id));
    const moved = new Set((await this.d.find("drive_nodes", { id: gone.map((r) => String(r.id)) }, { only: ["id"] })).map((r) => r.id));
    return gone.filter((r) => !moved.has(r.id));
  }

  // ── boards ───────────────────────────────────────────────────────────────────
  /**
   * Newest first. The first one is "the project's board", for the Board tab and for Claude.
   * >>> RULE: not by `updated_at`: every change of a card writes it, so with two boards that place would change hands all day.
   */
  async listBoards(projectId?: string) {
    return sortRows(await this.d.find("boards", projectId ? { project_id: projectId } : undefined), ["created_at", "desc"]).map(toBoard);
  }
  async listColumns(boardId: string) {
    return sortRows(await this.d.find("board_columns", { board_id: boardId }), ["position", "asc"]).map(toColumn);
  }
  async laneAt(cid: string) {
    const lane = await this.d.get("board_columns", cid), board = lane && await this.d.get("boards", lane.board_id as string);
    return board ? { boardId: board.id as string, projectId: str(board.project_id) } : null;
  }
  /*
    >>> RESTRICTION: no card history here. Firestore bills every row, and a board of 1,300 cards has
    several thousand history rows, so each opening of the board cost three times its cards (#card1354).
    `listCardMoves` reads the history of one card when it is opened.
  */
  async getBoard(bid: string, { keep }: { keep?: true } = {}): Promise<FullBoard | null> {
    return this.readBoard(bid, toCard, (lanes) => this.d.find("cards", { column_id: lanes }, keep && { only: [...CARD_INFO, "body"], keep }));
  }
  async getBoardInfo(bid: string, lanes?: (columns: BoardColumn[]) => BoardColumn[]): Promise<BoardInfo | null> {
    return this.readBoard(bid, toCardInfo, (ids) => this.cardsIn(ids), lanes);
  }
  /**
   * The cards of these lanes without their descriptions, from the list the driver keeps (FindOpts.keep).
   * >>> RULE: every reader that needs no description asks here. On Firestore a second reading costs three
   * rows, whatever the lane holds, and with other columns it would be another list.
   */
  private cardsIn(lanes: string[]): Promise<Row[]> { return this.d.find("cards", { column_id: lanes }, { only: CARD_INFO, keep: true }); }
  private async readBoard<C extends CardInfo>(bid: string, toItem: (r: Row) => C, read: (lanes: string[]) => Promise<Row[]>, lanes?: (columns: BoardColumn[]) => BoardColumn[]) {
    const [b, columns] = await Promise.all([this.d.get("boards", bid), this.listColumns(bid)]);
    if (!b) return null;
    const wanted = lanes ? lanes(columns) : columns;
    const rows = wanted.length ? await read(wanted.map((c) => c.id)) : [];
    // The stored position only sorts (see `moveCard`). A reader gets the place in the lane.
    const next = new Map<string, number>();
    const cards = sortRows(rows, ["position", "asc"], ["created_at", "asc"]).map((r) => {
      const place = next.get(r.column_id as string) ?? 0;
      next.set(r.column_id as string, place + 1);
      return { ...toItem(r), position: place };
    });
    return { ...toBoard(b), columns, cards };
  }
  async createBoard(input: { projectId?: string | null; title: string }): Promise<Board> {
    const made = this.boardOps(input.projectId ?? null, input.title);
    await this.d.write(made.ops);
    return toBoard((made.ops[0] as { row: Row }).row);
  }
  async updateBoard(bid: string, patch: { title: string }) {
    const next = await this.patch("boards", bid, { title: patch.title, updated_at: now() });
    return next ? toBoard(next) : null;
  }
  async deleteBoard(bid: string, who?: DoneBy) {
    const board = await this.d.get("boards", bid);
    if (!board) return this.inBin(bid);
    const { cols, cards, moves } = await this.boardContents([bid]);
    await this.d.write([
      this.trashOp("board", bid, String(board.title || "Board"), str(board.project_id), `${plural(cols.length, "lane")} · ${plural(cards.length, "card")}`, { boards: [board], board_columns: cols, cards, card_moves: moves }, who),
      ...this.del("card_moves", moves), ...this.del("cards", cards), ...this.del("board_columns", cols), { op: "delete", table: "boards", id: bid },
    ]);
    await this.placeLate(cols, undefined, who);
    return true;
  }

  // ── columns (lanes) ──────────────────────────────────────────────────────────
  async createColumn(input: { boardId: string; title: string; color?: string | null; kind?: string | null }): Promise<BoardColumn> {
    // A lane names its board and nothing else. One for a board that is gone would be on no page, and stay when the project goes (#card1576).
    if (!(await this.d.get("boards", input.boardId))) throw new Error("FOREIGN KEY constraint failed: board_columns.board_id");
    const row: Row = { id: id(), board_id: input.boardId, title: input.title, position: RowStore.nextPos(await this.d.find("board_columns", { board_id: input.boardId })), color: trimOrNull(input.color), kind: input.kind ?? null };
    await this.d.write([{ op: "insert", table: "board_columns", row }]);
    return toColumn(row);
  }
  async renameColumn(cid: string, title: string) {
    const next = await this.patch("board_columns", cid, { title });
    return next ? toColumn(next) : null;
  }
  async deleteColumn(cid: string, who?: DoneBy, tries = 5, began?: Set<unknown>): Promise<boolean> {
    // A lane takes every card in it — so it goes to the bin WITH them, like a board.
    // Those that are in it when this begins, so they are asked for first. One that comes later stays on the board.
    const [found, col] = await Promise.all([this.d.find("cards", { column_id: cid }), this.d.get("board_columns", cid)]);
    if (!col) return this.inBin(cid);
    began ??= new Set(found.map((c) => c.id));
    const cards = found.filter((c) => began!.has(c.id));
    const moves = cards.length ? await this.d.find("card_moves", { card_id: cards.map((c) => c.id as string) }) : [];
    const board = await this.d.get("boards", col.board_id as string);
    // A card that is moved out or changed meanwhile makes this begin again, or it would be deleted where it is now.
    // >>> WHY only when it all fits in one commit (400 rows on Firestore): a condition that fails in a later one is too late.
    // Nor may the cards go before their history for its sake. Cut short, the lane could never be restored (RULE at the top).
    const held = tries > 1 && cards.length + moves.length <= 380;
    try {
      await this.d.write([
        this.trashOp("column", cid, String(col.title || "Lane"), str(board?.project_id), `${(board?.title as string) ?? "Board"} · ${plural(cards.length, "card")}`, { board_columns: [col], cards, card_moves: moves }, who),
        ...this.del("card_moves", moves),
        ...cards.map((c): RowOp => ({ op: "delete", table: "cards", id: c.id as string, expectedUpdatedAt: held ? str(c.updated_at) ?? undefined : undefined })),
        { op: "delete", table: "board_columns", id: cid },
      ]);
    } catch (e) {
      if (isStaleDoc(e) && tries > 1) return this.deleteColumn(cid, who, tries - 1, began);
      throw e;
    }
    await this.placeLate([col], col.board_id as string, who);
    return true;
  }
  /**
   * A card that is put into a lane writes the lane along, with nothing new in it.
   * >>> RULE: whatever moves a card into a lane or adds one holds this. An update of a row that is gone stores nothing,
   * so no card gets into a lane that is deleted in that moment. It would be on no board, not in the Bin and not found
   * by search (#card1567). `placeLate` is the other half: cards that came in before the deletion was stored.
   */
  private static laneStays(lane: Row): RowOp { return { op: "update", table: "board_columns", id: lane.id as string, patch: { board_id: lane.board_id } }; }
  /** Cards that came into these lanes after they were read to be deleted. They go on in the first lane of `board`, or into the Bin when it has none. */
  private async placeLate(lanes: Row[], board?: string, who?: DoneBy, tries = 5): Promise<void> {
    if (!lanes.length) return;
    for (const { id: cid } of await this.d.find("cards", { column_id: lanes.map((l) => l.id as string) }, { only: ["id"] })) {
      const [first] = board ? await this.listColumns(board) : [];
      try {
        if (first) await this.moveCard(cid as string, first.id, "end", { note: "The lane it was put into was deleted in that moment." });
        else await this.deleteCard(cid as string, who);
      } catch (e) {
        // The first lane can be deleted in this moment too. Then another one is the first, or there is none.
        if (tries > 1) return this.placeLate(lanes, board, who, tries - 1);
        throw e;
      }
    }
  }

  // ── cards ────────────────────────────────────────────────────────────────────
  /*
    >>> RULE (user directive): a card's history logs its whole life — CREATED, EDITED and shifted
    — each a card_moves row with a timestamp. Only 'move' rows count as shifts, so create/edit
    are told apart from them by `kind`. An edit with no real change writes nothing.
  */
  private eventRow(cardId: string, kind: CardMove["kind"], fromCol: string | null, toCol: string | null, note: string | null, who: DoneBy): Row {
    return { id: id(), card_id: cardId, kind, from_col: fromCol, to_col: toCol, note, by: who.by, ...personColumn(who), created_at: now() };
  }
  async createCard(input: { columnId: string; title: string; body?: string | null; tags?: string[]; appRef?: string | null; kind?: CardKind | null; priority?: string | null } & Partial<DoneBy>): Promise<Card> {
    const lane = await this.d.get("board_columns", input.columnId);
    if (!lane) throw noLane();
    const ts = now();
    const row: Row = {
      id: id(), ref: await this.nextRef("card"), column_id: input.columnId, app_ref: trimOrNull(input.appRef), title: input.title,
      body: input.body ?? null, tags: JSON.stringify(input.tags ?? []), priority: input.priority ?? null, kind: toCardKind(input.kind),
      position: RowStore.nextPos(await this.cardsIn([input.columnId])), created_at: ts, updated_at: ts,
    };
    // What this write needs to be there is the lane and its board.
    await this.writeEvent([RowStore.laneStays(lane), { op: "insert", table: "cards", row }], this.eventRow(row.id as string, "create", null, str(lane.title), null, { by: input.by ?? "ai", personId: input.personId }), lane)
      .catch((e) => { throw isMissingRow(e) ? noLane() : e; });
    return toCard(row);
  }
  async getCard(cid: string) { const r = await this.d.get("cards", cid); return r ? toCard(r) : null; }
  async updateCard(cid: string, patch: CardPatch, by: string | DoneBy = "ai", was: CardWas = {}, tries = 10): Promise<Card | null> {
    const r = await this.d.get("cards", cid);
    if (!r) return null;
    const cur = toCard(r);
    const seen = (["title", "body", "tags"] as const).filter((k) => was[k] !== undefined);
    const holds = (k: keyof CardWas, words: CardWas) => JSON.stringify(words[k] ?? "") === JSON.stringify(cur[k] ?? "");
    if (seen.some((k) => !holds(k, was) && !holds(k, patch))) throw new StaleDoc();
    const set: Row = { updated_at: now() };
    if (patch.title != null) set.title = patch.title;
    if (patch.body !== undefined) set.body = patch.body;
    if (patch.tags != null) set.tags = JSON.stringify(patch.tags);
    if (patch.priority !== undefined) set.priority = patch.priority;
    if (patch.appRef !== undefined) set.app_ref = trimOrNull(patch.appRef);
    if (patch.kind !== undefined) set.kind = toCardKind(patch.kind);
    const note = cardEditNote(cur, patch), lane = note ? await this.d.get("board_columns", r.column_id as string) : null;
    const edit: RowOp = { op: "update", table: "cards", id: cid, patch: set, expectedUpdatedAt: seen.length ? String(r.updated_at) : undefined };
    return this.unlessGone("cards", cid, async () => {
      if (note) await this.writeEvent([edit], this.eventRow(cid, "edit", null, null, note, typeof by === "string" ? { by } : by), lane);
      else await this.d.write([edit]);
      return toCard({ ...r, ...set });
    }).catch((e) => {
      // A move or a note in this moment changes the card's time as well. Only another text is a reason to refuse.
      if (isStaleDoc(e) && tries > 1) return this.updateCard(cid, patch, by, was, tries - 1);
      throw e;
    });
  }
  /**
   * Move a card to a place in a lane. One card is written, and its neighbours stay as they are.
   *
   * >>> WHY positions are not kept as 0, 1, 2…: putting a card on top of a lane of 1,200 rewrote all
   * 1,200, and Firestore bills each one three times (found, read again, written). A position only has
   * to sort, so the lane a card leaves keeps its gap, and a card between two others gets a number
   * between theirs. `getBoard` turns them into places.
   * >>> WHY the clock at both ends: Claude moves to the top of another lane, and a person who accepts
   * a card moves it to the end of Done. The time of the move sorts after every position given out
   * before it, and its negative sorts before them, so that lane need not be read at all.
   * >>> RULE: a lane that does not exist is refused. A card in it would be on no board, not in the bin
   * and not found by search.
   */
  async moveCard(cid: string, toColumnId: string, toPosition: number | "end", opts?: { note?: string | null; from?: string } & Partial<DoneBy>, tries = 5): Promise<Card | null> {
    const card = await this.d.get("cards", cid);
    if (!card) return null;
    const fromColumnId = card.column_id as string;
    if (opts?.from !== undefined && opts.from !== fromColumnId) throw new StaleDoc();
    const expectedUpdatedAt = opts?.from === undefined ? undefined : String(card.updated_at);
    const changesLane = fromColumnId !== toColumnId;
    const [from, to] = changesLane ? await Promise.all([this.d.get("board_columns", fromColumnId), this.d.get("board_columns", toColumnId)]) : [];
    if (changesLane && !to) throw noLane();
    // >>> RULE: a card stays on its board. Its number, its app and its history are of that project (#card1797).
    if (from && to && from.board_id !== to.board_id) throw otherBoard();
    const ops: RowOp[] = to ? [RowStore.laneStays(to)] : [];
    let set: Row = {};
    const moved = (position: number) => { set = { column_id: toColumnId, position, updated_at: now() }; ops.push({ op: "update", table: "cards", id: cid, patch: set, expectedUpdatedAt }); };
    if (changesLane && (toPosition === "end" || toPosition <= 0)) moved(Date.parse(now()) * (toPosition === "end" ? 1 : -1));
    else {
      const lane = sortRows((await this.cardsIn([toColumnId])).filter((r) => r.id !== cid), ["position", "asc"], ["created_at", "asc"]);
      const at = toPosition === "end" ? lane.length : Math.max(0, Math.min(Math.floor(toPosition), lane.length));
      const above = at > 0 ? Number(lane[at - 1].position) : null, below = at < lane.length ? Number(lane[at].position) : null;
      const between = above === null ? (below ?? 1) - 1 : below === null ? above + 1 : (above + below) / 2;
      // Two cards can hold the same number, or be too close for one between them. Then the cards around are numbered afresh.
      if ((above === null || above < between) && (below === null || between < below)) moved(between);
      else {
        const around = RowStore.makeRoom(lane.map((r) => Number(r.position)), at);
        for (const [i, position] of around.neighbours) ops.push({ op: "update", table: "cards", id: lane[i].id as string, patch: { position } });
        moved(around.place);
      }
    }
    const note = opts?.note?.trim() ? opts.note : null, who = { by: opts?.by ?? "ai", personId: opts?.personId };
    // Log the shift with lane TITLES (snapshots, so history survives a later rename/delete).
    const event = to ? this.eventRow(cid, "move", str(from?.title), str(to.title), note, who)
      // It was in this lane already, moved from another tab or by Claude. What was said about it is kept.
      : note ? this.eventRow(cid, "feedback", null, null, note, who) : null;
    const lane = to ?? (event ? await this.d.get("board_columns", toColumnId) : null);
    return this.unlessGone("cards", cid, async () => {
      if (event) await this.writeEvent(ops, event, lane);
      else await this.d.write(ops);
      return toCard({ ...card, ...set });
    }).catch((e) => {
      // The lane or a neighbour is deleted in this moment, or the card is changed. What is there now decides.
      if ((isMissingRow(e) || isStaleDoc(e)) && tries > 1) return this.moveCard(cid, toColumnId, toPosition, opts, tries - 1);
      throw e;
    });
  }
  /**
   * New numbers for the cards around place `at`, with one free for the card that goes there.
   * >>> WHY not the whole lane: Firestore commits 400 rows at a time. A lane of 1,300 cut short after the
   * first commit had half its cards in the old order and half in the new one.
   */
  private static makeRoom(positions: number[], at: number): { neighbours: [index: number, position: number][]; place: number } {
    for (let reach = 64; ; reach *= 4) {
      const first = Math.max(0, at - reach), end = Math.min(positions.length, at + reach);
      const low = first > 0 ? positions[first - 1] : null, high = end < positions.length ? positions[end] : null;
      const count = end - first + 1; // the cards in reach and the new one
      const step = low !== null && high !== null ? (high - low) / (count + 1) : 1;
      const start = low !== null ? low + step : high !== null ? high - count * step : 0;
      const numbers = Array.from({ length: count }, (_, i) => start + i * step);
      const all = [...(low === null ? [] : [low]), ...numbers, ...(high === null ? [] : [high])];
      // Cards further out can hold one number as well. Then reach further, at last to the whole lane.
      if (all.some((n, i) => i > 0 && n <= all[i - 1])) continue;
      return { place: numbers[at - first], neighbours: numbers.flatMap((n, i): [number, number][] => i === at - first ? [] : [[first + (i < at - first ? i : i - 1), n]]) };
    }
  }
  async deleteCard(cid: string, who?: DoneBy) {
    const card = await this.d.get("cards", cid);
    if (!card) return this.inBin(cid);
    const lane = await this.d.get("board_columns", card.column_id as string);
    const board = lane ? await this.d.get("boards", lane.board_id as string) : null;
    const moves = await this.d.find("card_moves", { card_id: cid });
    await this.d.write([
      this.trashOp("card", cid, String(card.title || "Card"), str(board?.project_id), board && lane ? `${board.title} · ${lane.title}` : null, { cards: [card], card_moves: moves }, who),
      ...this.del("card_moves", moves), { op: "delete", table: "cards", id: cid },
    ]);
    return true;
  }
  /** UAT note — the human carve-out (also usable by the AI to annotate). */
  async addCardFeedback(input: { cardId: string; note: string } & Partial<DoneBy>) {
    const card = await this.d.get("cards", input.cardId);
    if (!card) return null;
    const lane = await this.d.get("board_columns", card.column_id as string);
    const row = this.eventRow(input.cardId, "feedback", null, null, input.note, { by: input.by ?? "you", personId: input.personId });
    // The card in the same write: a note on one that is gone would be stored where nobody sees it.
    return this.unlessGone("cards", input.cardId, async () => {
      await this.writeEvent([{ op: "update", table: "cards", id: input.cardId, patch: { updated_at: row.created_at } }], row, lane);
      return toCardMove(row);
    });
  }
  async listCardMoves(cardId: string) { return sortRows(await this.d.find("card_moves", { card_id: cardId }), ["created_at", "desc"]).map(toCardMove); }

  // ── api keys ── (the hash only is stored; the raw key is shown once, at creation)
  async listApiKeys() { return sortRows(await this.d.find("api_keys", undefined, { omit: ["key_hash"] }), ["created_at", "desc"]).map(toApiKey); }
  async countApiKeys() { return this.d.count("api_keys"); }
  async createApiKey(input: { name: string; keyHash: string; prefix: string }): Promise<ApiKey> {
    const row: Row = { id: id(), name: input.name, prefix: input.prefix, key_hash: input.keyHash, created_at: now(), last_used_at: null };
    await this.d.write([{ op: "insert", table: "api_keys", row }]);
    return toApiKey(row);
  }
  async findApiKeyByHash(keyHash: string) {
    const r = (await this.d.find("api_keys", { key_hash: keyHash }, { limit: 1 }))[0];
    return r ? toApiKey(r) : null;
  }
  async touchApiKey(kid: string) { await this.patch("api_keys", kid, { last_used_at: now() }); }
  async revokeApiKey(kid: string) {
    if (!(await this.d.get("api_keys", kid))) return false;
    await this.d.write([{ op: "delete", table: "api_keys", id: kid }]);
    return true;
  }

  // ── forge credentials (encrypted token vault) ────────────────────────────────
  async listForgeCredentials() { return sortRows(await this.d.find("forge_credentials", undefined, { omit: ["token_enc"] }), ["created_at", "desc"]).map(toForge); }
  async getForgeCredential(fid: string) {
    const r = await this.d.get("forge_credentials", fid);
    return r ? { ...toForge(r), tokenEnc: r.token_enc as string } : null;
  }
  async createForgeCredential(input: { label: string; host: string; tokenType: string; tokenEnc: string; tokenTail: string; username: string | null }): Promise<ForgeCredential> {
    const row: Row = { id: id(), label: input.label, host: input.host, token_type: input.tokenType, token_enc: input.tokenEnc, token_tail: input.tokenTail, username: input.username, created_at: now(), last_used_at: null };
    await this.d.write([{ op: "insert", table: "forge_credentials", row }]);
    return toForge(row);
  }
  async updateForgeCredential(fid: string, input: Pick<ForgeCredentialFull, "tokenType" | "tokenEnc" | "tokenTail" | "username" | "label">) {
    // One write on the existing row. Project references, creation date and usage history survive.
    const row = await this.patch("forge_credentials", fid, {
      token_enc: input.tokenEnc, token_tail: input.tokenTail, token_type: input.tokenType,
      username: input.username, label: input.label,
    });
    return row ? toForge(row) : null;
  }
  async touchForgeCredential(fid: string) { await this.patch("forge_credentials", fid, { last_used_at: now() }); }
  async deleteForgeCredential(fid: string, tries = 5): Promise<void> {
    // Any project and any app pointing at it falls back to "unassigned". An app's account lies inside a column, where no
    // query finds it, so this reads every project.
    const freed = (await this.d.find("projects", undefined, { omit: PROJECT_HEAVY })).flatMap((row): RowOp[] => {
      const { forgeCredentialId, appAccounts } = toProject(row);
      const left = Object.fromEntries(Object.entries(appAccounts).filter(([, a]) => a.forgeCredentialId !== fid));
      const apps = Object.keys(left).length < Object.keys(appAccounts).length;
      if (!apps && forgeCredentialId !== fid) return [];
      return [{ op: "update", table: "projects", id: row.id as string, expectedUpdatedAt: apps ? String(row.updated_at) : undefined,
        patch: { ...(forgeCredentialId === fid ? { forge_credential_id: null } : {}), ...(apps ? this.appAccountsPatch(left) : {}) } }];
    });
    try {
      await this.d.write([...freed, { op: "delete", table: "forge_credentials", id: fid }]);
    } catch (e) {
      // A project was saved in this moment. Its accounts are read again, so that no choice is lost.
      if (tries > 1 && (isStaleDoc(e) || isMissingRow(e))) return this.deleteForgeCredential(fid, tries - 1);
      throw e;
    }
  }

  // ── abbreviations ────────────────────────────────────────────────────────────
  async listAbbreviations() { return sortRows(await this.d.find("abbreviations"), ["key", "asc"]).map(toAbbr); }

  // ── search ───────────────────────────────────────────────────────────────────
  async listForSearch<K extends keyof SearchRows>(kind: K, limit: number): Promise<SearchPage<SearchRows[K]>> {
    const read: SearchRead<K> | undefined = Object.hasOwn(SEARCH_READS, kind) ? SEARCH_READS[kind] : undefined;
    if (!read) throw new Error("listForSearch: unknown kind");
    const max = Math.min(Math.max(Math.floor(Number(limit)) || 0, 1), SEARCH_READ_MAX);
    // One row more than asked for: the only way to know the table held more, without counting it.
    const found = await this.d.find(read.table, undefined, {
      ...(read.order ? { orderBy: [read.order, "desc"] as [string, "desc"] } : {}), limit: max + 1, omit: read.omit,
    });
    const rows = found.slice(0, max);
    return { rows: (read.keep ? rows.filter(read.keep) : rows).map(read.map), capped: found.length > max };
  }
  async createAbbreviation(input: { key: string; value: string }): Promise<Abbr> {
    // Upsert on key, so re-defining an existing shortcut just updates it.
    const have = (await this.d.find("abbreviations", { key: input.key }, { limit: 1 }))[0];
    if (have) {
      await this.d.write([{ op: "update", table: "abbreviations", id: have.id as string, patch: { value: input.value } }]);
      return toAbbr({ ...have, value: input.value });
    }
    const row: Row = { id: id(), key: input.key, value: input.value, created_at: now() };
    await this.d.write([{ op: "insert", table: "abbreviations", row }]);
    return toAbbr(row);
  }
  async deleteAbbreviation(aid: string) {
    if (!(await this.d.get("abbreviations", aid))) return false;
    await this.d.write([{ op: "delete", table: "abbreviations", id: aid }]);
    return true;
  }

  /*
    ── whole tables (importing a workspace, backups) ─────────────────────────────────────────────
    >>> NOT part of DataStore: that interface is domain-shaped on purpose. An import or a backup
    needs whole rows — ids, timestamps and all — so it is a separate, narrower door.
  */
  rawTables(): Promise<string[]> { return this.d.tables(); }
  rawRead(table: string, offset: number, limit: number): Promise<Row[]> { return this.d.readAll(table, offset, limit); }
  /** A page of a whole-table walk by key — see `RowDriver.readAfter` (the usage scan in lib/files.ts). */
  rawReadAfter(table: string, after: string | null, limit: number, opts?: Pick<FindOpts, "omit">): Promise<Row[]> { return this.d.readAfter(table, after, limit, opts); }
  rawWrite(table: string, rows: Row[]): Promise<void> { return this.d.writeAll(table, rows); }
  rawCount(table: string): Promise<number> { return this.d.count(table); }

  /**
   * Bring rows that were just written with `rawWrite` up to today's shape: refs for cards that
   * have none, group-membership rows, and legacy tasks & issues turned into cards.
   *
   * >>> WHY not left to `init()`: those fixes run ONCE per workspace, flagged in `counters`. A
   * workspace that was opened before the import has already set the flags on its empty tables,
   * so the imported rows would never be visited. Each fix skips what is already done, so calling
   * this again after a second import run is safe.
   */
  async afterImport(): Promise<void> {
    await this.backfillCardRefs();
    await this.backfillGroupMembers();
    await this.migrateItemsToCards();
  }
}
