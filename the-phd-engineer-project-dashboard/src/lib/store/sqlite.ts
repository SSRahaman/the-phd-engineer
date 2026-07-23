import "server-only";
import { DatabaseSync } from "node:sqlite";
import { nanoid } from "nanoid";
import { SQLITE_SCHEMA, SQLITE_MIGRATIONS } from "./schema";
import type {
  DataStore, Project, Flow, FlowKind, Board, BoardColumn, Card, CardMove, ApiKey, Abbr,
  ProjectIndex, ProjectItem, MemoryEntry, RoadmapItem, TechEntry, DirNode, FeatureRef, DepGraph,
  LogEntry, HumanFeedback, SopStep, AssetFolder, Asset, IconConfig, PaletteColor, Library, Cheatsheet, StructureDoc,
  ProjectDocsIndex, Doc, DriveNode,
} from "./types";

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
  githubUrl: (r.github_url as string) ?? null,
  gitlabUrl: (r.gitlab_url as string) ?? null,
  homepage: (r.homepage as string) ?? null,
  setupGuide: (r.setup_guide as string) ?? null,
  aiPhilosophy: (r.ai_philosophy as string) ?? null,
  uiPhilosophy: (r.ui_philosophy as string) ?? null,
  brandColor: (r.brand_color as string) ?? null,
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
const toItem = (r: Row): ProjectItem => ({
  id: r.id as string, ref: (r.ref as string) ?? "", projectId: r.project_id as string, kind: r.kind as ProjectItem["kind"],
  status: r.status as ProjectItem["status"], title: r.title as string, body: (r.body as string) ?? null,
  dirRef: (r.dir_ref as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toLog = (r: Row): LogEntry => ({
  id: r.id as string, projectId: r.project_id as string, actor: r.actor as string,
  action: r.action as string, sessionId: (r.session_id as string) ?? null, createdAt: r.created_at as string,
});
const toSop = (r: Row): SopStep => ({
  id: r.id as string, projectId: r.project_id as string, position: r.position as number,
  text: r.text as string, dirRef: (r.dir_ref as string) ?? null, skillRef: (r.skill_ref as string) ?? null,
  createdAt: r.created_at as string,
});
const toFolder = (r: Row): AssetFolder => ({ id: r.id as string, projectId: r.project_id as string, path: r.path as string, createdAt: r.created_at as string });
const toAsset = (r: Row): Asset => ({
  id: r.id as string, projectId: r.project_id as string, folder: r.folder as string, name: r.name as string,
  key: r.object_key as string, contentType: r.content_type as string, size: r.size as number,
  tags: jparse<string[]>(r.tags, []), createdAt: r.created_at as string,
  updatedAt: (r.updated_at as string) ?? (r.created_at as string),
});
const toIcon = (r: Row): IconConfig => ({ id: r.id as string, projectId: r.project_id as string, scope: r.scope as IconConfig["scope"], key: r.key as string, assetId: r.asset_id as string });
const toCheatsheet = (r: Row): Cheatsheet => ({ id: r.id as string, projectId: r.project_id as string, library: r.library as string, content: r.content as string, version: (r.version as string) ?? null, updatedAt: r.updated_at as string });
const toDoc = (r: Row): Doc => ({ id: r.id as string, projectId: r.project_id as string, kind: r.kind as Doc["kind"], title: r.title as string, content: r.content as string, updatedAt: r.updated_at as string });
const toDrive = (r: Row): DriveNode => ({
  id: r.id as string, parentId: (r.parent_id as string) ?? null, kind: r.kind as DriveNode["kind"], name: r.name as string,
  objectKey: (r.object_key as string) ?? null, contentType: (r.content_type as string) ?? null, size: (r.size as number) ?? 0,
  color: (r.color as string) ?? null, addedBy: (r.added_by as string) ?? "you", createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
const toMemory = (r: Row): MemoryEntry => ({
  id: r.id as string, projectId: r.project_id as string, content: r.content as string,
  author: r.author as string, createdAt: r.created_at as string,
});
const toRoadmap = (r: Row): RoadmapItem => ({
  id: r.id as string, projectId: r.project_id as string, title: r.title as string,
  detail: (r.detail as string) ?? null, status: r.status as RoadmapItem["status"],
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
  id: r.id as string, columnId: r.column_id as string, title: r.title as string,
  body: (r.body as string) ?? null, tags: safeTags(r.tags as string),
  position: r.position as number, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
function safeTags(raw: string): string[] {
  try { const t = JSON.parse(raw); return Array.isArray(t) ? t.map(String) : []; } catch { return []; }
}
const toApiKey = (r: Row): ApiKey => ({
  id: r.id as string, name: r.name as string, prefix: r.prefix as string,
  createdAt: r.created_at as string, lastUsedAt: (r.last_used_at as string) ?? null,
});

export class SqliteStore implements DataStore {
  readonly backend = "sqlite";
  private db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  }

  async init() {
    this.db.exec(SQLITE_SCHEMA);
    // Bring older dev DBs up to date; each ALTER throws "duplicate column" if
    // already applied — that's the idempotency signal, so swallow it.
    for (const sql of SQLITE_MIGRATIONS) {
      try { this.db.exec(sql); } catch { /* column already exists — fine */ }
    }
    this.seedDefaultAbbreviations();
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
    // Seed the default asset folders (user can add more later).
    for (const p of ["assets", "icons", "live-codebase"]) {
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
  async updateProject(pid: string, patch: Partial<Pick<Project, "name" | "rootPath" | "description" | "githubUrl" | "gitlabUrl" | "homepage" | "setupGuide" | "aiPhilosophy" | "uiPhilosophy" | "brandColor">>) {
    const cur = await this.getProject(pid);
    if (!cur) return null;
    const pick = <K extends keyof typeof patch>(k: K, fallback: Project[K & keyof Project]) =>
      patch[k] !== undefined ? patch[k] : fallback;
    this.db.prepare(
      "UPDATE projects SET name=?, root_path=?, description=?, github_url=?, gitlab_url=?, homepage=?, setup_guide=?, ai_philosophy=?, ui_philosophy=?, brand_color=?, updated_at=? WHERE id=?",
    ).run(
      pick("name", cur.name), pick("rootPath", cur.rootPath), pick("description", cur.description),
      pick("githubUrl", cur.githubUrl), pick("gitlabUrl", cur.gitlabUrl), pick("homepage", cur.homepage),
      pick("setupGuide", cur.setupGuide), pick("aiPhilosophy", cur.aiPhilosophy),
      pick("uiPhilosophy", cur.uiPhilosophy), pick("brandColor", cur.brandColor), now(), pid,
    );
    return this.getProject(pid);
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
  async deleteProject(pid: string) { this.db.prepare("DELETE FROM projects WHERE id=?").run(pid); }

  // ── project items (tasks + issues) ──
  async listProjectItems(projectId: string, opts?: { kind?: "task" | "issue" }) {
    const rows = opts?.kind
      ? this.db.prepare("SELECT * FROM project_items WHERE project_id=? AND kind=? ORDER BY created_at DESC").all(projectId, opts.kind)
      : this.db.prepare("SELECT * FROM project_items WHERE project_id=? ORDER BY created_at DESC").all(projectId);
    return (rows as Row[]).map(toItem);
  }
  async createProjectItem(input: { projectId: string; kind: "task" | "issue"; title: string; body?: string | null; dirRef?: string | null }) {
    const ref = this.nextRef(input.kind === "issue" ? "bug" : "task");
    const it: ProjectItem = { id: id(), ref, projectId: input.projectId, kind: input.kind, status: "open", title: input.title, body: input.body ?? null, dirRef: input.dirRef ?? null, createdAt: now(), updatedAt: now() };
    this.db.prepare("INSERT INTO project_items (id,ref,project_id,kind,status,title,body,dir_ref,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(it.id, it.ref, it.projectId, it.kind, it.status, it.title, it.body, it.dirRef, it.createdAt, it.updatedAt);
    return it;
  }
  async setProjectItemStatus(iid: string, status: ProjectItem["status"]) {
    const r = this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row | undefined;
    if (!r) return null;
    this.db.prepare("UPDATE project_items SET status=?, updated_at=? WHERE id=?").run(status, now(), iid);
    return toItem(this.db.prepare("SELECT * FROM project_items WHERE id=?").get(iid) as Row);
  }
  async deleteProjectItem(iid: string) { this.db.prepare("DELETE FROM project_items WHERE id=?").run(iid); }

  // ── project cloud memory ──
  async listMemory(projectId: string) {
    return (this.db.prepare("SELECT * FROM project_memory WHERE project_id=? ORDER BY created_at DESC").all(projectId) as Row[]).map(toMemory);
  }
  async addMemory(input: { projectId: string; content: string; author: string }) {
    const m: MemoryEntry = { id: id(), projectId: input.projectId, content: input.content, author: input.author, createdAt: now() };
    this.db.prepare("INSERT INTO project_memory (id,project_id,content,author,created_at) VALUES (?,?,?,?,?)")
      .run(m.id, m.projectId, m.content, m.author, m.createdAt);
    return m;
  }
  async deleteMemory(mid: string) { this.db.prepare("DELETE FROM project_memory WHERE id=?").run(mid); }

  // ── roadmap ──
  async listRoadmap(projectId: string) {
    return (this.db.prepare("SELECT * FROM project_roadmap WHERE project_id=? ORDER BY position, created_at").all(projectId) as Row[]).map(toRoadmap);
  }
  async addRoadmapItem(input: { projectId: string; title: string; detail?: string | null; status?: RoadmapItem["status"] }) {
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM project_roadmap WHERE project_id=?").get(input.projectId) as Row).n as number;
    const r: RoadmapItem = { id: id(), projectId: input.projectId, title: input.title, detail: input.detail ?? null, status: input.status ?? "planned", position: pos, createdAt: now() };
    this.db.prepare("INSERT INTO project_roadmap (id,project_id,title,detail,status,position,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(r.id, r.projectId, r.title, r.detail, r.status, r.position, r.createdAt);
    return r;
  }
  async setRoadmapStatus(rid: string, status: RoadmapItem["status"]) { this.db.prepare("UPDATE project_roadmap SET status=? WHERE id=?").run(status, rid); }
  async deleteRoadmapItem(rid: string) { this.db.prepare("DELETE FROM project_roadmap WHERE id=?").run(rid); }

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
    return { type: (item.kind === "issue" ? "issue" : "task") as "issue" | "task", entity: item };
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
  async listSop(projectId: string) {
    return (this.db.prepare("SELECT * FROM project_sop WHERE project_id=? ORDER BY position").all(projectId) as Row[]).map(toSop);
  }
  async addSopStep(input: { projectId: string; text: string; dirRef?: string | null; skillRef?: string | null }) {
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM project_sop WHERE project_id=?").get(input.projectId) as Row).n as number;
    const s: SopStep = { id: id(), projectId: input.projectId, position: pos, text: input.text.slice(0, 1000), dirRef: input.dirRef ?? null, skillRef: input.skillRef ?? null, createdAt: now() };
    this.db.prepare("INSERT INTO project_sop (id,project_id,position,text,dir_ref,skill_ref,created_at) VALUES (?,?,?,?,?,?,?)").run(s.id, s.projectId, s.position, s.text, s.dirRef, s.skillRef, s.createdAt);
    return s;
  }
  async deleteSopStep(sid: string) { this.db.prepare("DELETE FROM project_sop WHERE id=?").run(sid); }

  // ── asset folders ──
  async listFolders(projectId: string) {
    return (this.db.prepare("SELECT * FROM project_folders WHERE project_id=? ORDER BY path").all(projectId) as Row[]).map(toFolder);
  }
  async createFolder(input: { projectId: string; path: string }) {
    const f: AssetFolder = { id: id(), projectId: input.projectId, path: input.path, createdAt: now() };
    this.db.prepare("INSERT OR IGNORE INTO project_folders (id,project_id,path,created_at) VALUES (?,?,?,?)").run(f.id, f.projectId, f.path, f.createdAt);
    return toFolder(this.db.prepare("SELECT * FROM project_folders WHERE project_id=? AND path=?").get(input.projectId, input.path) as Row);
  }
  async deleteFolder(fid: string) { this.db.prepare("DELETE FROM project_folders WHERE id=?").run(fid); }

  // ── assets ──
  async listAssets(projectId: string, folder?: string) {
    const rows = folder
      ? this.db.prepare("SELECT * FROM project_assets WHERE project_id=? AND folder=? ORDER BY created_at DESC").all(projectId, folder)
      : this.db.prepare("SELECT * FROM project_assets WHERE project_id=? ORDER BY created_at DESC").all(projectId);
    return (rows as Row[]).map(toAsset);
  }
  async getAsset(aid: string) { const r = this.db.prepare("SELECT * FROM project_assets WHERE id=?").get(aid) as Row | undefined; return r ? toAsset(r) : null; }
  /**
   * >>> WHY id-stable: re-uploading a file (a new logo) must KEEP the same asset
   * id so every reference to it (project.logoAssetId, icon configs) stays valid.
   * So we upsert on (project_id, folder, name): update the existing row's bytes +
   * updated_at, or insert a fresh one.
   */
  async upsertAsset(input: { projectId: string; folder: string; name: string; key: string; contentType: string; size: number }) {
    const ts = now();
    const existing = this.db.prepare("SELECT * FROM project_assets WHERE project_id=? AND folder=? AND name=?").get(input.projectId, input.folder, input.name) as Row | undefined;
    if (existing) {
      this.db.prepare("UPDATE project_assets SET object_key=?, content_type=?, size=?, updated_at=? WHERE id=?")
        .run(input.key, input.contentType, input.size, ts, existing.id);
      return toAsset(this.db.prepare("SELECT * FROM project_assets WHERE id=?").get(existing.id) as Row);
    }
    const aid = id();
    this.db.prepare("INSERT INTO project_assets (id,project_id,folder,name,object_key,content_type,size,tags,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'[]',?,?)")
      .run(aid, input.projectId, input.folder, input.name, input.key, input.contentType, input.size, ts, ts);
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
  async deleteAsset(aid: string) { this.db.prepare("DELETE FROM project_assets WHERE id=?").run(aid); }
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
  async listDocs(projectId: string, kind?: "dev" | "user") {
    const rows = kind
      ? this.db.prepare("SELECT * FROM project_docs WHERE project_id=? AND kind=? ORDER BY title").all(projectId, kind)
      : this.db.prepare("SELECT * FROM project_docs WHERE project_id=? ORDER BY kind, title").all(projectId);
    return (rows as Row[]).map(toDoc);
  }
  async getDoc(did: string) { const r = this.db.prepare("SELECT * FROM project_docs WHERE id=?").get(did) as Row | undefined; return r ? toDoc(r) : null; }
  async createDoc(input: { projectId: string; kind: "dev" | "user"; title: string; content: string }) {
    const d: Doc = { id: id(), projectId: input.projectId, kind: input.kind, title: input.title, content: input.content, updatedAt: now() };
    this.db.prepare("INSERT INTO project_docs (id,project_id,kind,title,content,updated_at) VALUES (?,?,?,?,?,?)").run(d.id, d.projectId, d.kind, d.title, d.content, d.updatedAt);
    return d;
  }
  async updateDoc(did: string, patch: { title?: string; content?: string }) {
    const cur = await this.getDoc(did); if (!cur) return null;
    this.db.prepare("UPDATE project_docs SET title=?, content=?, updated_at=? WHERE id=?").run(patch.title ?? cur.title, patch.content ?? cur.content, now(), did);
    return this.getDoc(did);
  }
  async deleteDoc(did: string) { this.db.prepare("DELETE FROM project_docs WHERE id=?").run(did); }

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
  async deleteDriveNode(nid: string) { this.db.prepare("DELETE FROM drive_nodes WHERE id=?").run(nid); }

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
  async deleteFlow(fid: string) { this.db.prepare("DELETE FROM flows WHERE id=?").run(fid); }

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
  async deleteBoard(bid: string) { this.db.prepare("DELETE FROM boards WHERE id=?").run(bid); }

  // ── columns ──
  async createColumn(input: { boardId: string; title: string; color?: string | null; kind?: string | null }) {
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM board_columns WHERE board_id=?").get(input.boardId) as Row).n as number;
    const c: BoardColumn = { id: id(), boardId: input.boardId, title: input.title, position: pos, color: input.color ?? null, kind: input.kind ?? null };
    this.db.prepare("INSERT INTO board_columns (id,board_id,title,position,color,kind) VALUES (?,?,?,?,?,?)")
      .run(c.id, c.boardId, c.title, c.position, c.color, c.kind);
    return c;
  }
  async renameColumn(cid: string, title: string) { this.db.prepare("UPDATE board_columns SET title=? WHERE id=?").run(title, cid); }
  async deleteColumn(cid: string) { this.db.prepare("DELETE FROM board_columns WHERE id=?").run(cid); }

  // ── cards ──
  async createCard(input: { columnId: string; title: string; body?: string | null; tags?: string[] }) {
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position)+1,0) n FROM cards WHERE column_id=?").get(input.columnId) as Row).n as number;
    const c: Card = { id: id(), columnId: input.columnId, title: input.title, body: input.body ?? null, tags: input.tags ?? [], position: pos, createdAt: now(), updatedAt: now() };
    this.db.prepare("INSERT INTO cards (id,column_id,title,body,tags,position,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(c.id, c.columnId, c.title, c.body, JSON.stringify(c.tags), c.position, c.createdAt, c.updatedAt);
    return c;
  }
  async updateCard(cid: string, patch: Partial<Pick<Card, "title" | "body" | "tags">>) {
    const r = this.db.prepare("SELECT * FROM cards WHERE id=?").get(cid) as Row | undefined;
    if (!r) return null;
    const cur = toCard(r);
    this.db.prepare("UPDATE cards SET title=?, body=?, tags=?, updated_at=? WHERE id=?")
      .run(patch.title ?? cur.title, patch.body !== undefined ? patch.body : cur.body,
           JSON.stringify(patch.tags ?? cur.tags), now(), cid);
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
  async deleteCard(cid: string) { this.db.prepare("DELETE FROM cards WHERE id=?").run(cid); }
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
