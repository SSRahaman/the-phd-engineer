import "server-only";
import { DatabaseSync } from "node:sqlite";
import { nanoid } from "nanoid";
import { SQLITE_SCHEMA, SQLITE_MIGRATIONS } from "./schema";
import { DEFAULT_FOLDERS, isDefaultFolder } from "./defaults";
import type {
  DataStore, Project, Flow, FlowKind, Board, BoardColumn, Card, CardMove, ApiKey, ForgeCredential, Abbr,
  ProjectIndex, ProjectItem, ItemKind, MemoryEntry, RoadmapItem, TechEntry, DirNode, FeatureRef, DepGraph,
  LogEntry, HumanFeedback, SopStep, AssetFolder, Asset, IconConfig, PaletteColor, Library, Cheatsheet, StructureDoc,
  ProjectDocsIndex, Doc, DriveNode, ProjectGroup, GroupMember, Note, TrashEntry, NoteDoc, ClaudeSessionMark,
} from "./types";
import { SOP_MAX_TEXT, cardEditNote } from "./types";
import type { AppConnection, AppConnectionView } from "./types";
import { normalizeDoc } from "@/lib/noteDoc";
import { RestoreBlocked, explainRestoreFailure } from "./trashErrors";

/**
 * SQLite adapter — the portable, zero-setup default backend.
 *
 * >>> WHY node:sqlite: it ships inside Node (22+), so there is NO native build
 * (better-sqlite3's node-gyp step) to break a layman install. The db is a single
 * file under the data dir, which may be relocated to an SSD, and "backup" is just
 * copying that file. DatabaseSync is synchronous; the DataStore interface is
 * async so the future pg / mongo adapters fit the same seam — we just resolve.
 */

const now = () => new Date().toISOString();
const id = () => nanoid(12);

type Row = Record<string, unknown>;
const jparse = <T,>(raw: unknown, fallback: T): T => {
  if (typeof raw !== "string") return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};
const toProject = (r: Row): Project => ({
  id: r.id as string, ref: (r.ref as string) ?? "", name: r.name as string, slug: r.slug as string,
  rootPath: (r.root_path as string) ?? null,
  description: (r.description as string) ?? null,
  repoUrl: (r.repo_url as string) ?? null,
  forgeCredentialId: (r.forge_credential_id as string) ?? null,
  githubUrl: (r.github_url as string) ?? null,
  gitlabUrl: (r.gitlab_url as string) ?? null,
  homepage: (r.homepage as string) ?? null,
  setupGuide: (r.setup_guide as string) ?? null,
  aiPhilosophy: (r.ai_philosophy as string) ?? null,
  uiPhilosophy: (r.ui_philosophy as string) ?? null,
  brandColor: (r.brand_color as string) ?? null,
  framework: (r.framework as string) ?? null,
  frappeApp: (r.frappe_app as string) ?? null,
  benchPath: (r.bench_path as string) ?? null,
  groupId: (r.group_id as string) ?? null,
  groupRole: (r.group_role as string) ?? null,
  groupAppRef: (r.group_app_ref as string) ?? null,
  palette: jparse<PaletteColor[]>(r.palette_json, []),
  structure: jparse<StructureDoc | null>(r.structure_json, null),
  logoAssetId: (r.logo_asset_id as string) ?? null,
  sizeBytes: (r.size_bytes as number) ?? null,
  fileCount: (r.file_count as number) ?? null,
  indexedAt: (r.indexed_at as string) ?? null,
  techStack: jparse<TechEntry[]>(r.tech_json, []),
  dirTree: jparse<DirNode | null>(r.tree_json, null),
  features: jparse<FeatureRef[]>(r.features_json, []),
  libraries: jparse<Library[]>(r.libraries_json, []),
  docs: jparse<ProjectDocsIndex>(r.docs_json, { files: [], undocumentedDirs: [] }),
  depGraph: jparse<DepGraph | null>(r.dep_json, null),
  depFlowId: (r.dep_flow_id as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toGroup = (r: Row): ProjectGroup => ({
  id: r.id as string, ref: (r.ref as string) ?? "", name: r.name as string,
  description: (r.description as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toItem = (r: Row): ProjectItem => ({
  id: r.id as string, ref: (r.ref as string) ?? "", projectId: r.project_id as string, kind: r.kind as ProjectItem["kind"], appRef: (r.app_ref as string) ?? null,
  status: r.status as ProjectItem["status"], title: r.title as string, body: (r.body as string) ?? null,
  dirRef: (r.dir_ref as string) ?? null, columnId: (r.column_id as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toLog = (r: Row): LogEntry => ({
  id: r.id as string, projectId: r.project_id as string, actor: r.actor as string,
  action: r.action as string, sessionId: (r.session_id as string) ?? null, createdAt: r.created_at as string,
});
const toSop = (r: Row): SopStep => ({
  id: r.id as string, projectId: r.project_id as string, position: r.position as number,
  text: r.text as string, dirRef: (r.dir_ref as string) ?? null, skillRef: (r.skill_ref as string) ?? null,
  appRef: (r.app_ref as string) ?? null,
  createdAt: r.created_at as string,
});
const toNote = (r: Row): Note => ({
  id: r.id as string, projectId: r.project_id as string, appRef: (r.app_ref as string) ?? null,
  title: r.title as string, content: r.content as string,
  format: ((r.format as string) === "doc" ? "doc" : "md"),
  // >>> Normalize on READ, exactly as rowMap.toNote does — a legacy doc stored pages as bare
  // strings, and this adapter's own copy of the converter was missing the upcast.
  doc: r.doc_json == null ? null : normalizeDoc(jparse<unknown>(r.doc_json, null)),
  header: (r.header as string) ?? null, footer: (r.footer as string) ?? null,
  pageNumbers: !!(r.page_numbers as number),
  tags: jparse<string[]>(r.tags, []),
  pinned: !!(r.pinned as number),
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toAppConnection = (r: Row): AppConnection => ({
  id: r.id as string, projectId: r.project_id as string, appRef: r.app_ref as string,
  connectedId: r.connected_id as string, connectedApp: ((r.connected_app as string) || null),
  role: (r.role as string) ?? null, note: (r.note as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toTrash = (r: Row): TrashEntry => ({
  id: r.id as string, kind: r.kind as TrashEntry["kind"], entityId: r.entity_id as string,
  projectId: (r.project_id as string) ?? null, label: r.label as string, origin: (r.origin as string) ?? null,
  deletedBy: (r.deleted_by as string) ?? "you", deletedAt: r.deleted_at as string,
});
const toFolder = (r: Row): AssetFolder => ({ id: r.id as string, projectId: r.project_id as string, path: r.path as string, createdAt: r.created_at as string });
const toAsset = (r: Row): Asset => ({
  id: r.id as string, projectId: r.project_id as string, folder: r.folder as string, name: r.name as string,
  key: r.object_key as string, contentType: r.content_type as string, size: r.size as number,
  tags: jparse<string[]>(r.tags, []), appRef: (r.app_ref as string) ?? null, createdAt: r.created_at as string,
  updatedAt: (r.updated_at as string) ?? (r.created_at as string),
});
const toIcon = (r: Row): IconConfig => ({ id: r.id as string, projectId: r.project_id as string, scope: r.scope as IconConfig["scope"], key: r.key as string, assetId: r.asset_id as string });
const toCheatsheet = (r: Row): Cheatsheet => ({ id: r.id as string, projectId: r.project_id as string, library: r.library as string, content: r.content as string, version: (r.version as string) ?? null, updatedAt: r.updated_at as string });
const toDoc = (r: Row): Doc => ({ id: r.id as string, projectId: r.project_id as string, kind: r.kind as Doc["kind"], appRef: (r.app_ref as string) ?? null, title: r.title as string, content: r.content as string, updatedAt: r.updated_at as string });
const toDrive = (r: Row): DriveNode => ({
  id: r.id as string, parentId: (r.parent_id as string) ?? null, kind: r.kind as DriveNode["kind"], name: r.name as string,
  objectKey: (r.object_key as string) ?? null, contentType: (r.content_type as string) ?? null, size: (r.size as number) ?? 0,
  color: (r.color as string) ?? null, addedBy: (r.added_by as string) ?? "you", createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toMemory = (r: Row): MemoryEntry => ({
  id: r.id as string, projectId: r.project_id as string, content: r.content as string,
  author: r.author as string, appRef: (r.app_ref as string) ?? null, createdAt: r.created_at as string, deletedAt: (r.deleted_at as string) ?? null,
});
const toRoadmap = (r: Row): RoadmapItem => ({
  id: r.id as string, projectId: r.project_id as string, title: r.title as string,
  detail: (r.detail as string) ?? null, status: r.status as RoadmapItem["status"], appRef: (r.app_ref as string) ?? null,
  position: r.position as number, createdAt: r.created_at as string,
});
const toFlow = (r: Row): Flow => ({
  id: r.id as string, projectId: (r.project_id as string) ?? null,
  title: r.title as string, kind: r.kind as FlowKind, scene: r.scene as string,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toBoard = (r: Row): Board => ({
  id: r.id as string, projectId: (r.project_id as string) ?? null,
  title: r.title as string, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toColumn = (r: Row): BoardColumn => ({
  id: r.id as string, boardId: r.board_id as string, title: r.title as string,
  position: r.position as number, color: (r.color as string) ?? null, kind: (r.kind as string) ?? null,
});
const toCardMove = (r: Row): CardMove => ({
  id: r.id as string, cardId: r.card_id as string, kind: (r.kind as "move" | "feedback"),
  fromCol: (r.from_col as string) ?? null, toCol: (r.to_col as string) ?? null,
  note: (r.note as string) ?? null, by: r.by as string, createdAt: r.created_at as string,
});
const toCard = (r: Row): Card => ({
  id: r.id as string, ref: (r.ref as string) ?? null, columnId: r.column_id as string, appRef: (r.app_ref as string) ?? null,
  title: r.title as string,
  body: (r.body as string) ?? null, tags: safeTags(r.tags as string), priority: (r.priority as string) ?? null,
  position: r.position as number, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
function safeTags(raw: string): string[] {
  try { const t = JSON.parse(raw); return Array.isArray(t) ? t.map(String) : []; } catch { return []; }
}
const toSessionMark = (r: Row): ClaudeSessionMark => ({
  sessionId: r.session_id as string, name: (r.name as string) || null,
  starred: !!(r.starred as number), updatedAt: r.updated_at as string,
});
const toApiKey = (r: Row): ApiKey => ({
  id: r.id as string, name: r.name as string, prefix: r.prefix as string,
  createdAt: r.created_at as string, lastUsedAt: (r.last_used_at as string) ?? null,
});
const toForge = (r: Row): ForgeCredential => ({
  id: r.id as string, label: r.label as string, host: r.host as string, tokenType: r.token_type as string,
  username: (r.username as string) ?? null, tokenTail: r.token_tail as string,
  createdAt: r.created_at as string, lastUsedAt: (r.last_used_at as string) ?? null,
});

export class SqliteStore implements DataStore {
  readonly backend = "sqlite";
  private db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  }

  /**
   * Checkpoint the WAL and release the file lock, so the data dir can be moved
   * or archived consistently. After this the instance is dead — the factory
   * builds a fresh one (see store/index.ts resetStores).
   */
  close() {
    try { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* best effort */ }
    try { this.db.close(); } catch { /* already closed */ }
  }

  async init() {
    this.db.exec(SQLITE_SCHEMA);
    // Bring older dev DBs up to date; each ALTER throws "duplicate column" if
    // already applied — that's the idempotency signal, so swallow it.
    for (const sql of SQLITE_MIGRATIONS) {
      try { this.db.exec(sql); } catch { /* column already exists — fine */ }
    }
    this.backfillCardRefs();
    this.backfillGroupMembers();
    this.seedDefaultAbbreviations();
  }

  /* One-time: seed project_group_members from the legacy per-project columns. Guarded by a
     counter so it runs ONCE (the migration list runs every boot). Reversible: the columns keep
     the same data, so this only ADDS the row form — nothing is dropped. */
  private backfillGroupMembers() {
    try {
      if (this.db.prepare("SELECT n FROM counters WHERE name='gm_backfilled'").get()) return;
      const rows = this.db.prepare("SELECT id, group_id, group_role, group_app_ref FROM projects WHERE group_id IS NOT NULL").all() as Row[];
      const ins = this.db.prepare("INSERT OR IGNORE INTO project_group_members (id,group_id,project_id,role,app_ref,created_at) VALUES (?,?,?,?,?,?)");
      for (const r of rows) ins.run(id(), r.group_id, r.id, (r.group_role as string) ?? null, (r.group_app_ref as string) ?? null, now());
      this.db.prepare("INSERT INTO counters (name,n) VALUES ('gm_backfilled',1)").run();
    } catch { /* first run / table absent — fine */ }
  }

  /** One-time: give pre-existing cards a sequential #card ref (oldest first), like items. */
  private backfillCardRefs() {
    try {
      const rows = this.db.prepare("SELECT id FROM cards WHERE ref IS NULL OR ref='' ORDER BY created_at, position").all() as Row[];
      const set = this.db.prepare("UPDATE cards SET ref=? WHERE id=?");
      for (const r of rows) set.run(this.nextRef("card"), r.id as string);
    } catch { /* cards table not ready / no ref column yet — next boot handles it */ }
  }

  /**
   * Seed the default `$`-menu abbreviations (prj/mod/sec/dir) ONCE, so the editor
   * suggests them out of the box. Guarded by a `counters` flag so a user who
   * deletes a default doesn't get it re-added on the next boot.
   */
  private seedDefaultAbbreviations() {
    const seeded = this.db.prepare("SELECT n FROM counters WHERE name='abbr_seeded'").get();
    if (seeded) return;
    const defaults: [string, string][] = [["prj", "project"], ["mod", "module"], ["sec", "section"], ["dir", "dir"]];
    for (const [k, v] of defaults) {
      this.db.prepare("INSERT OR IGNORE INTO abbreviations (id,key,value,created_at) VALUES (?,?,?,?)").run(id(), k, v, now());
    }
    this.db.prepare("INSERT INTO counters (name,n) VALUES ('abbr_seeded',1)").run();
  }
  async ping() { this.db.prepare("SELECT 1").get(); }

  // ── projects ──
  async listProjects() {
    return (this.db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as Row[]).map(toProject);
  }
  async getProject(pid: string) {
    const r = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(pid) as Row | undefined;
    return r ? toProject(r) : null;
  }
  /** Next sequential human-friendly ref for a prefix, e.g. nextRef("bug") → "bug34". */
  private nextRef(prefix: string): string {
    this.db.prepare("INSERT INTO counters (name,n) VALUES (?,1) ON CONFLICT(name) DO UPDATE SET n = n + 1").run(prefix);
    const n = (this.db.prepare("SELECT n FROM counters WHERE name=?").get(prefix) as Row).n as number;
    return `${prefix}${n}`;
  }

  async createProject(input: { name: string; slug: string; rootPath?: string | null }) {
    const ts = now();
    this.db.prepare("INSERT INTO projects (id,ref,name,slug,root_path,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(id(), this.nextRef("proj"), input.name, input.slug, input.rootPath ?? null, ts, ts);
    const created = (this.db.prepare("SELECT * FROM projects WHERE slug=?").get(input.slug) as Row);
    const project = toProject(created);
    // >>> RULE (user directive): every project auto-gets a linked board so the
    // AI can start populating it immediately. Kept in this transaction path.
    this.createBoardFor(project.id, `${input.name} board`);
    // Seed the default (system) asset folders — user can add more later.
    for (const p of DEFAULT_FOLDERS) {
      this.db.prepare("INSERT OR IGNORE INTO project_folders (id,project_id,path,created_at) VALUES (?,?,?,?)").run(id(), project.id, p, now());
    }
    return project;
  }
  /** Internal: seed a board + its lifecycle lanes for a project. */
  private createBoardFor(projectId: string | null, title: string) {
    const bid = id();
    this.db.prepare("INSERT INTO boards (id,project_id,title,created_at,updated_at) VALUES (?,?,?,?,?)")
      .run(bid, projectId, title, now(), now());
    // To do → Working on it → Testing → UAT → Done. UAT is the lane a human may
    // act on (feedback / rework); the rest stay AI-only. kind survives renames.
    const lanes: [string, string | null][] = [
      ["To do", null], ["Working on it", null], ["Testing", null], ["UAT", "uat"], ["Done", null],
    ];
    lanes.forEach(([t, kind], i) =>
      this.db.prepare("INSERT INTO board_columns (id,board_id,title,position,color,kind) VALUES (?,?,?,?,?,?)")
        .run(id(), bid, t, i, null, kind));
    return bid;
  }
  async updateProject(pid: string, patch: Partial<Pick<Project, "name" | "rootPath" | "description" | "repoUrl" | "forgeCredentialId" | "githubUrl" | "gitlabUrl" | "homepage" | "setupGuide" | "aiPhilosophy" | "uiPhilosophy" | "brandColor" | "framework" | "frappeApp" | "benchPath" | "groupId" | "groupRole" | "groupAppRef">>) {
    const cur = await this.getProject(pid);
    if (!cur) return null;
    const pick = <K extends keyof typeof patch>(k: K, fallback: Project[K & keyof Project]) =>
      patch[k] !== undefined ? patch[k] : fallback;
    this.db.prepare(
      "UPDATE projects SET name=?, root_path=?, description=?, repo_url=?, forge_credential_id=?, github_url=?, gitlab_url=?, homepage=?, setup_guide=?, ai_philosophy=?, ui_philosophy=?, brand_color=?, framework=?, frappe_app=?, bench_path=?, group_id=?, group_role=?, group_app_ref=?, updated_at=? WHERE id=?",
    ).run(
      pick("name", cur.name), pick("rootPath", cur.rootPath), pick("description", cur.description),
      pick("repoUrl", cur.repoUrl), pick("forgeCredentialId", cur.forgeCredentialId),
      pick("githubUrl", cur.githubUrl), pick("gitlabUrl", cur.gitlabUrl), pick("homepage", cur.homepage),
      pick("setupGuide", cur.setupGuide), pick("aiPhilosophy", cur.aiPhilosophy),
      pick("uiPhilosophy", cur.uiPhilosophy), pick("brandColor", cur.brandColor), pick("framework", cur.framework), pick("frappeApp", cur.frappeApp), pick("benchPath", cur.benchPath),
      pick("groupId", cur.groupId), pick("groupRole", cur.groupRole), pick("groupAppRef", cur.groupAppRef), now(), pid,
    );
    this.renameAutoBoards(pid, cur.name, patch.name);
    // Keep the members table (the read source) in step with the legacy columns.
    const np = await this.getProject(pid);
    if (np && (patch.groupId !== undefined || patch.groupRole !== undefined || patch.groupAppRef !== undefined)) {
      this.db.prepare("DELETE FROM project_group_members WHERE project_id=?").run(pid);
      if (np.groupId) this.db.prepare("INSERT INTO project_group_members (id,group_id,project_id,role,app_ref,created_at) VALUES (?,?,?,?,?,?)")
        .run(id(), np.groupId, pid, np.groupRole, np.groupAppRef, now());
    }
    return np;
  }
  /*
    Keep an auto-created board's title in step with a project rename (#bug20).
    >>> RULE: only boards still carrying the generated `<old name> board` title are renamed —
    a board the user titled themselves is theirs, and must never be clobbered by a rename.
  */
  private renameAutoBoards(pid: string, oldName: string, newName?: string) {
    if (!newName || newName === oldName) return;
    this.db.prepare("UPDATE boards SET title=?, updated_at=? WHERE project_id=? AND title=?")
      .run(`${newName} board`, now(), pid, `${oldName} board`);
  }
  async saveProjectIndex(pid: string, index: ProjectIndex) {
    const cur = await this.getProject(pid);
    if (!cur) return null;
    this.db.prepare(
      "UPDATE projects SET size_bytes=?, file_count=?, tech_json=?, tree_json=?, features_json=?, libraries_json=?, docs_json=?, dep_json=?, indexed_at=?, updated_at=? WHERE id=?",
    ).run(index.sizeBytes, index.fileCount, JSON.stringify(index.techStack), JSON.stringify(index.dirTree),
          JSON.stringify(index.features), JSON.stringify(index.libraries), JSON.stringify(index.docs), JSON.stringify(index.depGraph), now(), now(), pid);
    return this.getProject(pid);
  }
  async setProjectDepFlow(pid: string, flowId: string) {
    this.db.prepare("UPDATE projects SET dep_flow_id=? WHERE id=?").run(flowId, pid);
  }
  /*
    Deleting a project used to rely on ON DELETE CASCADE, which destroyed every board, card, note,
    doc, SOP step, item, roadmap entry and asset permanently — and orphaned that project's existing
    bin entries, which could then only fail to restore. Now the whole project goes to the bin as one
    entry, and its older bin entries are folded into it so nothing is left pointing at a ghost.
  */
  async deleteProject(pid: string) {
    const project = this.db.prepare("SELECT * FROM projects WHERE id=?").get(pid) as Row | undefined;
    if (project) {
      const boards = this.rows("boards", "project_id=?", pid);
      const cols = boards.flatMap((b) => this.rows("board_columns", "board_id=?", b.id));
      const cards = cols.flatMap((c) => this.rows("cards", "column_id=?", c.id));
      const moves = cards.flatMap((c) => this.rows("card_moves", "card_id=?", c.id));
      const snapshot: Record<string, Row[]> = {
        projects: [project], boards, board_columns: cols, cards, card_moves: moves,
        flows: this.rows("flows", "project_id=?", pid),
        project_docs: this.rows("project_docs", "project_id=?", pid),
        project_notes: this.rows("project_notes", "project_id=?", pid),
        project_sop: this.rows("project_sop", "project_id=?", pid),
        project_items: this.rows("project_items", "project_id=?", pid),
        project_roadmap: this.rows("project_roadmap", "project_id=?", pid),
        project_memory: this.rows("project_memory", "project_id=?", pid),
        project_log: this.rows("project_log", "project_id=?", pid),
        project_assets: this.rows("project_assets", "project_id=?", pid),
        // >>> NOT drive_nodes: the Drive is GLOBAL — it has no project_id at all, so asking for one
        // threw and took every project delete down with it. A project owns its assets, not the Drive.
        // Both ENDS of a connection reference a project, so take the inbound ones too.
        app_connections: [...this.rows("app_connections", "project_id=?", pid), ...this.rows("app_connections", "connected_id=?", pid)],
      };
      this.toTrash("project", pid, (project.name as string) || "Project", null,
        `${boards.length} boards · ${cards.length} cards · ${snapshot.project_notes.length} notes`, snapshot);
      // Older bin entries for things inside this project can never be restored on their own now —
      // they are part of this snapshot. Drop them rather than leave un-restorable rows in the bin.
      this.db.prepare("DELETE FROM trash WHERE project_id=? AND entity_id<>?").run(pid, pid);
    }
    this.db.prepare("DELETE FROM projects WHERE id=?").run(pid);
  }

  // ── project groups (a product/system of related projects that share services) ──
  private membersOf(groupId: string): GroupMember[] {
    return (this.db.prepare("SELECT p.id AS id, p.name AS name, p.ref AS ref, p.framework AS framework, m.role AS m_role, m.app_ref AS m_app FROM project_group_members m JOIN projects p ON m.project_id=p.id WHERE m.group_id=? ORDER BY p.name").all(groupId) as Row[])
      .map((r) => ({ id: r.id as string, name: r.name as string, ref: (r.ref as string) ?? "", role: (r.m_role as string) ?? null, framework: (r.framework as string) ?? null, app: (r.m_app as string) ?? null }));
  }
  async listGroups() {
    const groups = this.db.prepare("SELECT * FROM project_groups ORDER BY updated_at DESC").all() as Row[];
    return groups.map((g) => ({ ...toGroup(g), members: this.membersOf(g.id as string) }));
  }
  async getGroup(gid: string) {
    const g = this.db.prepare("SELECT * FROM project_groups WHERE id=?").get(gid) as Row | undefined;
    return g ? { ...toGroup(g), members: this.membersOf(g.id as string) } : null;
  }
  async createGroup(input: { name: string; description?: string | null }) {
    const ts = now();
    const gid = id();
    this.db.prepare("INSERT INTO project_groups (id,ref,name,description,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .run(gid, this.nextRef("grp"), input.name, input.description ?? null, ts, ts);
    return toGroup(this.db.prepare("SELECT * FROM project_groups WHERE id=?").get(gid) as Row);
  }
  async updateGroup(gid: string, patch: Partial<Pick<ProjectGroup, "name" | "description">>) {
    const cur = await this.getGroup(gid);
    if (!cur) return null;
    this.db.prepare("UPDATE project_groups SET name=?, description=?, updated_at=? WHERE id=?")
      .run(patch.name ?? cur.name, patch.description !== undefined ? patch.description : cur.description, now(), gid);
    return toGroup(this.db.prepare("SELECT * FROM project_groups WHERE id=?").get(gid) as Row);
  }
  async deleteGroup(gid: string) {
    // Detach members first (never orphan a project), then drop the group.
    this.db.prepare("UPDATE projects SET group_id=NULL, group_role=NULL WHERE group_id=?").run(gid);
    this.db.prepare("DELETE FROM project_groups WHERE id=?").run(gid);
  }

  // ── project items (tasks + issues) ──
  /* `app` scopes to one app of a Frappe bench; omitted = the project/bench's own items.
     >>> Passing no `app` returns ONLY unscoped items, so a bench's list is not polluted by
     every app's work — the app picker is what reveals an app's items.
     >>> `allApps` is the ONE deliberate exception, for the board: its To-do lane mirrors the
     backlog so that it "lives in one place", and under the rule above every app-scoped task
     was silently missing from it. The union is safe there because each card/item names its
     app on its face. */
  async listProjectItems(projectId: string, opts?: { kind?: ItemKind; app?: string | null; allApps?: boolean }) {
    const a = opts?.app?.trim() || null;
    const scope = opts?.allApps ? "" : ` AND app_ref ${a ? "=?" : "IS NULL"}`;
    const where = `project_id=?${opts?.kind ? " AND kind=?" : ""}${scope}`;
    const args = [projectId, ...(opts?.kind ? [opts.kind] : []), ...(a && !opts?.allApps ? [a] : [])];
    const rows = this.db.prepare(`SELECT * FROM project_items WHERE ${where} ORDER BY created_at DESC`).all(...args);
    return (rows as Row[]).map(toItem);
  }
  async getProjectItem(iid: string) {
    const r = this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row | undefined;
    return r ? toItem(r) : null;
  }
  async createProjectItem(input: { projectId: string; kind: ItemKind; title: string; body?: string | null; dirRef?: string | null; appRef?: string | null }) {
    const ref = this.nextRef(input.kind === "issue" ? "bug" : input.kind === "improvement" ? "imp" : "task");
    const it: ProjectItem = { id: id(), ref, projectId: input.projectId, kind: input.kind, status: "open", title: input.title, body: input.body ?? null, dirRef: input.dirRef ?? null, appRef: input.appRef?.trim() || null, createdAt: now(), updatedAt: now() };
    this.db.prepare("INSERT INTO project_items (id,ref,project_id,kind,status,title,body,dir_ref,app_ref,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(it.id, it.ref, it.projectId, it.kind, it.status, it.title, it.body, it.dirRef, it.appRef ?? null, it.createdAt, it.updatedAt);
    return it;
  }
  async setProjectItemStatus(iid: string, status: ProjectItem["status"]) {
    const r = this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row | undefined;
    if (!r) return null;
    this.db.prepare("UPDATE project_items SET status=?, updated_at=? WHERE id=?").run(status, now(), iid);
    return toItem(this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row);
  }
  async setProjectItemApp(iid: string, appRef: string | null) {
    const r = this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row | undefined;
    if (!r) return null;
    this.db.prepare("UPDATE project_items SET app_ref=?, updated_at=? WHERE id=?").run(appRef?.trim() || null, now(), iid);
    return toItem(this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row);
  }
  async setProjectItemColumn(iid: string, columnId: string | null) {
    const r = this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row | undefined;
    if (!r) return null;
    this.db.prepare("UPDATE project_items SET column_id=?, updated_at=? WHERE id=?").run(columnId?.trim() || null, now(), iid);
    return toItem(this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row);
  }
  async deleteProjectItem(iid: string) {
    const r = this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row | undefined;
    if (r) this.toTrash("item", iid, `#${r.ref} ${r.title}`, (r.project_id as string) ?? null, r.kind as string, { project_items: [r] });
    this.db.prepare("DELETE FROM project_items WHERE id=?").run(iid);
  }

  // ── project cloud memory ──
  // >>> RULE: memory deletes are SOFT (deleted_at) so a note can be revived — nothing the
  // next session might need is lost for good. `listMemory` shows only live notes.
  async listMemory(projectId: string, app?: string | null) {
    const a = app?.trim() || null;
    const rows = a
      ? this.db.prepare("SELECT * FROM project_memory WHERE project_id=? AND deleted_at IS NULL AND app_ref=? ORDER BY created_at DESC").all(projectId, a)
      : this.db.prepare("SELECT * FROM project_memory WHERE project_id=? AND deleted_at IS NULL AND app_ref IS NULL ORDER BY created_at DESC").all(projectId);
    return (rows as Row[]).map(toMemory);
  }
  async listDeletedMemory(projectId: string) {
    return (this.db.prepare("SELECT * FROM project_memory WHERE project_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC").all(projectId) as Row[]).map(toMemory);
  }
  async addMemory(input: { projectId: string; content: string; author: string; appRef?: string | null }) {
    const m: MemoryEntry = { id: id(), projectId: input.projectId, content: input.content, author: input.author, appRef: input.appRef?.trim() || null, createdAt: now(), deletedAt: null };
    this.db.prepare("INSERT INTO project_memory (id,project_id,content,author,app_ref,created_at) VALUES (?,?,?,?,?,?)")
      .run(m.id, m.projectId, m.content, m.author, m.appRef ?? null, m.createdAt);
    return m;
  }
  async deleteMemory(mid: string) { this.db.prepare("UPDATE project_memory SET deleted_at=? WHERE id=? AND deleted_at IS NULL").run(now(), mid); }
  async reviveMemory(mid: string) { this.db.prepare("UPDATE project_memory SET deleted_at=NULL WHERE id=?").run(mid); }

  // ── roadmap ──
  /* `app` scopes to one app of a Frappe bench; omitted = the project's own roadmap. */
  async listRoadmap(projectId: string, app?: string | null) {
    const a = app?.trim() || null;
    const rows = a
      ? this.db.prepare("SELECT * FROM project_roadmap WHERE project_id=? AND app_ref=? ORDER BY position, created_at").all(projectId, a)
      : this.db.prepare("SELECT * FROM project_roadmap WHERE project_id=? AND app_ref IS NULL ORDER BY position, created_at").all(projectId);
    return (rows as Row[]).map(toRoadmap);
  }
  async addRoadmapItem(input: { projectId: string; title: string; detail?: string | null; status?: RoadmapItem["status"]; appRef?: string | null }) {
    const a = input.appRef?.trim() || null;
    const pos = ((a
      ? this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM project_roadmap WHERE project_id=? AND app_ref=?").get(input.projectId, a)
      : this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM project_roadmap WHERE project_id=? AND app_ref IS NULL").get(input.projectId)) as Row).n as number;
    const r: RoadmapItem = { id: id(), projectId: input.projectId, title: input.title, detail: input.detail ?? null, status: input.status ?? "planned", position: pos, appRef: a, createdAt: now() };
    this.db.prepare("INSERT INTO project_roadmap (id,project_id,title,detail,status,position,app_ref,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(r.id, r.projectId, r.title, r.detail, r.status, r.position, r.appRef ?? null, r.createdAt);
    return r;
  }
  async setRoadmapStatus(rid: string, status: RoadmapItem["status"]) { this.db.prepare("UPDATE project_roadmap SET status=? WHERE id=?").run(status, rid); }
  async deleteRoadmapItem(rid: string) {
    const r = this.db.prepare("SELECT * FROM project_roadmap WHERE id=?").get(rid) as Row | undefined;
    if (r) this.toTrash("roadmap", rid, (r.title as string) || "Roadmap item", (r.project_id as string) ?? null, r.status as string, { project_roadmap: [r] });
    this.db.prepare("DELETE FROM project_roadmap WHERE id=?").run(rid);
  }

  // ── refs (#proj7 / #task34 / #bug34) ──
  async resolveRef(ref: string) {
    const clean = ref.replace(/^#/, "").trim();
    if (clean.startsWith("proj")) {
      const r = this.db.prepare("SELECT * FROM projects WHERE ref=?").get(clean) as Row | undefined;
      return r ? { type: "project" as const, entity: toProject(r) } : null;
    }
    const r = this.db.prepare("SELECT * FROM project_items WHERE ref=?").get(clean) as Row | undefined;
    if (!r) return null;
    const item = toItem(r);
    return { type: item.kind, entity: item };
  }

  // ── AI/human working log ──
  async listLog(projectId: string, limit = 100) {
    return (this.db.prepare("SELECT * FROM project_log WHERE project_id=? ORDER BY created_at DESC LIMIT ?").all(projectId, limit) as Row[]).map(toLog);
  }
  async addLog(input: { projectId: string; actor: string; action: string; sessionId?: string | null }) {
    const e: LogEntry = { id: id(), projectId: input.projectId, actor: input.actor.slice(0, 80), action: input.action.slice(0, 4000), sessionId: input.sessionId ? String(input.sessionId).slice(0, 120) : null, createdAt: now() };
    this.db.prepare("INSERT INTO project_log (id,project_id,actor,action,session_id,created_at) VALUES (?,?,?,?,?,?)").run(e.id, e.projectId, e.actor, e.action, e.sessionId, e.createdAt);
    return e;
  }
  /** Recent human UAT feedback/rework across this project's boards (the human→AI channel). */
  async listHumanFeedback(projectId: string, limit = 20) {
    return (this.db.prepare(
      `SELECT m.card_id, m.kind, m.note, m.created_at, c.title AS card_title, col.board_id
       FROM card_moves m
       JOIN cards c ON m.card_id = c.id
       JOIN board_columns col ON c.column_id = col.id
       JOIN boards b ON col.board_id = b.id
       WHERE b.project_id = ? AND m.by = 'you'
       ORDER BY m.created_at DESC LIMIT ?`,
    ).all(projectId, limit) as Row[]).map((r): HumanFeedback => ({
      cardId: r.card_id as string, cardTitle: r.card_title as string, boardId: r.board_id as string,
      kind: r.kind as "move" | "feedback", note: (r.note as string) ?? null, createdAt: r.created_at as string,
    }));
  }

  // ── project SOP ──
  /* `app` scopes to one app of a Frappe bench; omitted/null = the project's own SOP.
     >>> Steps are numbered WITHIN their scope, so each app's list reads #1, #2, … of its own. */
  async listSop(projectId: string, app?: string | null) {
    const a = app?.trim() || null;
    const rows = a
      ? this.db.prepare("SELECT * FROM project_sop WHERE project_id=? AND app_ref=? ORDER BY position").all(projectId, a)
      : this.db.prepare("SELECT * FROM project_sop WHERE project_id=? AND app_ref IS NULL ORDER BY position").all(projectId);
    return (rows as Row[]).map(toSop);
  }
  async addSopStep(input: { projectId: string; text: string; dirRef?: string | null; skillRef?: string | null; appRef?: string | null }) {
    const a = input.appRef?.trim() || null;
    const pos = (a
      ? this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM project_sop WHERE project_id=? AND app_ref=?").get(input.projectId, a)
      : this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM project_sop WHERE project_id=? AND app_ref IS NULL").get(input.projectId)) as Row;
    // >>> A SOP step is often a long standing instruction (a pasted prompt, a checklist with code).
    // The old 1000-char cap SILENTLY truncated it on save — text the user typed simply vanished.
    // Use the same generous limit as other rich bodies so a real step survives intact.
    const s: SopStep = { id: id(), projectId: input.projectId, position: pos.n as number, text: input.text.slice(0, SOP_MAX_TEXT), dirRef: input.dirRef ?? null, skillRef: input.skillRef ?? null, appRef: a, createdAt: now() };
    this.db.prepare("INSERT INTO project_sop (id,project_id,position,text,dir_ref,skill_ref,app_ref,created_at) VALUES (?,?,?,?,?,?,?,?)").run(s.id, s.projectId, s.position, s.text, s.dirRef, s.skillRef, s.appRef, s.createdAt);
    return s;
  }
  /** Edit a step in place (text / dirRef / skillRef) — a SOP is refined over time. */
  async updateSopStep(sid: string, patch: { text?: string; dirRef?: string | null; skillRef?: string | null }) {
    const cur = this.db.prepare("SELECT * FROM project_sop WHERE id=?").get(sid) as Row | undefined;
    if (!cur) return null;
    const text = patch.text !== undefined ? patch.text.slice(0, SOP_MAX_TEXT) : (cur.text as string);
    const dirRef = patch.dirRef !== undefined ? patch.dirRef : ((cur.dir_ref as string) ?? null);
    const skillRef = patch.skillRef !== undefined ? patch.skillRef : ((cur.skill_ref as string) ?? null);
    this.db.prepare("UPDATE project_sop SET text=?, dir_ref=?, skill_ref=? WHERE id=?").run(text, dirRef, skillRef, sid);
    return toSop(this.db.prepare("SELECT * FROM project_sop WHERE id=?").get(sid) as Row);
  }
  async deleteSopStep(sid: string) {
    const r = this.db.prepare("SELECT * FROM project_sop WHERE id=?").get(sid) as Row | undefined;
    if (r) this.toTrash("sop", sid, `SOP step: ${String(r.text ?? "").replace(/<[^>]*>/g, " ").trim().slice(0, 80)}`, (r.project_id as string) ?? null, `step ${(r.position as number) + 1}`, { project_sop: [r] });
    this.db.prepare("DELETE FROM project_sop WHERE id=?").run(sid);
  }

  // ── notes ──────────────────────────────────────────────────────────────────
  async listNotes(projectId: string, app?: string | null) {
    const a = app?.trim() || null;
    const rows = this.db.prepare(`SELECT * FROM project_notes WHERE project_id=? AND app_ref ${a ? "=?" : "IS NULL"} ORDER BY pinned DESC, updated_at DESC`)
      .all(projectId, ...(a ? [a] : []));
    return (rows as Row[]).map(toNote);
  }
  async findNote(nid: string) {
    const r = this.db.prepare("SELECT * FROM project_notes WHERE id=?").get(nid) as Row | undefined;
    return r ? toNote(r) : null;
  }
  async createNote(input: { projectId: string; title: string; content: string; appRef?: string | null; format?: "doc" | "md"; doc?: NoteDoc | null; tags?: string[] }) {
    const n: Note = {
      id: id(), projectId: input.projectId, appRef: input.appRef?.trim() || null,
      title: input.title, content: input.content,
      format: input.format === "doc" ? "doc" : "md", doc: input.doc ?? null,
      header: null, footer: null, pageNumbers: false, tags: input.tags ?? [],
      pinned: false, createdAt: now(), updatedAt: now(),
    };
    this.db.prepare("INSERT INTO project_notes (id,project_id,app_ref,title,content,format,doc_json,header,footer,tags,pinned,created_at,updated_at) VALUES (?,?,?,?,?,?,?,NULL,NULL,?,0,?,?)")
      .run(n.id, n.projectId, n.appRef, n.title, n.content, n.format, n.doc ? JSON.stringify(n.doc) : null, JSON.stringify(n.tags), n.createdAt, n.updatedAt);
    return n;
  }
  async updateNote(nid: string, patch: { title?: string; content?: string; pinned?: boolean; doc?: NoteDoc | null; header?: string | null; footer?: string | null; tags?: string[]; pageNumbers?: boolean }) {
    const cur = this.db.prepare("SELECT * FROM project_notes WHERE id=?").get(nid) as Row | undefined;
    if (!cur) return null;
    // >>> `format` is deliberately NOT patchable — it is chosen at creation and locked.
    const title = patch.title !== undefined ? patch.title : (cur.title as string);
    const content = patch.content !== undefined ? patch.content : (cur.content as string);
    const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : (cur.pinned as number);
    const docJson = patch.doc !== undefined ? (patch.doc ? JSON.stringify(patch.doc) : null) : ((cur.doc_json as string) ?? null);
    const header = patch.header !== undefined ? patch.header : ((cur.header as string) ?? null);
    const footer = patch.footer !== undefined ? patch.footer : ((cur.footer as string) ?? null);
    const tags = patch.tags !== undefined ? JSON.stringify(patch.tags) : ((cur.tags as string) ?? "[]");
    const pageNums = patch.pageNumbers !== undefined ? (patch.pageNumbers ? 1 : 0) : (cur.page_numbers as number);
    this.db.prepare("UPDATE project_notes SET title=?, content=?, pinned=?, doc_json=?, header=?, footer=?, tags=?, page_numbers=?, updated_at=? WHERE id=?")
      .run(title, content, pinned, docJson, header, footer, tags, pageNums, now(), nid);
    return toNote(this.db.prepare("SELECT * FROM project_notes WHERE id=?").get(nid) as Row);
  }
  async deleteNote(nid: string) {
    const r = this.db.prepare("SELECT * FROM project_notes WHERE id=?").get(nid) as Row | undefined;
    if (!r) return;
    this.toTrash("note", nid, (r.title as string) || "Note", (r.project_id as string) ?? null, null, { project_notes: [r] });
    this.db.prepare("DELETE FROM project_notes WHERE id=?").run(nid);
  }

  /* ── the BIN ──────────────────────────────────────────────────────────────
     Deleting SNAPSHOTS the entity's raw rows here; restore re-inserts them with their original
     ids, so the thing reappears exactly where it was (same lane + position, same parent). Table
     names are internal constants, never user input. */
  private toTrash(kind: TrashEntry["kind"], entityId: string, label: string, projectId: string | null, origin: string | null, snapshot: Record<string, Row[]>) {
    this.db.prepare("INSERT INTO trash (id,kind,entity_id,project_id,label,origin,snapshot,deleted_by,deleted_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(id(), kind, entityId, projectId, label.slice(0, 300), origin, JSON.stringify(snapshot), "you", now());
  }
  private rows(table: string, where: string, ...args: unknown[]): Row[] {
    return this.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...(args as never[])) as Row[];
  }
  /*
    >>> NEVER `INSERT OR REPLACE`: project_assets is UNIQUE(project_id, folder, name), so restoring
    a binned file whose slot has since been refilled would DELETE the live file to make room —
    destroying newer work to undo an older delete. A plain INSERT surfaces the collision instead,
    and restoreTrash turns it into a message the person can act on.
  */
  private reinsert(table: string, row: Row) {
    const cols = Object.keys(row);
    this.db.prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
      .run(...(cols.map((c) => row[c]) as never[]));
  }
  async listTrash(limit = 200) {
    return (this.db.prepare("SELECT * FROM trash ORDER BY deleted_at DESC LIMIT ?").all(Math.min(limit, 500)) as Row[]).map(toTrash);
  }
  async restoreTrash(tid: string) {
    const t = this.db.prepare("SELECT * FROM trash WHERE id=?").get(tid) as Row | undefined;
    if (!t) return null;
    const snap = JSON.parse(t.snapshot as string) as Record<string, Row[]>;
    // Parents before children (a board's columns before its cards), so foreign keys resolve.
    const order = ["projects", "boards", "board_columns", "cards", "card_moves", "flows", "project_docs", "project_notes", "project_sop", "project_items", "project_roadmap", "project_memory", "project_log", "project_assets", "drive_nodes", "app_connections"];
    const tables = [...order.filter((t2) => snap[t2]), ...Object.keys(snap).filter((t2) => !order.includes(t2))];
    /*
      >>> ALL OR NOTHING. A restore that fails halfway — the parent board was purged, or something
      newer now occupies a unique slot — used to leave a half-restored entity behind AND a 500 with
      no explanation. Inside a transaction the database is untouched on failure, so the bin entry
      survives and the person is told what is in the way.
    */
    this.db.exec("BEGIN");
    try {
      for (const table of tables) for (const row of snap[table] ?? []) this.reinsert(table, row);
      this.db.prepare("DELETE FROM trash WHERE id=?").run(tid);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw new RestoreBlocked(explainRestoreFailure(e, t));
    }
    return toTrash(t);
  }
  /** Object-store keys held by a snapshot (asset rows + drive files) — deleted only on purge. */
  private keysIn(snapshotJson: string): string[] {
    try {
      const snap = JSON.parse(snapshotJson) as Record<string, Row[]>;
      return Object.values(snap).flat().map((r) => (r?.object_key as string) || "").filter(Boolean);
    } catch { return []; }
  }
  /*
    >>> A key may be SHARED with something still alive. An asset's object key is derived from its
    folder + name, so re-uploading a file under the same name reuses the very key a binned entry
    still remembers. Purging that entry would then delete the LIVE file's bytes. Anything another
    row still points at is therefore never handed back for deletion.
  */
  private unreferenced(keys: string[]): string[] {
    return keys.filter((k) => {
      const a = this.db.prepare("SELECT 1 FROM project_assets WHERE object_key=? LIMIT 1").get(k);
      const d = this.db.prepare("SELECT 1 FROM drive_nodes WHERE object_key=? LIMIT 1").get(k);
      const t = this.db.prepare("SELECT 1 FROM trash WHERE snapshot LIKE ? LIMIT 1").get(`%${k}%`);
      return !a && !d && !t;
    });
  }
  async purgeTrash(tid: string) {
    const t = this.db.prepare("SELECT * FROM trash WHERE id=?").get(tid) as Row | undefined;
    const keys = t ? this.keysIn(t.snapshot as string) : [];
    this.db.prepare("DELETE FROM trash WHERE id=?").run(tid);   // delete FIRST, then ask what is still referenced
    return this.unreferenced(keys);
  }
  async emptyTrash() {
    const keys = (this.db.prepare("SELECT snapshot FROM trash").all() as Row[]).flatMap((r) => this.keysIn(r.snapshot as string));
    this.db.prepare("DELETE FROM trash").run();
    return this.unreferenced(keys);
  }

  /*
    ── app-wise connections (a Frappe bench only) ────────────────────────────────────────────────
    One row is a directed statement — "app X of this bench works with project Y" — and it is READ
    from BOTH ends. Storing the mirror image as a second row would only create two records that can
    disagree; querying from the other side costs nothing and can never drift.
  */
  private connectionView(r: Row, self: string): AppConnectionView | null {
    const c = toAppConnection(r);
    const inbound = c.projectId !== self;
    const farId = inbound ? c.projectId : c.connectedId;
    const far = this.db.prepare("SELECT name, ref, framework, root_path, frappe_app, bench_path FROM projects WHERE id=?").get(farId) as Row | undefined;
    if (!far) return null;                       // the far end is gone — the connection means nothing
    // The folder to actually OPEN — resolved exactly as lib/connections.ts does it, so the screen
    // and the AI's briefing never quote two different paths for the same connection.
    const farApp = inbound ? c.appRef : c.connectedApp;
    const farBench = (far.bench_path as string) || ((far.framework as string) === "frappe" ? (far.root_path as string) : null);
    const rootPath = farApp && farBench
      ? `${String(farBench).replace(/[/\\]+$/, "")}/apps/${farApp}`
      : (far.root_path as string) ?? null;
    const view: AppConnectionView = {
      ...c, inbound,
      otherName: (far.name as string) ?? "(unknown)",
      otherRef: (far.ref as string) ?? "",
      otherFramework: (far.framework as string) ?? null,
      otherRootPath: rootPath,
    };
    if (inbound) { view.ownerName = view.otherName; view.ownerRef = view.otherRef; }
    return view;
  }
  async listAppConnections(projectId: string, app?: string | null) {
    const a = app?.trim() || null;
    const owned = a
      ? this.rows("app_connections", "project_id=? AND app_ref=?", projectId, a)
      : this.rows("app_connections", "project_id=?", projectId);
    /*
      Who points AT us. When an APP is in scope, "at us" means at THAT app (connected_app) or at the
      project as a whole (connected_app = ''). Without this the filter leaked: every app of a bench
      saw every other app's connections, because a same-bench row has project_id = connected_id.
    */
    const inbound = a
      ? this.rows("app_connections", "connected_id=? AND (connected_app=? OR connected_app='')", projectId, a)
      : this.rows("app_connections", "connected_id=?", projectId);
    /*
      >>> DEDUPE BY ROW ID. A connection from one app of this bench to ANOTHER app of the same bench
      satisfies both queries — project_id and connected_id are the same project — so it came back
      twice, and the AI's briefing listed it twice. One row is one connection, whichever query found it.
    */
    const seen = new Set<string>();
    return [...owned, ...inbound]
      .filter((r) => { const k = r.id as string; if (seen.has(k)) return false; seen.add(k); return true; })
      .map((r) => this.connectionView(r, projectId))
      .filter((v): v is AppConnectionView => v !== null)
      .sort((x, y) => (x.inbound === y.inbound ? x.otherName.localeCompare(y.otherName) : x.inbound ? 1 : -1));
  }
  async addAppConnection(input: { projectId: string; appRef: string; connectedId: string; connectedApp?: string | null; role?: string | null; note?: string | null }) {
    const c: AppConnection = {
      id: id(), projectId: input.projectId, appRef: input.appRef, connectedId: input.connectedId,
      connectedApp: input.connectedApp || null, role: input.role ?? null, note: input.note ?? null,
      createdAt: now(), updatedAt: now(),
    };
    this.db.prepare("INSERT INTO app_connections (id,project_id,app_ref,connected_id,connected_app,role,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
            // >>> '' not NULL — see the schema: a NULL slips past UNIQUE and duplicates freely.
      .run(c.id, c.projectId, c.appRef, c.connectedId, c.connectedApp ?? "", c.role, c.note, c.createdAt, c.updatedAt);
    return c;
  }
  async updateAppConnection(cid: string, patch: { role?: string | null; note?: string | null }) {
    const cur = this.db.prepare("SELECT * FROM app_connections WHERE id=?").get(cid) as Row | undefined;
    if (!cur) return null;
    const role = patch.role !== undefined ? patch.role : ((cur.role as string) ?? null);
    const note = patch.note !== undefined ? patch.note : ((cur.note as string) ?? null);
    this.db.prepare("UPDATE app_connections SET role=?, note=?, updated_at=? WHERE id=?").run(role, note, now(), cid);
    return toAppConnection(this.db.prepare("SELECT * FROM app_connections WHERE id=?").get(cid) as Row);
  }
  async deleteAppConnection(cid: string) {
    const r = this.db.prepare("SELECT * FROM app_connections WHERE id=?").get(cid) as Row | undefined;
    if (r) {
      const far = this.db.prepare("SELECT name FROM projects WHERE id=?").get(r.connected_id) as Row | undefined;
      this.toTrash("connection", cid, `${r.app_ref} → ${(far?.name as string) ?? "a project"}`, (r.project_id as string) ?? null,
        (r.role as string) ?? null, { app_connections: [r] });
    }
    this.db.prepare("DELETE FROM app_connections WHERE id=?").run(cid);
  }

  /*
    ── raw snapshot (migration only) ─────────────────────────────────────────────────────────────
    >>> NOT part of DataStore. Moving a workspace between database backends needs whole rows, not
    domain objects — ids, timestamps and all — and DataStore is deliberately domain-shaped so a
    document backend could implement it. See lib/migrate.ts. Table names come from the schema, never
    from a caller, so the interpolation below is over a fixed vocabulary.
  */
  async rawTables(): Promise<string[]> {
    return (this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Row[]).map((r) => r.name as string);
  }
  private assertTable(table: string) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(table)) throw new Error(`refusing an unrecognised table name: ${table}`);
  }
  async rawRead(table: string, offset: number, limit: number): Promise<Row[]> {
    this.assertTable(table);
    try { return this.db.prepare(`SELECT * FROM ${table} LIMIT ? OFFSET ?`).all(limit, offset) as Row[]; }
    catch { return []; }        // a table this database doesn't have yet
  }
  async rawWrite(table: string, rows: Row[]): Promise<void> {
    this.assertTable(table);
    for (const row of rows) {
      const cols = Object.keys(row);
      if (!cols.length) continue;
      this.db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
        .run(...(cols.map((c) => row[c]) as never[]));
    }
  }
  async rawCount(table: string): Promise<number> {
    this.assertTable(table);
    try { return Number((this.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as Row).n ?? 0); }
    catch { return 0; }
  }

  // ── asset folders ──
  async listFolders(projectId: string) {
    return (this.db.prepare("SELECT * FROM project_folders WHERE project_id=? ORDER BY path").all(projectId) as Row[]).map(toFolder);
  }
  async createFolder(input: { projectId: string; path: string }) {
    const f: AssetFolder = { id: id(), projectId: input.projectId, path: input.path, createdAt: now() };
    this.db.prepare("INSERT OR IGNORE INTO project_folders (id,project_id,path,created_at) VALUES (?,?,?,?)").run(f.id, f.projectId, f.path, f.createdAt);
    return toFolder(this.db.prepare("SELECT * FROM project_folders WHERE project_id=? AND path=?").get(input.projectId, input.path) as Row);
  }
  async deleteFolder(fid: string) {
    // >>> RESTRICTION: system default folders (assets/icons/live-codebase/mind-map)
    // are permanent — never delete one, even if asked. Its assets are left intact.
    const r = this.db.prepare("SELECT path FROM project_folders WHERE id=?").get(fid) as Row | undefined;
    if (r && isDefaultFolder(r.path as string)) return;
    this.db.prepare("DELETE FROM project_folders WHERE id=?").run(fid);
  }

  // ── assets ──
  async listAssets(projectId: string, folder?: string, app?: string | null) {
    // App-scoped like docs/memory: a given app's assets when `app` is set, else the bench's (app_ref NULL).
    const a = app?.trim() || null;
    const where = `project_id=?${folder ? " AND folder=?" : ""} AND app_ref ${a ? "=?" : "IS NULL"}`;
    const args = [projectId, ...(folder ? [folder] : []), ...(a ? [a] : [])];
    const rows = this.db.prepare(`SELECT * FROM project_assets WHERE ${where} ORDER BY created_at DESC`).all(...args);
    return (rows as Row[]).map(toAsset);
  }
  async getAsset(aid: string) { const r = this.db.prepare("SELECT * FROM project_assets WHERE id=?").get(aid) as Row | undefined; return r ? toAsset(r) : null; }
  /**
   * >>> WHY id-stable: re-uploading a file (a new logo) must KEEP the same asset
   * id so every reference to it (project.logoAssetId, icon configs) stays valid.
   * So we upsert on (project_id, folder, name): update the existing row's bytes +
   * updated_at, or insert a fresh one.
   */
  async upsertAsset(input: { projectId: string; folder: string; name: string; key: string; contentType: string; size: number; appRef?: string | null }) {
    const ts = now();
    const a = input.appRef?.trim() || null;
    // Uniqueness now includes app_ref, so the same filename can exist per app.
    const existing = this.db.prepare(`SELECT * FROM project_assets WHERE project_id=? AND folder=? AND name=? AND app_ref ${a ? "=?" : "IS NULL"}`)
      .get(input.projectId, input.folder, input.name, ...(a ? [a] : [])) as Row | undefined;
    if (existing) {
      this.db.prepare("UPDATE project_assets SET object_key=?, content_type=?, size=?, updated_at=? WHERE id=?")
        .run(input.key, input.contentType, input.size, ts, existing.id);
      return toAsset(this.db.prepare("SELECT * FROM project_assets WHERE id=?").get(existing.id) as Row);
    }
    const aid = id();
    this.db.prepare("INSERT INTO project_assets (id,project_id,folder,name,object_key,content_type,size,tags,app_ref,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'[]',?,?,?)")
      .run(aid, input.projectId, input.folder, input.name, input.key, input.contentType, input.size, a, ts, ts);
    return toAsset(this.db.prepare("SELECT * FROM project_assets WHERE id=?").get(aid) as Row);
  }
  async updateAsset(aid: string, patch: { tags?: string[] }) {
    const cur = await this.getAsset(aid);
    if (!cur) return null;
    this.db.prepare("UPDATE project_assets SET tags=?, updated_at=? WHERE id=?").run(JSON.stringify(patch.tags ?? cur.tags), now(), aid);
    return this.getAsset(aid);
  }
  async moveAsset(aid: string, toFolder: string, newKey: string) {
    const cur = await this.getAsset(aid);
    if (!cur) return null;
    this.db.prepare("UPDATE project_assets SET folder=?, object_key=?, updated_at=? WHERE id=?").run(toFolder, newKey, now(), aid);
    return this.getAsset(aid);
  }
  async deleteAsset(aid: string) {
    // >>> The OBJECT BYTES are deliberately NOT removed here — they stay until the bin entry is
    // purged, so a restored asset still resolves to its file.
    const r = this.db.prepare("SELECT * FROM project_assets WHERE id=?").get(aid) as Row | undefined;
    if (r) this.toTrash("asset", aid, (r.name as string) || "Asset", (r.project_id as string) ?? null, `${r.folder}${r.app_ref ? ` · ${r.app_ref}` : ""}`, { project_assets: [r] });
    this.db.prepare("DELETE FROM project_assets WHERE id=?").run(aid);
  }
  async setProjectLogo(projectId: string, assetId: string | null) { this.db.prepare("UPDATE projects SET logo_asset_id=? WHERE id=?").run(assetId, projectId); }
  async setProjectPalette(projectId: string, palette: PaletteColor[]) { this.db.prepare("UPDATE projects SET palette_json=? WHERE id=?").run(JSON.stringify(palette), projectId); }
  async setProjectStructure(projectId: string, structure: StructureDoc | null) {
    this.db.prepare("UPDATE projects SET structure_json=?, updated_at=? WHERE id=?").run(structure ? JSON.stringify(structure) : null, now(), projectId);
    return this.getProject(projectId);
  }

  // ── icon configs ──
  async listIconConfig(projectId: string) {
    return (this.db.prepare("SELECT * FROM project_icons WHERE project_id=? ORDER BY scope, key").all(projectId) as Row[]).map(toIcon);
  }
  async setIconConfig(input: { projectId: string; scope: IconConfig["scope"]; key: string; assetId: string }) {
    this.db.prepare("INSERT INTO project_icons (id,project_id,scope,key,asset_id) VALUES (?,?,?,?,?) ON CONFLICT(project_id,scope,key) DO UPDATE SET asset_id=excluded.asset_id")
      .run(id(), input.projectId, input.scope, input.key, input.assetId);
    return toIcon(this.db.prepare("SELECT * FROM project_icons WHERE project_id=? AND scope=? AND key=?").get(input.projectId, input.scope, input.key) as Row);
  }
  async deleteIconConfig(iid: string) { this.db.prepare("DELETE FROM project_icons WHERE id=?").run(iid); }

  /*
    ── the marks a person put on a `.claude` session (that folder itself is read-only) ──
    >>> A row lives while ANY mark is set. Clearing the last one deletes it, so an untouched
    session leaves no trace and simply shows its uuid — `mark()` is the single place that rule
    is enforced, for both the name and the star.
  */
  async listClaudeSessionMarks() {
    return (this.db.prepare("SELECT * FROM claude_session_names ORDER BY updated_at DESC").all() as Row[]).map(toSessionMark);
  }
  private mark(sid: string, patch: { name?: string | null; starred?: boolean }) {
    const cur = this.db.prepare("SELECT * FROM claude_session_names WHERE session_id=?").get(sid) as Row | undefined;
    const name = patch.name !== undefined ? (patch.name?.trim() || "") : ((cur?.name as string) ?? "");
    const starred = patch.starred !== undefined ? patch.starred : !!(cur?.starred as number);
    if (!name && !starred) { this.db.prepare("DELETE FROM claude_session_names WHERE session_id=?").run(sid); return null; }
    this.db.prepare("INSERT INTO claude_session_names (id,session_id,name,starred,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET name=excluded.name, starred=excluded.starred, updated_at=excluded.updated_at")
      .run(id(), sid, name, starred ? 1 : 0, now());
    return toSessionMark(this.db.prepare("SELECT * FROM claude_session_names WHERE session_id=?").get(sid) as Row);
  }
  async setClaudeSessionName(sid: string, name: string | null) { return this.mark(sid, { name }); }
  async setClaudeSessionStar(sid: string, starred: boolean) { return this.mark(sid, { starred }); }

  // ── per-library cheatsheets ──
  async listCheatsheets(projectId: string) {
    return (this.db.prepare("SELECT * FROM project_cheatsheets WHERE project_id=? ORDER BY library").all(projectId) as Row[]).map(toCheatsheet);
  }
  async getCheatsheet(projectId: string, library: string) {
    const r = this.db.prepare("SELECT * FROM project_cheatsheets WHERE project_id=? AND library=?").get(projectId, library) as Row | undefined;
    return r ? toCheatsheet(r) : null;
  }
  async setCheatsheet(input: { projectId: string; library: string; content: string; version?: string | null }) {
    this.db.prepare("INSERT INTO project_cheatsheets (id,project_id,library,content,version,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(project_id,library) DO UPDATE SET content=excluded.content, version=excluded.version, updated_at=excluded.updated_at")
      .run(id(), input.projectId, input.library, input.content, input.version ?? null, now());
    return toCheatsheet(this.db.prepare("SELECT * FROM project_cheatsheets WHERE project_id=? AND library=?").get(input.projectId, input.library) as Row);
  }
  async deleteCheatsheet(cid: string) { this.db.prepare("DELETE FROM project_cheatsheets WHERE id=?").run(cid); }

  // ── authored documentation ──
  async listDocs(projectId: string, kind?: "dev" | "user", app?: string | null) {
    const a = app?.trim() || null;
    const where = `project_id=?${kind ? " AND kind=?" : ""} AND app_ref ${a ? "=?" : "IS NULL"}`;
    const args = [projectId, ...(kind ? [kind] : []), ...(a ? [a] : [])];
    const rows = this.db.prepare(`SELECT * FROM project_docs WHERE ${where} ORDER BY ${kind ? "title" : "kind, title"}`).all(...args);
    return (rows as Row[]).map(toDoc);
  }
  async getDoc(did: string) { const r = this.db.prepare("SELECT * FROM project_docs WHERE id=?").get(did) as Row | undefined; return r ? toDoc(r) : null; }
  async createDoc(input: { projectId: string; kind: "dev" | "user"; title: string; content: string; appRef?: string | null }) {
    const d: Doc = { id: id(), projectId: input.projectId, kind: input.kind, title: input.title, content: input.content, appRef: input.appRef?.trim() || null, updatedAt: now() };
    this.db.prepare("INSERT INTO project_docs (id,project_id,kind,title,content,app_ref,updated_at) VALUES (?,?,?,?,?,?,?)").run(d.id, d.projectId, d.kind, d.title, d.content, d.appRef ?? null, d.updatedAt);
    return d;
  }
  async updateDoc(did: string, patch: { title?: string; content?: string }) {
    const cur = await this.getDoc(did); if (!cur) return null;
    this.db.prepare("UPDATE project_docs SET title=?, content=?, updated_at=? WHERE id=?").run(patch.title ?? cur.title, patch.content ?? cur.content, now(), did);
    return this.getDoc(did);
  }
  async deleteDoc(did: string) {
    const r = this.db.prepare("SELECT * FROM project_docs WHERE id=?").get(did) as Row | undefined;
    if (r) this.toTrash("doc", did, (r.title as string) || "Doc", (r.project_id as string) ?? null, `${r.kind} doc`, { project_docs: [r] });
    this.db.prepare("DELETE FROM project_docs WHERE id=?").run(did);
  }

  // ── Drive (workspace file manager) ──
  async listDrive(parentId: string | null) {
    const rows = parentId == null
      ? this.db.prepare("SELECT * FROM drive_nodes WHERE parent_id IS NULL ORDER BY kind='file', name COLLATE NOCASE").all()
      : this.db.prepare("SELECT * FROM drive_nodes WHERE parent_id = ? ORDER BY kind='file', name COLLATE NOCASE").all(parentId);
    return (rows as Row[]).map(toDrive);
  }
  async searchDrive(query: string, limit = 200) {
    // Escape LIKE wildcards so a query like "50%" or "a_b" matches literally
    // (not as pattern metacharacters) — the term is still a parameter, never interpolated.
    const like = `%${query.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
    return (this.db.prepare("SELECT * FROM drive_nodes WHERE name LIKE ? ESCAPE '\\' ORDER BY kind='file', name COLLATE NOCASE LIMIT ?").all(like, limit) as Row[]).map(toDrive);
  }
  async getDriveNode(nid: string) { const r = this.db.prepare("SELECT * FROM drive_nodes WHERE id=?").get(nid) as Row | undefined; return r ? toDrive(r) : null; }
  async drivePath(nid: string) {
    const out: DriveNode[] = [];
    let cur = await this.getDriveNode(nid);
    while (cur) { out.unshift(cur); cur = cur.parentId ? await this.getDriveNode(cur.parentId) : null; if (out.length > 50) break; }
    return out;
  }
  async driveSubtree(nid: string) {
    const out: DriveNode[] = []; const stack = [nid];
    while (stack.length) {
      const node = await this.getDriveNode(stack.pop()!);
      if (!node) continue;
      out.push(node);
      for (const r of this.db.prepare("SELECT id FROM drive_nodes WHERE parent_id=?").all(node.id) as Row[]) stack.push(r.id as string);
      if (out.length > 5000) break;
    }
    return out;
  }
  async createDriveFolder(input: { parentId: string | null; name: string; color?: string | null; addedBy?: string }) {
    const n: DriveNode = { id: id(), parentId: input.parentId, kind: "folder", name: input.name, objectKey: null, contentType: null, size: 0, color: input.color ?? null, addedBy: input.addedBy ?? "you", createdAt: now(), updatedAt: now() };
    this.db.prepare("INSERT INTO drive_nodes (id,parent_id,kind,name,object_key,content_type,size,color,added_by,created_at,updated_at) VALUES (?,?,'folder',?,NULL,NULL,0,?,?,?,?)")
      .run(n.id, n.parentId, n.name, n.color, n.addedBy, n.createdAt, n.updatedAt);
    return n;
  }
  async upsertDriveFile(input: { parentId: string | null; name: string; contentType: string; size: number; addedBy?: string }) {
    const existing = (input.parentId == null
      ? this.db.prepare("SELECT * FROM drive_nodes WHERE parent_id IS NULL AND name=? AND kind='file'").get(input.name)
      : this.db.prepare("SELECT * FROM drive_nodes WHERE parent_id=? AND name=? AND kind='file'").get(input.parentId, input.name)) as Row | undefined;
    if (existing) {
      // >>> WHY key stays: the object key is drive/{id} (keyed by NODE id, not name),
      // so a re-upload / rename can never collide with another file's bytes.
      this.db.prepare("UPDATE drive_nodes SET content_type=?, size=?, updated_at=? WHERE id=?").run(input.contentType, input.size, now(), existing.id);
      return toDrive(this.db.prepare("SELECT * FROM drive_nodes WHERE id=?").get(existing.id) as Row);
    }
    const nid = id();
    this.db.prepare("INSERT INTO drive_nodes (id,parent_id,kind,name,object_key,content_type,size,color,added_by,created_at,updated_at) VALUES (?,?,'file',?,?,?,?,NULL,?,?,?)")
      .run(nid, input.parentId, input.name, `drive/${nid}`, input.contentType, input.size, input.addedBy ?? "you", now(), now());
    return toDrive(this.db.prepare("SELECT * FROM drive_nodes WHERE id=?").get(nid) as Row);
  }
  async updateDriveNode(nid: string, patch: { name?: string; color?: string | null; parentId?: string | null }) {
    const cur = await this.getDriveNode(nid); if (!cur) return null;
    this.db.prepare("UPDATE drive_nodes SET name=?, color=?, parent_id=?, updated_at=? WHERE id=?")
      .run(patch.name ?? cur.name, patch.color !== undefined ? patch.color : cur.color, patch.parentId !== undefined ? patch.parentId : cur.parentId, now(), nid);
    return this.getDriveNode(nid);
  }
  async deleteDriveNode(nid: string) {
    // Snapshot the WHOLE subtree (root first, so parents restore before their children) and keep
    // every file's bytes until purge.
    const ids: string[] = []; const stack = [nid];
    while (stack.length && ids.length < 5000) {
      const cur = stack.shift()!;
      ids.push(cur);
      for (const c of this.db.prepare("SELECT id FROM drive_nodes WHERE parent_id=?").all(cur) as Row[]) stack.push(c.id as string);
    }
    const rows = ids.map((i) => this.db.prepare("SELECT * FROM drive_nodes WHERE id=?").get(i) as Row | undefined).filter(Boolean) as Row[];
    if (rows.length) {
      const root = rows[0];
      const files = rows.filter((r) => r.kind === "file").length;
      this.toTrash("drive", nid, (root.name as string) || "Drive item", null,
        root.kind === "folder" ? `folder · ${rows.length - 1} inside` : `${files ? "file" : "item"}`, { drive_nodes: rows });
    }
    this.db.prepare("DELETE FROM drive_nodes WHERE id=?").run(nid);
  }

  // ── flows ──
  async listFlows(projectId?: string) {
    const rows = projectId
      ? this.db.prepare("SELECT * FROM flows WHERE project_id=? ORDER BY updated_at DESC").all(projectId)
      : this.db.prepare("SELECT * FROM flows ORDER BY updated_at DESC").all();
    return (rows as Row[]).map(toFlow);
  }
  async getFlow(fid: string) {
    const r = this.db.prepare("SELECT * FROM flows WHERE id=?").get(fid) as Row | undefined;
    return r ? toFlow(r) : null;
  }
  async createFlow(input: { projectId?: string | null; title: string; kind: FlowKind; scene: string }) {
    const f: Flow = { id: id(), projectId: input.projectId ?? null, title: input.title, kind: input.kind, scene: input.scene, createdAt: now(), updatedAt: now() };
    this.db.prepare("INSERT INTO flows (id,project_id,title,kind,scene,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(f.id, f.projectId, f.title, f.kind, f.scene, f.createdAt, f.updatedAt);
    return f;
  }
  async updateFlow(fid: string, patch: Partial<Pick<Flow, "title" | "kind" | "scene">>) {
    const cur = await this.getFlow(fid);
    if (!cur) return null;
    this.db.prepare("UPDATE flows SET title=?, kind=?, scene=?, updated_at=? WHERE id=?")
      .run(patch.title ?? cur.title, patch.kind ?? cur.kind, patch.scene ?? cur.scene, now(), fid);
    return this.getFlow(fid);
  }
  async deleteFlow(fid: string) {
    const r = this.db.prepare("SELECT * FROM flows WHERE id=?").get(fid) as Row | undefined;
    if (r) this.toTrash("flow", fid, (r.title as string) || "Mind-map", (r.project_id as string) ?? null, r.kind as string, { flows: [r] });
    this.db.prepare("DELETE FROM flows WHERE id=?").run(fid);
  }

  // ── boards ──
  async listBoards(projectId?: string) {
    const rows = projectId
      ? this.db.prepare("SELECT * FROM boards WHERE project_id=? ORDER BY updated_at DESC").all(projectId)
      : this.db.prepare("SELECT * FROM boards ORDER BY updated_at DESC").all();
    return (rows as Row[]).map(toBoard);
  }
  async getBoard(bid: string) {
    const b = this.db.prepare("SELECT * FROM boards WHERE id=?").get(bid) as Row | undefined;
    if (!b) return null;
    const columns = (this.db.prepare("SELECT * FROM board_columns WHERE board_id=? ORDER BY position").all(bid) as Row[]).map(toColumn);
    const cards = (this.db.prepare(
      // LEFT JOIN the 'move' count so each card carries its shift tally in one query.
      `SELECT c.*, (SELECT COUNT(*) FROM card_moves m WHERE m.card_id=c.id AND m.kind='move') AS move_count
       FROM cards c JOIN board_columns col ON c.column_id=col.id WHERE col.board_id=? ORDER BY c.position`,
    ).all(bid) as Row[]).map((r) => ({ ...toCard(r), moveCount: (r.move_count as number) ?? 0 }));
    return { ...toBoard(b), columns, cards };
  }
  async createBoard(input: { projectId?: string | null; title: string }) {
    const bid = this.createBoardFor(input.projectId ?? null, input.title);
    return toBoard(this.db.prepare("SELECT * FROM boards WHERE id=?").get(bid) as Row);
  }
  async updateBoard(bid: string, patch: { title: string }) {
    const cur = this.db.prepare("SELECT * FROM boards WHERE id=?").get(bid) as Row | undefined;
    if (!cur) return null;
    this.db.prepare("UPDATE boards SET title=?, updated_at=? WHERE id=?").run(patch.title, now(), bid);
    return toBoard(this.db.prepare("SELECT * FROM boards WHERE id=?").get(bid) as Row);
  }
  async deleteBoard(bid: string) {
    const board = this.db.prepare("SELECT * FROM boards WHERE id=?").get(bid) as Row | undefined;
    if (board) {
      const cols = this.rows("board_columns", "board_id=?", bid);
      const cards = cols.flatMap((c) => this.rows("cards", "column_id=?", c.id));
      const moves = cards.flatMap((c) => this.rows("card_moves", "card_id=?", c.id));
      this.toTrash("board", bid, (board.title as string) || "Board", (board.project_id as string) ?? null,
        `${cols.length} lanes · ${cards.length} cards`,
        { boards: [board], board_columns: cols, cards, card_moves: moves });
    }
    this.db.prepare("DELETE FROM boards WHERE id=?").run(bid);
  }

  // ── columns ──
  async createColumn(input: { boardId: string; title: string; color?: string | null; kind?: string | null }) {
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM board_columns WHERE board_id=?").get(input.boardId) as Row).n as number;
    const c: BoardColumn = { id: id(), boardId: input.boardId, title: input.title, position: pos, color: input.color ?? null, kind: input.kind ?? null };
    this.db.prepare("INSERT INTO board_columns (id,board_id,title,position,color,kind) VALUES (?,?,?,?,?,?)")
      .run(c.id, c.boardId, c.title, c.position, c.color, c.kind);
    return c;
  }
  async renameColumn(cid: string, title: string) { this.db.prepare("UPDATE board_columns SET title=? WHERE id=?").run(title, cid); }
  async deleteColumn(cid: string) {
    // A lane takes every card in it — so it must go to the bin WITH them, like deleteBoard.
    const col = this.db.prepare("SELECT * FROM board_columns WHERE id=?").get(cid) as Row | undefined;
    if (col) {
      const cards = this.rows("cards", "column_id=?", cid);
      const moves = cards.flatMap((c) => this.rows("card_moves", "card_id=?", c.id));
      const board = this.db.prepare("SELECT title, project_id FROM boards WHERE id=?").get(col.board_id) as Row | undefined;
      this.toTrash("column", cid, (col.title as string) || "Lane", (board?.project_id as string) ?? null,
        `${(board?.title as string) ?? "Board"} · ${cards.length} cards`,
        { board_columns: [col], cards, card_moves: moves });
    }
    this.db.prepare("DELETE FROM board_columns WHERE id=?").run(cid);
  }

  // ── cards ──
  /*
    >>> RULE (user directive): a card's history logs its whole life — CREATED, EDITED and
    shifted — each a card_moves row so it carries a timestamp (rendered "31-Jul-2026 12:00 AM").
    'move' rows are the only ones counted as shifts (moveCount filters kind='move'), so create/
    edit never inflate the shift badge. An edit with no real change writes nothing — no noise.
  */
  private logCardEvent(cardId: string, kind: "create" | "edit", toCol: string | null, note: string | null, by: string) {
    this.db.prepare("INSERT INTO card_moves (id,card_id,kind,from_col,to_col,note,by,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(id(), cardId, kind, null, toCol, note, by, now());
  }
  async createCard(input: { columnId: string; title: string; body?: string | null; tags?: string[]; appRef?: string | null; by?: string }) {
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM cards WHERE column_id=?").get(input.columnId) as Row).n as number;
    const c: Card = { id: id(), ref: this.nextRef("card"), columnId: input.columnId, appRef: input.appRef?.trim() || null, title: input.title, body: input.body ?? null, tags: input.tags ?? [], priority: null, position: pos, createdAt: now(), updatedAt: now() };
    this.db.prepare("INSERT INTO cards (id,ref,column_id,app_ref,title,body,tags,priority,position,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(c.id, c.ref, c.columnId, c.appRef ?? null, c.title, c.body, JSON.stringify(c.tags), c.priority, c.position, c.createdAt, c.updatedAt);
    const colName = (this.db.prepare("SELECT title FROM board_columns WHERE id=?").get(input.columnId) as Row | undefined)?.title as string ?? null;
    this.logCardEvent(c.id, "create", colName, null, input.by ?? "ai");
    return c;
  }
  async getCard(cid: string) {
    const r = this.db.prepare("SELECT * FROM cards WHERE id=?").get(cid) as Row | undefined;
    return r ? toCard(r) : null;
  }
  async updateCard(cid: string, patch: Partial<Pick<Card, "title" | "body" | "tags" | "priority" | "appRef">>, by?: string) {
    const r = this.db.prepare("SELECT * FROM cards WHERE id=?").get(cid) as Row | undefined;
    if (!r) return null;
    const cur = toCard(r);
    this.db.prepare("UPDATE cards SET title=?, body=?, tags=?, priority=?, app_ref=?, updated_at=? WHERE id=?")
      .run(patch.title ?? cur.title, patch.body !== undefined ? patch.body : cur.body,
           JSON.stringify(patch.tags ?? cur.tags), patch.priority !== undefined ? patch.priority : cur.priority,
           patch.appRef !== undefined ? (patch.appRef?.trim() || null) : cur.appRef, now(), cid);
    const note = cardEditNote(cur, patch);
    if (note) this.logCardEvent(cid, "edit", null, note, by ?? "ai");
    const out = this.db.prepare("SELECT * FROM cards WHERE id=?").get(cid) as Row;
    return toCard(out);
  }
  /** Reindex both affected columns so positions stay dense 0..n after a drag. */
  async moveCard(cid: string, toColumnId: string, toPosition: number, opts?: { note?: string | null; by?: string }) {
    const card = this.db.prepare("SELECT * FROM cards WHERE id=?").get(cid) as Row | undefined;
    if (!card) return;
    const fromColumnId = card.column_id as string;
    this.db.prepare("UPDATE cards SET column_id=?, updated_at=? WHERE id=?").run(toColumnId, now(), cid);
    const target = (this.db.prepare("SELECT id FROM cards WHERE column_id=? AND id<>? ORDER BY position").all(toColumnId, cid) as Row[]).map((r) => r.id as string);
    const clamped = Math.max(0, Math.min(toPosition, target.length));
    target.splice(clamped, 0, cid);
    target.forEach((rid, i) => this.db.prepare("UPDATE cards SET position=? WHERE id=?").run(i, rid));
    if (fromColumnId !== toColumnId) {
      const src = (this.db.prepare("SELECT id FROM cards WHERE column_id=? ORDER BY position").all(fromColumnId) as Row[]).map((r) => r.id as string);
      src.forEach((rid, i) => this.db.prepare("UPDATE cards SET position=? WHERE id=?").run(i, rid));
      // Log the shift (title snapshots, so history survives a later rename/delete).
      const nameOf = (colId: string) => (this.db.prepare("SELECT title FROM board_columns WHERE id=?").get(colId) as Row | undefined)?.title as string ?? null;
      this.db.prepare("INSERT INTO card_moves (id,card_id,kind,from_col,to_col,note,by,created_at) VALUES (?,?,'move',?,?,?,?,?)")
        .run(id(), cid, nameOf(fromColumnId), nameOf(toColumnId), opts?.note ?? null, opts?.by ?? "ai", now());
    }
  }
  async deleteCard(cid: string) {
    const card = this.db.prepare("SELECT * FROM cards WHERE id=?").get(cid) as Row | undefined;
    if (card) {
      const where = this.db.prepare("SELECT b.title AS board, c.title AS lane, b.project_id AS pid FROM board_columns c JOIN boards b ON c.board_id=b.id WHERE c.id=?").get(card.column_id) as Row | undefined;
      this.toTrash("card", cid, (card.title as string) || "Card", (where?.pid as string) ?? null,
        where ? `${where.board} · ${where.lane}` : null,
        { cards: [card], card_moves: this.rows("card_moves", "card_id=?", cid) });
    }
    this.db.prepare("DELETE FROM cards WHERE id=?").run(cid);
  }
  /** UAT note — the human carve-out (also usable by the AI to annotate). */
  async addCardFeedback(input: { cardId: string; note: string; by?: string }) {
    const m: CardMove = { id: id(), cardId: input.cardId, kind: "feedback", fromCol: null, toCol: null, note: input.note, by: input.by ?? "you", createdAt: now() };
    this.db.prepare("INSERT INTO card_moves (id,card_id,kind,from_col,to_col,note,by,created_at) VALUES (?,?,'feedback',NULL,NULL,?,?,?)")
      .run(m.id, m.cardId, m.note, m.by, m.createdAt);
    this.db.prepare("UPDATE cards SET updated_at=? WHERE id=?").run(now(), input.cardId);
    return m;
  }
  async listCardMoves(cardId: string) {
    return (this.db.prepare("SELECT * FROM card_moves WHERE card_id=? ORDER BY created_at DESC, rowid DESC").all(cardId) as Row[]).map(toCardMove);
  }

  // ── api keys ── (store the hash only; the raw key is shown once, at creation)
  async listApiKeys() {
    return (this.db.prepare("SELECT id,name,prefix,created_at,last_used_at FROM api_keys ORDER BY created_at DESC").all() as Row[]).map(toApiKey);
  }
  async countApiKeys() {
    return (this.db.prepare("SELECT COUNT(*) n FROM api_keys").get() as Row).n as number;
  }
  async createApiKey(input: { name: string; keyHash: string; prefix: string }) {
    const k: ApiKey = { id: id(), name: input.name, prefix: input.prefix, createdAt: now(), lastUsedAt: null };
    this.db.prepare("INSERT INTO api_keys (id,name,prefix,key_hash,created_at,last_used_at) VALUES (?,?,?,?,?,NULL)")
      .run(k.id, k.name, k.prefix, input.keyHash, k.createdAt);
    return k;
  }
  async findApiKeyByHash(keyHash: string) {
    const r = this.db.prepare("SELECT id,name,prefix,created_at,last_used_at FROM api_keys WHERE key_hash=?").get(keyHash) as Row | undefined;
    return r ? toApiKey(r) : null;
  }
  async touchApiKey(kid: string) { this.db.prepare("UPDATE api_keys SET last_used_at=? WHERE id=?").run(now(), kid); }
  async revokeApiKey(kid: string) { this.db.prepare("DELETE FROM api_keys WHERE id=?").run(kid); }

  // ── forge credentials (encrypted token vault) ──
  async listForgeCredentials() {
    return (this.db.prepare("SELECT id,label,host,token_type,token_tail,username,created_at,last_used_at FROM forge_credentials ORDER BY created_at DESC").all() as Row[]).map(toForge);
  }
  async getForgeCredential(fid: string) {
    const r = this.db.prepare("SELECT * FROM forge_credentials WHERE id=?").get(fid) as Row | undefined;
    return r ? { ...toForge(r), tokenEnc: r.token_enc as string } : null;
  }
  async createForgeCredential(input: { label: string; host: string; tokenType: string; tokenEnc: string; tokenTail: string; username: string | null }) {
    const c: ForgeCredential = { id: id(), label: input.label, host: input.host, tokenType: input.tokenType, tokenTail: input.tokenTail, username: input.username, createdAt: now(), lastUsedAt: null };
    this.db.prepare("INSERT INTO forge_credentials (id,label,host,token_type,token_enc,token_tail,username,created_at,last_used_at) VALUES (?,?,?,?,?,?,?,?,NULL)")
      .run(c.id, c.label, c.host, c.tokenType, input.tokenEnc, c.tokenTail, c.username, c.createdAt);
    return c;
  }
  async touchForgeCredential(fid: string) { this.db.prepare("UPDATE forge_credentials SET last_used_at=? WHERE id=?").run(now(), fid); }
  async deleteForgeCredential(fid: string) {
    this.db.prepare("DELETE FROM forge_credentials WHERE id=?").run(fid);
    // any project pointing at it falls back to "unassigned"
    this.db.prepare("UPDATE projects SET forge_credential_id=NULL WHERE forge_credential_id=?").run(fid);
  }

  // ── abbreviations ──
  async listAbbreviations() {
    return (this.db.prepare("SELECT * FROM abbreviations ORDER BY key").all() as Row[]).map((r) => ({
      id: r.id as string, key: r.key as string, value: r.value as string, createdAt: r.created_at as string,
    }));
  }
  async createAbbreviation(input: { key: string; value: string }) {
    const a: Abbr = { id: id(), key: input.key, value: input.value, createdAt: now() };
    // upsert on key so re-defining an existing shortcut just updates it
    this.db.prepare("INSERT INTO abbreviations (id,key,value,created_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(a.id, a.key, a.value, a.createdAt);
    return (this.db.prepare("SELECT * FROM abbreviations WHERE key=?").get(a.key) as Row) && a;
  }
  async deleteAbbreviation(aid: string) { this.db.prepare("DELETE FROM abbreviations WHERE id=?").run(aid); }
}
