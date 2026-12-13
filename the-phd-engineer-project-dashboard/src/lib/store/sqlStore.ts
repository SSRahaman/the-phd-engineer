import "server-only";
import { nanoid } from "nanoid";
import type {
  DataStore, Project, Flow, FlowKind, Board, BoardColumn, Card, CardMove, ApiKey, ForgeCredential, Abbr,
  ProjectIndex, ProjectItem, ItemKind, MemoryEntry, RoadmapItem, LogEntry, HumanFeedback, SopStep, AssetFolder,
  Asset, IconConfig, PaletteColor, StructureDoc, Doc, DriveNode, ProjectGroup, GroupMember, Note, TrashEntry, NoteDoc,
  AppConnection, AppConnectionView,
} from "./types";
import { SOP_MAX_TEXT, cardEditNote } from "./types";
import { RestoreBlocked, explainRestoreFailure } from "./trashErrors";
import type { SqlDriver } from "./sqlDriver";
import { makeMysqlDriver, makePgDriver } from "./sqlDriver";
import { MARIADB, POSTGRES, type Dialect } from "./sqlDialect";
import { DEFAULT_FOLDERS, isDefaultFolder } from "./defaults";
import type { DbConfig } from "../config";
import {
  toProject, toItem, toLog, toSop, toFolder, toAsset, toIcon, toCheatsheet, toDoc, toDrive, toSessionMark,
  toMemory, toRoadmap, toFlow, toBoard, toColumn, toCardMove, toCard, toApiKey, toForge, toAbbr, toGroup, toNote, toTrash, toAppConnection, type Row,
} from "./rowMap";

/**
 * Async SQL adapter for a real database server — MariaDB/MySQL and PostgreSQL,
 * behind one implementation via `Dialect` (schema + upsert syntax) and `SqlDriver`
 * (mysql2 / pg). It mirrors `SqliteStore`'s semantics exactly (same tables, same
 * row→domain converters from rowMap.ts), just async and portable.
 *
 * >>> WHY one class for two servers: MariaDB and Postgres differ in <10 SQL spots
 * (placeholders, upsert, keyed-column types). Isolating those in the dialect keeps
 * a single, DRY adapter — a second copy would inevitably drift (Pragmatic §7/§8).
 */

const now = () => new Date().toISOString();
const id = () => nanoid(12);
const N = (v: unknown): number => Number(v ?? 0);
// Portable literal-LIKE escape (avoids MariaDB's backslash-in-string quirk).
const likeLiteral = (q: string) => "%" + q.replace(/[!%_]/g, (c) => "!" + c) + "%";

export class SqlStore implements DataStore {
  readonly backend: "mariadb" | "postgres";
  private q!: SqlDriver;
  private d: Dialect;
  private cfg: DbConfig;
  private ready: Promise<void> | null = null;

  constructor(cfg: DbConfig) {
    this.cfg = cfg;
    this.backend = cfg.backend === "postgres" ? "postgres" : "mariadb";
    this.d = this.backend === "postgres" ? POSTGRES : MARIADB;
  }

  async init() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this.q = this.backend === "postgres" ? await makePgDriver(this.cfg) : await makeMysqlDriver(this.cfg);
      await this.q.exec(this.d.schema());
      for (const m of this.d.migrations()) { try { await this.q.run(m); } catch { /* column exists — fine */ } }
      await this.seedDefaultAbbreviations();
      await this.backfillGroupMembers();
    })();
    return this.ready;
  }
  async close() { try { await this.q?.close(); } catch { /* already closed */ } }
  async ping() { await this.q.get("SELECT 1"); }

  private async seedDefaultAbbreviations() {
    const seeded = await this.q.get("SELECT n FROM counters WHERE name='abbr_seeded'");
    if (seeded) return;
    for (const [k, v] of [["prj", "project"], ["mod", "module"], ["sec", "section"], ["dir", "dir"]]) {
      await this.q.run(this.d.insertIgnore("abbreviations", ["id", "key", "value", "created_at"]), [id(), k, v, now()]);
    }
    await this.q.run("INSERT INTO counters (name,n) VALUES ('abbr_seeded',1)");
  }
  private async backfillGroupMembers() {
    try {
      if (await this.q.get("SELECT n FROM counters WHERE name='gm_backfilled'")) return;
      const rows = (await this.q.all("SELECT id, group_id, group_role, group_app_ref FROM projects WHERE group_id IS NOT NULL")) as Row[];
      for (const r of rows) {
        await this.q.run(this.d.insertIgnore("project_group_members", ["id", "group_id", "project_id", "role", "app_ref", "created_at"]),
          [id(), r.group_id, r.id, (r.group_role as string) ?? null, (r.group_app_ref as string) ?? null, now()]);
      }
      await this.q.run("INSERT INTO counters (name,n) VALUES ('gm_backfilled',1)");
    } catch { /* fine */ }
  }
  private async nextRef(prefix: string): Promise<string> {
    const bump = this.backend === "postgres"
      ? "INSERT INTO counters (name,n) VALUES (?,1) ON CONFLICT (name) DO UPDATE SET n=counters.n+1"
      : "INSERT INTO counters (name,n) VALUES (?,1) ON DUPLICATE KEY UPDATE n=n+1";
    await this.q.run(bump, [prefix]);
    return `${prefix}${N((await this.q.get("SELECT n FROM counters WHERE name=?", [prefix]))?.n)}`;
  }
  private async maxPos(table: string, col: string, val: string): Promise<number> {
    return N((await this.q.get(`SELECT COALESCE(MAX(position)+1,0) AS n FROM ${table} WHERE ${col}=?`, [val]))?.n);
  }

  // ── projects ──
  async listProjects() { return ((await this.q.all("SELECT * FROM projects ORDER BY updated_at DESC")) as Row[]).map(toProject); }
  async getProject(pid: string) { const r = await this.q.get("SELECT * FROM projects WHERE id=?", [pid]); return r ? toProject(r) : null; }
  async createProject(input: { name: string; slug: string; rootPath?: string | null }) {
    const ts = now();
    await this.q.run("INSERT INTO projects (id,ref,name,slug,root_path,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
      [id(), await this.nextRef("proj"), input.name, input.slug, input.rootPath ?? null, ts, ts]);
    const project = toProject((await this.q.get("SELECT * FROM projects WHERE slug=?", [input.slug]))!);
    await this.createBoardFor(project.id, `${input.name} board`);
    for (const p of DEFAULT_FOLDERS) {
      await this.q.run(this.d.insertIgnore("project_folders", ["id", "project_id", "path", "created_at"]), [id(), project.id, p, now()]);
    }
    return project;
  }
  private async createBoardFor(projectId: string | null, title: string) {
    const bid = id();
    await this.q.run("INSERT INTO boards (id,project_id,title,created_at,updated_at) VALUES (?,?,?,?,?)", [bid, projectId, title, now(), now()]);
    const lanes: [string, string | null][] = [["To do", null], ["Working on it", null], ["Testing", null], ["UAT", "uat"], ["Done", null]];
    for (let i = 0; i < lanes.length; i++) {
      await this.q.run("INSERT INTO board_columns (id,board_id,title,position,color,kind) VALUES (?,?,?,?,?,?)", [id(), bid, lanes[i][0], i, null, lanes[i][1]]);
    }
    return bid;
  }
  async updateProject(pid: string, patch: Partial<Pick<Project, "name" | "rootPath" | "description" | "repoUrl" | "forgeCredentialId" | "githubUrl" | "gitlabUrl" | "homepage" | "setupGuide" | "aiPhilosophy" | "uiPhilosophy" | "brandColor" | "framework" | "frappeApp" | "benchPath" | "groupId" | "groupRole" | "groupAppRef">>) {
    const cur = await this.getProject(pid); if (!cur) return null;
    const p = <K extends keyof typeof patch>(k: K, f: Project[K & keyof Project]) => (patch[k] !== undefined ? patch[k] : f);
    await this.q.run(
      "UPDATE projects SET name=?, root_path=?, description=?, repo_url=?, forge_credential_id=?, github_url=?, gitlab_url=?, homepage=?, setup_guide=?, ai_philosophy=?, ui_philosophy=?, brand_color=?, framework=?, frappe_app=?, bench_path=?, group_id=?, group_role=?, group_app_ref=?, updated_at=? WHERE id=?",
      [p("name", cur.name), p("rootPath", cur.rootPath), p("description", cur.description), p("repoUrl", cur.repoUrl), p("forgeCredentialId", cur.forgeCredentialId),
       p("githubUrl", cur.githubUrl), p("gitlabUrl", cur.gitlabUrl), p("homepage", cur.homepage), p("setupGuide", cur.setupGuide),
       p("aiPhilosophy", cur.aiPhilosophy), p("uiPhilosophy", cur.uiPhilosophy), p("brandColor", cur.brandColor), p("framework", cur.framework), p("frappeApp", cur.frappeApp), p("benchPath", cur.benchPath),
       p("groupId", cur.groupId), p("groupRole", cur.groupRole), p("groupAppRef", cur.groupAppRef), now(), pid]);
    // Keep an auto-created board's title in step with a rename (#bug20). Only the generated
    // `<old name> board` title is touched — a board the user renamed themselves stays theirs.
    if (patch.name && patch.name !== cur.name) {
      await this.q.run("UPDATE boards SET title=?, updated_at=? WHERE project_id=? AND title=?",
        [`${patch.name} board`, now(), pid, `${cur.name} board`]);
    }
    const np = await this.getProject(pid);
    if (np && (patch.groupId !== undefined || patch.groupRole !== undefined || patch.groupAppRef !== undefined)) {
      await this.q.run("DELETE FROM project_group_members WHERE project_id=?", [pid]);
      if (np.groupId) await this.q.run("INSERT INTO project_group_members (id,group_id,project_id,role,app_ref,created_at) VALUES (?,?,?,?,?,?)", [id(), np.groupId, pid, np.groupRole, np.groupAppRef, now()]);
    }
    return np;
  }

  // ── project groups (a product/system of related projects that share services) ──
  private async membersOf(groupId: string): Promise<GroupMember[]> {
    const rows = (await this.q.all("SELECT p.id AS id, p.name AS name, p.ref AS ref, p.framework AS framework, m.role AS m_role, m.app_ref AS m_app FROM project_group_members m JOIN projects p ON m.project_id=p.id WHERE m.group_id=? ORDER BY p.name", [groupId])) as Row[];
    return rows.map((r) => ({ id: r.id as string, name: r.name as string, ref: (r.ref as string) ?? "", role: (r.m_role as string) ?? null, framework: (r.framework as string) ?? null, app: (r.m_app as string) ?? null }));
  }
  async listGroups() {
    const groups = (await this.q.all("SELECT * FROM project_groups ORDER BY updated_at DESC")) as Row[];
    return Promise.all(groups.map(async (g) => ({ ...toGroup(g), members: await this.membersOf(g.id as string) })));
  }
  async getGroup(gid: string) {
    const g = (await this.q.get("SELECT * FROM project_groups WHERE id=?", [gid])) as Row | undefined;
    return g ? { ...toGroup(g), members: await this.membersOf(g.id as string) } : null;
  }
  async createGroup(input: { name: string; description?: string | null }) {
    const ts = now(); const gid = id();
    await this.q.run("INSERT INTO project_groups (id,ref,name,description,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      [gid, await this.nextRef("grp"), input.name, input.description ?? null, ts, ts]);
    return toGroup((await this.q.get("SELECT * FROM project_groups WHERE id=?", [gid]))!);
  }
  async updateGroup(gid: string, patch: Partial<Pick<ProjectGroup, "name" | "description">>) {
    const cur = await this.getGroup(gid); if (!cur) return null;
    await this.q.run("UPDATE project_groups SET name=?, description=?, updated_at=? WHERE id=?",
      [patch.name ?? cur.name, patch.description !== undefined ? patch.description : cur.description, now(), gid]);
    return toGroup((await this.q.get("SELECT * FROM project_groups WHERE id=?", [gid]))!);
  }
  async deleteGroup(gid: string) {
    await this.q.run("UPDATE projects SET group_id=NULL, group_role=NULL WHERE group_id=?", [gid]);
    await this.q.run("DELETE FROM project_groups WHERE id=?", [gid]);
  }
  async saveProjectIndex(pid: string, index: ProjectIndex) {
    const cur = await this.getProject(pid); if (!cur) return null;
    await this.q.run("UPDATE projects SET size_bytes=?, file_count=?, tech_json=?, tree_json=?, features_json=?, libraries_json=?, docs_json=?, dep_json=?, indexed_at=?, updated_at=? WHERE id=?",
      [index.sizeBytes, index.fileCount, JSON.stringify(index.techStack), JSON.stringify(index.dirTree), JSON.stringify(index.features), JSON.stringify(index.libraries), JSON.stringify(index.docs), JSON.stringify(index.depGraph), now(), now(), pid]);
    return this.getProject(pid);
  }
  async setProjectDepFlow(pid: string, flowId: string) { await this.q.run("UPDATE projects SET dep_flow_id=? WHERE id=?", [flowId, pid]); }
  async deleteProject(pid: string) {
    const project = await this.q.get("SELECT * FROM projects WHERE id=?", [pid]);
    if (project) {
      const boards = await this.rows("boards", "project_id=?", pid);
      const cols: Row[] = [];
      for (const b of boards) cols.push(...await this.rows("board_columns", "board_id=?", b.id));
      const cards: Row[] = [];
      for (const c of cols) cards.push(...await this.rows("cards", "column_id=?", c.id));
      const moves: Row[] = [];
      for (const c of cards) moves.push(...await this.rows("card_moves", "card_id=?", c.id));
      const snapshot: Record<string, Row[]> = {
        projects: [project], boards, board_columns: cols, cards, card_moves: moves,
        flows: await this.rows("flows", "project_id=?", pid),
        project_docs: await this.rows("project_docs", "project_id=?", pid),
        project_notes: await this.rows("project_notes", "project_id=?", pid),
        project_sop: await this.rows("project_sop", "project_id=?", pid),
        project_items: await this.rows("project_items", "project_id=?", pid),
        project_roadmap: await this.rows("project_roadmap", "project_id=?", pid),
        project_memory: await this.rows("project_memory", "project_id=?", pid),
        project_log: await this.rows("project_log", "project_id=?", pid),
        project_assets: await this.rows("project_assets", "project_id=?", pid),
        // >>> NOT drive_nodes: the Drive is GLOBAL — no project_id column, so asking for one threw.
        // Both ENDS of a connection reference a project, so take the inbound ones too.
        app_connections: [...await this.rows("app_connections", "project_id=?", pid), ...await this.rows("app_connections", "connected_id=?", pid)],
      };
      await this.toTrash("project", pid, (project.name as string) || "Project", null,
        `${boards.length} boards · ${cards.length} cards · ${snapshot.project_notes.length} notes`, snapshot);
      await this.q.run("DELETE FROM trash WHERE project_id=? AND entity_id<>?", [pid, pid]);
    }
    await this.q.run("DELETE FROM projects WHERE id=?", [pid]);
  }

  // ── project items ──
  // >>> Mirrors sqlite.ts, including `allApps` — the board's union of every app's items.
  async listProjectItems(projectId: string, opts?: { kind?: ItemKind; app?: string | null; allApps?: boolean }) {
    const a = opts?.app?.trim() || null;
    const scope = opts?.allApps ? "" : ` AND app_ref ${a ? "=?" : "IS NULL"}`;
    const where = `project_id=?${opts?.kind ? " AND kind=?" : ""}${scope}`;
    const args = [projectId, ...(opts?.kind ? [opts.kind] : []), ...(a && !opts?.allApps ? [a] : [])];
    return ((await this.q.all(`SELECT * FROM project_items WHERE ${where} ORDER BY created_at DESC`, args)) as Row[]).map(toItem);
  }
  async getProjectItem(iid: string) {
    const r = await this.q.get("SELECT * FROM project_items WHERE id=?", [iid]);
    return r ? toItem(r) : null;
  }
  async createProjectItem(input: { projectId: string; kind: ItemKind; title: string; body?: string | null; dirRef?: string | null; appRef?: string | null }) {
    const it: ProjectItem = { appRef: input.appRef?.trim() || null, id: id(), ref: await this.nextRef(input.kind === "issue" ? "bug" : input.kind === "improvement" ? "imp" : "task"), projectId: input.projectId, kind: input.kind, status: "open", title: input.title, body: input.body ?? null, dirRef: input.dirRef ?? null, createdAt: now(), updatedAt: now() };
    await this.q.run("INSERT INTO project_items (id,ref,project_id,kind,status,title,body,dir_ref,app_ref,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      [it.id, it.ref, it.projectId, it.kind, it.status, it.title, it.body, it.dirRef, it.appRef ?? null, it.createdAt, it.updatedAt]);
    return it;
  }
  async setProjectItemStatus(iid: string, status: ProjectItem["status"]) {
    const r = await this.q.get("SELECT * FROM project_items WHERE id=?", [iid]); if (!r) return null;
    await this.q.run("UPDATE project_items SET status=?, updated_at=? WHERE id=?", [status, now(), iid]);
    return toItem((await this.q.get("SELECT * FROM project_items WHERE id=?", [iid]))!);
  }
  async setProjectItemApp(iid: string, appRef: string | null) {
    const r = await this.q.get("SELECT * FROM project_items WHERE id=?", [iid]); if (!r) return null;
    await this.q.run("UPDATE project_items SET app_ref=?, updated_at=? WHERE id=?", [appRef?.trim() || null, now(), iid]);
    return toItem((await this.q.get("SELECT * FROM project_items WHERE id=?", [iid]))!);
  }
  async setProjectItemColumn(iid: string, columnId: string | null) {
    const r = await this.q.get("SELECT * FROM project_items WHERE id=?", [iid]); if (!r) return null;
    await this.q.run("UPDATE project_items SET column_id=?, updated_at=? WHERE id=?", [columnId?.trim() || null, now(), iid]);
    return toItem((await this.q.get("SELECT * FROM project_items WHERE id=?", [iid]))!);
  }
  async deleteProjectItem(iid: string) {
    const r = await this.q.get("SELECT * FROM project_items WHERE id=?", [iid]);
    if (r) await this.toTrash("item", iid, `#${r.ref} ${r.title}`, (r.project_id as string) ?? null, r.kind as string, { project_items: [r] });
    await this.q.run("DELETE FROM project_items WHERE id=?", [iid]);
  }

  // ── memory ──
  // >>> RULE: deletes are SOFT (deleted_at) so a note can be revived — mirrors sqlite.ts.
  async listMemory(projectId: string) { return ((await this.q.all("SELECT * FROM project_memory WHERE project_id=? AND deleted_at IS NULL ORDER BY created_at DESC", [projectId])) as Row[]).map(toMemory); }
  async listDeletedMemory(projectId: string) { return ((await this.q.all("SELECT * FROM project_memory WHERE project_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC", [projectId])) as Row[]).map(toMemory); }
  async addMemory(input: { projectId: string; content: string; author: string; appRef?: string | null }) {
    const m: MemoryEntry = { appRef: input.appRef?.trim() || null, id: id(), projectId: input.projectId, content: input.content, author: input.author, createdAt: now(), deletedAt: null };
    await this.q.run("INSERT INTO project_memory (id,project_id,content,author,app_ref,created_at) VALUES (?,?,?,?,?,?)", [m.id, m.projectId, m.content, m.author, m.appRef ?? null, m.createdAt]);
    return m;
  }
  async deleteMemory(mid: string) { await this.q.run("UPDATE project_memory SET deleted_at=? WHERE id=? AND deleted_at IS NULL", [now(), mid]); }
  async reviveMemory(mid: string) { await this.q.run("UPDATE project_memory SET deleted_at=NULL WHERE id=?", [mid]); }

  // ── roadmap ──
  async listRoadmap(projectId: string, app?: string | null) {
    const a = app?.trim() || null;
    const rows = a
      ? await this.q.all("SELECT * FROM project_roadmap WHERE project_id=? AND app_ref=? ORDER BY position, created_at", [projectId, a])
      : await this.q.all("SELECT * FROM project_roadmap WHERE project_id=? AND app_ref IS NULL ORDER BY position, created_at", [projectId]);
    return (rows as Row[]).map(toRoadmap);
  }
  async addRoadmapItem(input: { projectId: string; title: string; detail?: string | null; status?: RoadmapItem["status"]; appRef?: string | null }) {
    const a = input.appRef?.trim() || null;
    const posRow = a
      ? await this.q.get("SELECT COALESCE(MAX(position)+1,0) AS n FROM project_roadmap WHERE project_id=? AND app_ref=?", [input.projectId, a])
      : await this.q.get("SELECT COALESCE(MAX(position)+1,0) AS n FROM project_roadmap WHERE project_id=? AND app_ref IS NULL", [input.projectId]);
    const r: RoadmapItem = { id: id(), projectId: input.projectId, title: input.title, detail: input.detail ?? null, status: input.status ?? "planned", position: N(posRow?.n), appRef: a, createdAt: now() };
    await this.q.run("INSERT INTO project_roadmap (id,project_id,title,detail,status,position,app_ref,created_at) VALUES (?,?,?,?,?,?,?,?)", [r.id, r.projectId, r.title, r.detail, r.status, r.position, r.appRef ?? null, r.createdAt]);
    return r;
  }
  async setRoadmapStatus(rid: string, status: RoadmapItem["status"]) { await this.q.run("UPDATE project_roadmap SET status=? WHERE id=?", [status, rid]); }
  async deleteRoadmapItem(rid: string) {
    const r = await this.q.get("SELECT * FROM project_roadmap WHERE id=?", [rid]);
    if (r) await this.toTrash("roadmap", rid, (r.title as string) || "Roadmap item", (r.project_id as string) ?? null, null, { project_roadmap: [r] });
    await this.q.run("DELETE FROM project_roadmap WHERE id=?", [rid]);
  }

  // ── refs ──
  async resolveRef(ref: string) {
    const clean = ref.replace(/^#/, "").trim();
    if (clean.startsWith("proj")) { const r = await this.q.get("SELECT * FROM projects WHERE ref=?", [clean]); return r ? { type: "project" as const, entity: toProject(r) } : null; }
    const r = await this.q.get("SELECT * FROM project_items WHERE ref=?", [clean]); if (!r) return null;
    const item = toItem(r); return { type: item.kind, entity: item };
  }

  // ── log ──
  async listLog(projectId: string, limit = 100) { return ((await this.q.all("SELECT * FROM project_log WHERE project_id=? ORDER BY created_at DESC LIMIT ?", [projectId, limit])) as Row[]).map(toLog); }
  async addLog(input: { projectId: string; actor: string; action: string; sessionId?: string | null }) {
    const e: LogEntry = { id: id(), projectId: input.projectId, actor: input.actor.slice(0, 80), action: input.action.slice(0, 4000), sessionId: input.sessionId ? String(input.sessionId).slice(0, 120) : null, createdAt: now() };
    await this.q.run("INSERT INTO project_log (id,project_id,actor,action,session_id,created_at) VALUES (?,?,?,?,?,?)", [e.id, e.projectId, e.actor, e.action, e.sessionId, e.createdAt]);
    return e;
  }
  async listHumanFeedback(projectId: string, limit = 20) {
    const rows = await this.q.all(
      `SELECT m.card_id, m.kind, m.note, m.created_at, c.title AS card_title, col.board_id
       FROM card_moves m JOIN cards c ON m.card_id=c.id JOIN board_columns col ON c.column_id=col.id JOIN boards b ON col.board_id=b.id
       WHERE b.project_id=? AND m.${this.d.qi("by")}='you' ORDER BY m.created_at DESC LIMIT ?`, [projectId, limit]);
    return (rows as Row[]).map((r): HumanFeedback => ({ cardId: r.card_id as string, cardTitle: r.card_title as string, boardId: r.board_id as string, kind: r.kind as "move" | "feedback", note: (r.note as string) ?? null, createdAt: r.created_at as string }));
  }

  // ── SOP ──
  async listSop(projectId: string, app?: string | null) {
    const a = app?.trim() || null;
    const rows = a
      ? await this.q.all("SELECT * FROM project_sop WHERE project_id=? AND app_ref=? ORDER BY position", [projectId, a])
      : await this.q.all("SELECT * FROM project_sop WHERE project_id=? AND app_ref IS NULL ORDER BY position", [projectId]);
    return (rows as Row[]).map(toSop);
  }
  async addSopStep(input: { projectId: string; text: string; dirRef?: string | null; skillRef?: string | null; appRef?: string | null }) {
    // Numbered within the scope, so each app's SOP reads #1, #2, … of its own.
    const a = input.appRef?.trim() || null;
    const posRow = a
      ? await this.q.get("SELECT COALESCE(MAX(position)+1,0) AS n FROM project_sop WHERE project_id=? AND app_ref=?", [input.projectId, a])
      : await this.q.get("SELECT COALESCE(MAX(position)+1,0) AS n FROM project_sop WHERE project_id=? AND app_ref IS NULL", [input.projectId]);
    const s: SopStep = { id: id(), projectId: input.projectId, position: N(posRow?.n), text: input.text.slice(0, SOP_MAX_TEXT), dirRef: input.dirRef ?? null, skillRef: input.skillRef ?? null, appRef: a, createdAt: now() };
    await this.q.run(`INSERT INTO project_sop (id,project_id,position,${this.d.qi("text")},dir_ref,skill_ref,app_ref,created_at) VALUES (?,?,?,?,?,?,?,?)`, [s.id, s.projectId, s.position, s.text, s.dirRef, s.skillRef, s.appRef, s.createdAt]);
    return s;
  }
  async updateSopStep(sid: string, patch: { text?: string; dirRef?: string | null; skillRef?: string | null }) {
    const cur = await this.q.get("SELECT * FROM project_sop WHERE id=?", [sid]);
    if (!cur) return null;
    const text = patch.text !== undefined ? patch.text.slice(0, SOP_MAX_TEXT) : (cur.text as string);
    const dirRef = patch.dirRef !== undefined ? patch.dirRef : ((cur.dir_ref as string) ?? null);
    const skillRef = patch.skillRef !== undefined ? patch.skillRef : ((cur.skill_ref as string) ?? null);
    await this.q.run("UPDATE project_sop SET text=?, dir_ref=?, skill_ref=? WHERE id=?", [text, dirRef, skillRef, sid]);
    return toSop((await this.q.get("SELECT * FROM project_sop WHERE id=?", [sid]))!);
  }
  async deleteSopStep(sid: string) {
    const r = await this.q.get("SELECT * FROM project_sop WHERE id=?", [sid]);
    if (r) await this.toTrash("sop", sid, ((r.text as string) || "SOP step").slice(0, 120), (r.project_id as string) ?? null, null, { project_sop: [r] });
    await this.q.run("DELETE FROM project_sop WHERE id=?", [sid]);
  }

  // ── notes ──
  async listNotes(projectId: string, app?: string | null) {
    const a = app?.trim() || null;
    const rows = await this.q.all(`SELECT * FROM project_notes WHERE project_id=? AND app_ref ${a ? "=?" : "IS NULL"} ORDER BY pinned DESC, updated_at DESC`, [projectId, ...(a ? [a] : [])]);
    return (rows as Row[]).map(toNote);
  }
  async findNote(nid: string) {
    const r = await this.q.get("SELECT * FROM project_notes WHERE id=?", [nid]);
    return r ? toNote(r) : null;
  }
  async createNote(input: { projectId: string; title: string; content: string; appRef?: string | null; format?: "doc" | "md"; doc?: NoteDoc | null; tags?: string[] }) {
    const n: Note = {
      id: id(), projectId: input.projectId, appRef: input.appRef?.trim() || null, title: input.title, content: input.content,
      format: input.format === "doc" ? "doc" : "md", doc: input.doc ?? null, header: null, footer: null, pageNumbers: false, tags: input.tags ?? [],
      pinned: false, createdAt: now(), updatedAt: now(),
    };
    await this.q.run("INSERT INTO project_notes (id,project_id,app_ref,title,content,format,doc_json,header,footer,tags,pinned,created_at,updated_at) VALUES (?,?,?,?,?,?,?,NULL,NULL,?,0,?,?)",
      [n.id, n.projectId, n.appRef, n.title, n.content, n.format, n.doc ? JSON.stringify(n.doc) : null, JSON.stringify(n.tags), n.createdAt, n.updatedAt]);
    return n;
  }
  async updateNote(nid: string, patch: { title?: string; content?: string; pinned?: boolean; doc?: NoteDoc | null; header?: string | null; footer?: string | null; tags?: string[]; pageNumbers?: boolean }) {
    const cur = await this.q.get("SELECT * FROM project_notes WHERE id=?", [nid]);
    if (!cur) return null;
    const title = patch.title !== undefined ? patch.title : (cur.title as string);
    const content = patch.content !== undefined ? patch.content : (cur.content as string);
    const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : (cur.pinned as number);
    const docJson = patch.doc !== undefined ? (patch.doc ? JSON.stringify(patch.doc) : null) : ((cur.doc_json as string) ?? null);
    const header = patch.header !== undefined ? patch.header : ((cur.header as string) ?? null);
    const footer = patch.footer !== undefined ? patch.footer : ((cur.footer as string) ?? null);
    const tags = patch.tags !== undefined ? JSON.stringify(patch.tags) : ((cur.tags as string) ?? "[]");
    const pageNums = patch.pageNumbers !== undefined ? (patch.pageNumbers ? 1 : 0) : (cur.page_numbers as number);
    await this.q.run("UPDATE project_notes SET title=?, content=?, pinned=?, doc_json=?, header=?, footer=?, tags=?, page_numbers=?, updated_at=? WHERE id=?",
      [title, content, pinned, docJson, header, footer, tags, pageNums, now(), nid]);
    return toNote((await this.q.get("SELECT * FROM project_notes WHERE id=?", [nid]))!);
  }
  async deleteNote(nid: string) {
    const r = await this.q.get("SELECT * FROM project_notes WHERE id=?", [nid]);
    if (r) await this.toTrash("note", nid, (r.title as string) || "Note", (r.project_id as string) ?? null, null, { project_notes: [r] });
    await this.q.run("DELETE FROM project_notes WHERE id=?", [nid]);
  }

  // ── the bin (mirrors SqliteStore: snapshot raw rows, restore re-inserts them with their ids) ──
  private async toTrash(kind: TrashEntry["kind"], entityId: string, label: string, projectId: string | null, origin: string | null, snapshot: Record<string, Row[]>) {
    await this.q.run("INSERT INTO trash (id,kind,entity_id,project_id,label,origin,snapshot,deleted_by,deleted_at) VALUES (?,?,?,?,?,?,?,?,?)",
      [id(), kind, entityId, projectId, label.slice(0, 300), origin, JSON.stringify(snapshot), "you", now()]);
  }
  /** Rows of one table, for a bin snapshot. Table names are internal constants, never user input. */
  private async rows(table: string, where: string, ...args: unknown[]): Promise<Row[]> {
    return (await this.q.all(`SELECT * FROM ${table} WHERE ${where}`, args)) as Row[];
  }
  private async reinsert(table: string, row: Row) {
    const cols = Object.keys(row);
    await this.q.run(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, cols.map((c) => row[c]));
  }
  async listTrash(limit = 200) {
    return ((await this.q.all("SELECT * FROM trash ORDER BY deleted_at DESC LIMIT ?", [Math.min(limit, 500)])) as Row[]).map(toTrash);
  }
  async restoreTrash(tid: string) {
    const t = await this.q.get("SELECT * FROM trash WHERE id=?", [tid]);
    if (!t) return null;
    const snap = JSON.parse(t.snapshot as string) as Record<string, Row[]>;
    const order = ["projects", "boards", "board_columns", "cards", "card_moves", "flows", "project_docs", "project_notes", "project_sop", "project_items", "project_roadmap", "project_memory", "project_log", "project_assets", "drive_nodes", "app_connections"];
    const tables = [...order.filter((x) => snap[x]), ...Object.keys(snap).filter((x) => !order.includes(x))];
    // All or nothing — see SqliteStore.restoreTrash for why a half-restore is worse than none.
    await this.q.run("BEGIN");
    try {
      for (const table of tables) for (const row of snap[table] ?? []) await this.reinsert(table, row);
      await this.q.run("DELETE FROM trash WHERE id=?", [tid]);
      await this.q.run("COMMIT");
    } catch (e) {
      await this.q.run("ROLLBACK").catch(() => {});
      throw new RestoreBlocked(explainRestoreFailure(e, t));
    }
    return toTrash(t);
  }
  private keysIn(snapshotJson: string): string[] {
    try {
      const snap = JSON.parse(snapshotJson) as Record<string, Row[]>;
      return Object.values(snap).flat().map((r) => (r?.object_key as string) || "").filter(Boolean);
    } catch { return []; }
  }
  /** Keys nothing live (or still binned) points at — see SqliteStore.unreferenced for why. */
  private async unreferenced(keys: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const k of keys) {
      const a = await this.q.get("SELECT 1 AS x FROM project_assets WHERE object_key=? LIMIT 1", [k]);
      const d = await this.q.get("SELECT 1 AS x FROM drive_nodes WHERE object_key=? LIMIT 1", [k]);
      const t = await this.q.get("SELECT 1 AS x FROM trash WHERE snapshot LIKE ? LIMIT 1", [`%${k}%`]);
      if (!a && !d && !t) out.push(k);
    }
    return out;
  }
  async purgeTrash(tid: string) {
    const t = await this.q.get("SELECT * FROM trash WHERE id=?", [tid]);
    const keys = t ? this.keysIn(t.snapshot as string) : [];
    await this.q.run("DELETE FROM trash WHERE id=?", [tid]);
    return this.unreferenced(keys);
  }
  async emptyTrash() {
    const keys = ((await this.q.all("SELECT snapshot FROM trash")) as Row[]).flatMap((r) => this.keysIn(r.snapshot as string));
    await this.q.run("DELETE FROM trash");
    return this.unreferenced(keys);
  }

  /* ── app-wise connections (a Frappe bench only) — see SqliteStore for the one-row-two-views note. ── */
  private async connectionView(r: Row, self: string): Promise<AppConnectionView | null> {
    const c = toAppConnection(r);
    const inbound = c.projectId !== self;
    const far = await this.q.get("SELECT name, ref, framework, root_path, frappe_app, bench_path FROM projects WHERE id=?", [inbound ? c.projectId : c.connectedId]);
    if (!far) return null;
    // Same path resolution as SqliteStore + lib/connections.ts — one answer everywhere.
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
      ? await this.rows("app_connections", "project_id=? AND app_ref=?", projectId, a)
      : await this.rows("app_connections", "project_id=?", projectId);
    // Scoped to an app: only what points at THAT app, or at the project as a whole. See SqliteStore.
    const inbound = a
      ? await this.rows("app_connections", "connected_id=? AND (connected_app=? OR connected_app='')", projectId, a)
      : await this.rows("app_connections", "connected_id=?", projectId);
    // Dedupe by row id — a same-bench connection satisfies both queries. See SqliteStore.
    const seen = new Set<string>();
    const views: AppConnectionView[] = [];
    for (const r of [...owned, ...inbound]) {
      const k = r.id as string;
      if (seen.has(k)) continue;
      seen.add(k);
      const v = await this.connectionView(r, projectId);
      if (v) views.push(v);
    }
    return views.sort((x, y) => (x.inbound === y.inbound ? x.otherName.localeCompare(y.otherName) : x.inbound ? 1 : -1));
  }
  async addAppConnection(input: { projectId: string; appRef: string; connectedId: string; connectedApp?: string | null; role?: string | null; note?: string | null }) {
    const c: AppConnection = {
      id: id(), projectId: input.projectId, appRef: input.appRef, connectedId: input.connectedId,
      connectedApp: input.connectedApp || null, role: input.role ?? null, note: input.note ?? null,
      createdAt: now(), updatedAt: now(),
    };
    await this.q.run("INSERT INTO app_connections (id,project_id,app_ref,connected_id,connected_app,role,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      // >>> '' not NULL — see the schema: a NULL slips past UNIQUE and duplicates freely.
      [c.id, c.projectId, c.appRef, c.connectedId, c.connectedApp ?? "", c.role, c.note, c.createdAt, c.updatedAt]);
    return c;
  }
  async updateAppConnection(cid: string, patch: { role?: string | null; note?: string | null }) {
    const cur = await this.q.get("SELECT * FROM app_connections WHERE id=?", [cid]);
    if (!cur) return null;
    const role = patch.role !== undefined ? patch.role : ((cur.role as string) ?? null);
    const note = patch.note !== undefined ? patch.note : ((cur.note as string) ?? null);
    await this.q.run("UPDATE app_connections SET role=?, note=?, updated_at=? WHERE id=?", [role, note, now(), cid]);
    return toAppConnection((await this.q.get("SELECT * FROM app_connections WHERE id=?", [cid]))!);
  }
  async deleteAppConnection(cid: string) {
    const r = await this.q.get("SELECT * FROM app_connections WHERE id=?", [cid]);
    if (r) {
      const far = await this.q.get("SELECT name FROM projects WHERE id=?", [r.connected_id]);
      await this.toTrash("connection", cid, `${r.app_ref} → ${(far?.name as string) ?? "a project"}`, (r.project_id as string) ?? null,
        (r.role as string) ?? null, { app_connections: [r] });
    }
    await this.q.run("DELETE FROM app_connections WHERE id=?", [cid]);
  }

  /* ── raw snapshot (migration only) — see SqliteStore's note and lib/migrate.ts. ── */
  private assertTable(table: string) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(table)) throw new Error(`refusing an unrecognised table name: ${table}`);
  }
  async rawTables(): Promise<string[]> {
    const rows = this.backend === "postgres"
      ? await this.q.all("SELECT tablename AS name FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
      : await this.q.all("SELECT table_name AS name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name");
    return (rows as Row[]).map((r) => String(r.name));
  }
  async rawRead(table: string, offset: number, limit: number): Promise<Row[]> {
    this.assertTable(table);
    try { return (await this.q.all(`SELECT * FROM ${this.d.qi(table)} LIMIT ? OFFSET ?`, [limit, offset])) as Row[]; }
    catch { return []; }
  }
  async rawWrite(table: string, rows: Row[]): Promise<void> {
    this.assertTable(table);
    for (const row of rows) {
      const cols = Object.keys(row);
      if (!cols.length) continue;
      /*
        >>> Values arrive from ANOTHER engine: SQLite stores booleans as 0/1 and has no Date type,
        while the drivers hand back real Dates and Buffers. Normalising here keeps a round trip
        (sqlite → mariadb → sqlite) byte-identical instead of quietly re-typing every flag.
      */
      const vals = cols.map((c) => {
        const v = row[c];
        if (v instanceof Date) return v.toISOString();
        if (typeof v === "boolean") return v ? 1 : 0;
        if (Buffer.isBuffer(v)) return v.toString("utf8");
        return v;
      });
      // Re-runnable: a second pass over the same table updates rather than collides.
      const conflict = cols.includes("id") ? ["id"] : [cols[0]];
      await this.q.run(this.d.upsert(this.d.qi(table), cols, conflict, cols), vals);
    }
  }
  async rawCount(table: string): Promise<number> {
    this.assertTable(table);
    try { return N(((await this.q.get(`SELECT COUNT(*) AS n FROM ${this.d.qi(table)}`)) as Row).n); }
    catch { return 0; }
  }

  // ── folders ──
  async listFolders(projectId: string) { return ((await this.q.all("SELECT * FROM project_folders WHERE project_id=? ORDER BY path", [projectId])) as Row[]).map(toFolder); }
  async createFolder(input: { projectId: string; path: string }) {
    const f: AssetFolder = { id: id(), projectId: input.projectId, path: input.path, createdAt: now() };
    await this.q.run(this.d.insertIgnore("project_folders", ["id", "project_id", "path", "created_at"]), [f.id, f.projectId, f.path, f.createdAt]);
    return toFolder((await this.q.get("SELECT * FROM project_folders WHERE project_id=? AND path=?", [input.projectId, input.path]))!);
  }
  async deleteFolder(fid: string) {
    // >>> RESTRICTION: default system folders are permanent (see sqlite.ts).
    const r = await this.q.get("SELECT path FROM project_folders WHERE id=?", [fid]);
    if (r && isDefaultFolder(r.path as string)) return;
    await this.q.run("DELETE FROM project_folders WHERE id=?", [fid]);
  }

  // ── assets ──
  async listAssets(projectId: string, folder?: string, app?: string | null) {
    const a = app?.trim() || null;
    const where = `project_id=?${folder ? " AND folder=?" : ""} AND app_ref ${a ? "=?" : "IS NULL"}`;
    const args = [projectId, ...(folder ? [folder] : []), ...(a ? [a] : [])];
    const rows = await this.q.all(`SELECT * FROM project_assets WHERE ${where} ORDER BY created_at DESC`, args);
    return (rows as Row[]).map(toAsset);
  }
  async getAsset(aid: string) { const r = await this.q.get("SELECT * FROM project_assets WHERE id=?", [aid]); return r ? toAsset(r) : null; }
  async upsertAsset(input: { projectId: string; folder: string; name: string; key: string; contentType: string; size: number; appRef?: string | null }) {
    const ts = now();
    const a = input.appRef?.trim() || null;
    const existing = await this.q.get(`SELECT * FROM project_assets WHERE project_id=? AND folder=? AND name=? AND app_ref ${a ? "=?" : "IS NULL"}`, [input.projectId, input.folder, input.name, ...(a ? [a] : [])]);
    if (existing) {
      await this.q.run("UPDATE project_assets SET object_key=?, content_type=?, size=?, updated_at=? WHERE id=?", [input.key, input.contentType, input.size, ts, existing.id]);
      return toAsset((await this.q.get("SELECT * FROM project_assets WHERE id=?", [existing.id]))!);
    }
    const aid = id();
    await this.q.run("INSERT INTO project_assets (id,project_id,folder,name,object_key,content_type,size,tags,app_ref,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'[]',?,?,?)",
      [aid, input.projectId, input.folder, input.name, input.key, input.contentType, input.size, a, ts, ts]);
    return toAsset((await this.q.get("SELECT * FROM project_assets WHERE id=?", [aid]))!);
  }
  async updateAsset(aid: string, patch: { tags?: string[] }) {
    const cur = await this.getAsset(aid); if (!cur) return null;
    await this.q.run("UPDATE project_assets SET tags=?, updated_at=? WHERE id=?", [JSON.stringify(patch.tags ?? cur.tags), now(), aid]);
    return this.getAsset(aid);
  }
  async moveAsset(aid: string, toFolder: string, newKey: string) {
    const cur = await this.getAsset(aid); if (!cur) return null;
    await this.q.run("UPDATE project_assets SET folder=?, object_key=?, updated_at=? WHERE id=?", [toFolder, newKey, now(), aid]);
    return this.getAsset(aid);
  }
  async deleteAsset(aid: string) {
    // Bytes stay until the bin entry is purged, so a restore still resolves to the file.
    const r = await this.q.get("SELECT * FROM project_assets WHERE id=?", [aid]);
    if (r) await this.toTrash("asset", aid, (r.name as string) || "Asset", (r.project_id as string) ?? null, `${r.folder}${r.app_ref ? ` · ${r.app_ref}` : ""}`, { project_assets: [r] });
    await this.q.run("DELETE FROM project_assets WHERE id=?", [aid]);
  }
  async setProjectLogo(projectId: string, assetId: string | null) { await this.q.run("UPDATE projects SET logo_asset_id=? WHERE id=?", [assetId, projectId]); }
  async setProjectPalette(projectId: string, palette: PaletteColor[]) { await this.q.run("UPDATE projects SET palette_json=? WHERE id=?", [JSON.stringify(palette), projectId]); }
  async setProjectStructure(projectId: string, structure: StructureDoc | null) {
    await this.q.run("UPDATE projects SET structure_json=?, updated_at=? WHERE id=?", [structure ? JSON.stringify(structure) : null, now(), projectId]);
    return this.getProject(projectId);
  }

  // ── icons ──
  async listIconConfig(projectId: string) { return ((await this.q.all(`SELECT * FROM project_icons WHERE project_id=? ORDER BY scope, ${this.d.qi("key")}`, [projectId])) as Row[]).map(toIcon); }
  async setIconConfig(input: { projectId: string; scope: IconConfig["scope"]; key: string; assetId: string }) {
    await this.q.run(this.d.upsert("project_icons", ["id", "project_id", "scope", "key", "asset_id"], ["project_id", "scope", "key"], ["asset_id"]), [id(), input.projectId, input.scope, input.key, input.assetId]);
    return toIcon((await this.q.get(`SELECT * FROM project_icons WHERE project_id=? AND scope=? AND ${this.d.qi("key")}=?`, [input.projectId, input.scope, input.key]))!);
  }
  async deleteIconConfig(iid: string) { await this.q.run("DELETE FROM project_icons WHERE id=?", [iid]); }

  // ── the marks a person put on a `.claude` session — mirrors sqlite.ts, same "no marks, no row" ──
  async listClaudeSessionMarks() {
    return ((await this.q.all("SELECT * FROM claude_session_names ORDER BY updated_at DESC")) as Row[]).map(toSessionMark);
  }
  private async mark(sid: string, patch: { name?: string | null; starred?: boolean }) {
    const cur = await this.q.get("SELECT * FROM claude_session_names WHERE session_id=?", [sid]);
    const name = patch.name !== undefined ? (patch.name?.trim() || "") : ((cur?.name as string) ?? "");
    const starred = patch.starred !== undefined ? patch.starred : !!N(cur?.starred);
    if (!name && !starred) { await this.q.run("DELETE FROM claude_session_names WHERE session_id=?", [sid]); return null; }
    await this.q.run(this.d.upsert("claude_session_names", ["id", "session_id", "name", "starred", "updated_at"], ["session_id"], ["name", "starred", "updated_at"]), [id(), sid, name, starred ? 1 : 0, now()]);
    return toSessionMark((await this.q.get("SELECT * FROM claude_session_names WHERE session_id=?", [sid]))!);
  }
  async setClaudeSessionName(sid: string, name: string | null) { return this.mark(sid, { name }); }
  async setClaudeSessionStar(sid: string, starred: boolean) { return this.mark(sid, { starred }); }

  // ── cheatsheets ──
  async listCheatsheets(projectId: string) { return ((await this.q.all("SELECT * FROM project_cheatsheets WHERE project_id=? ORDER BY library", [projectId])) as Row[]).map(toCheatsheet); }
  async getCheatsheet(projectId: string, library: string) { const r = await this.q.get("SELECT * FROM project_cheatsheets WHERE project_id=? AND library=?", [projectId, library]); return r ? toCheatsheet(r) : null; }
  async setCheatsheet(input: { projectId: string; library: string; content: string; version?: string | null }) {
    await this.q.run(this.d.upsert("project_cheatsheets", ["id", "project_id", "library", "content", "version", "updated_at"], ["project_id", "library"], ["content", "version", "updated_at"]),
      [id(), input.projectId, input.library, input.content, input.version ?? null, now()]);
    return toCheatsheet((await this.q.get("SELECT * FROM project_cheatsheets WHERE project_id=? AND library=?", [input.projectId, input.library]))!);
  }
  async deleteCheatsheet(cid: string) { await this.q.run("DELETE FROM project_cheatsheets WHERE id=?", [cid]); }

  // ── docs ──
  async listDocs(projectId: string, kind?: "dev" | "user", app?: string | null) {
    const a = app?.trim() || null;
    const where = `project_id=?${kind ? " AND kind=?" : ""} AND app_ref ${a ? "=?" : "IS NULL"}`;
    const args = [projectId, ...(kind ? [kind] : []), ...(a ? [a] : [])];
    return ((await this.q.all(`SELECT * FROM project_docs WHERE ${where} ORDER BY ${kind ? "title" : "kind, title"}`, args)) as Row[]).map(toDoc);
  }
  async getDoc(did: string) { const r = await this.q.get("SELECT * FROM project_docs WHERE id=?", [did]); return r ? toDoc(r) : null; }
  async createDoc(input: { projectId: string; kind: "dev" | "user"; title: string; content: string; appRef?: string | null }) {
    const d: Doc = { appRef: input.appRef?.trim() || null, id: id(), projectId: input.projectId, kind: input.kind, title: input.title, content: input.content, updatedAt: now() };
    await this.q.run("INSERT INTO project_docs (id,project_id,kind,title,content,app_ref,updated_at) VALUES (?,?,?,?,?,?,?)", [d.id, d.projectId, d.kind, d.title, d.content, d.appRef ?? null, d.updatedAt]);
    return d;
  }
  async updateDoc(did: string, patch: { title?: string; content?: string }) {
    const cur = await this.getDoc(did); if (!cur) return null;
    await this.q.run("UPDATE project_docs SET title=?, content=?, updated_at=? WHERE id=?", [patch.title ?? cur.title, patch.content ?? cur.content, now(), did]);
    return this.getDoc(did);
  }
  async deleteDoc(did: string) {
    const r = await this.q.get("SELECT * FROM project_docs WHERE id=?", [did]);
    if (r) await this.toTrash("doc", did, (r.title as string) || "Doc", (r.project_id as string) ?? null, (r.kind as string) ?? null, { project_docs: [r] });
    await this.q.run("DELETE FROM project_docs WHERE id=?", [did]);
  }

  // ── Drive ──
  async listDrive(parentId: string | null) {
    const order = `ORDER BY kind='file', ${this.d.ciOrder("name")}`;
    const rows = parentId == null
      ? await this.q.all(`SELECT * FROM drive_nodes WHERE parent_id IS NULL ${order}`)
      : await this.q.all(`SELECT * FROM drive_nodes WHERE parent_id=? ${order}`, [parentId]);
    return (rows as Row[]).map(toDrive);
  }
  async searchDrive(query: string, limit = 200) {
    const rows = await this.q.all(`SELECT * FROM drive_nodes WHERE name LIKE ? ESCAPE '!' ORDER BY kind='file', ${this.d.ciOrder("name")} LIMIT ?`, [likeLiteral(query), limit]);
    return (rows as Row[]).map(toDrive);
  }
  async getDriveNode(nid: string) { const r = await this.q.get("SELECT * FROM drive_nodes WHERE id=?", [nid]); return r ? toDrive(r) : null; }
  async drivePath(nid: string) {
    const out: DriveNode[] = []; let cur = await this.getDriveNode(nid);
    while (cur) { out.unshift(cur); cur = cur.parentId ? await this.getDriveNode(cur.parentId) : null; if (out.length > 50) break; }
    return out;
  }
  async driveSubtree(nid: string) {
    const out: DriveNode[] = []; const stack = [nid];
    while (stack.length) {
      const node = await this.getDriveNode(stack.pop()!); if (!node) continue;
      out.push(node);
      for (const r of (await this.q.all("SELECT id FROM drive_nodes WHERE parent_id=?", [node.id])) as Row[]) stack.push(r.id as string);
      if (out.length > 5000) break;
    }
    return out;
  }
  async createDriveFolder(input: { parentId: string | null; name: string; color?: string | null; addedBy?: string }) {
    const n: DriveNode = { id: id(), parentId: input.parentId, kind: "folder", name: input.name, objectKey: null, contentType: null, size: 0, color: input.color ?? null, addedBy: input.addedBy ?? "you", createdAt: now(), updatedAt: now() };
    await this.q.run("INSERT INTO drive_nodes (id,parent_id,kind,name,object_key,content_type,size,color,added_by,created_at,updated_at) VALUES (?,?,'folder',?,NULL,NULL,0,?,?,?,?)", [n.id, n.parentId, n.name, n.color, n.addedBy, n.createdAt, n.updatedAt]);
    return n;
  }
  async upsertDriveFile(input: { parentId: string | null; name: string; contentType: string; size: number; addedBy?: string }) {
    const existing = (input.parentId == null
      ? await this.q.get("SELECT * FROM drive_nodes WHERE parent_id IS NULL AND name=? AND kind='file'", [input.name])
      : await this.q.get("SELECT * FROM drive_nodes WHERE parent_id=? AND name=? AND kind='file'", [input.parentId, input.name]));
    if (existing) {
      await this.q.run("UPDATE drive_nodes SET content_type=?, size=?, updated_at=? WHERE id=?", [input.contentType, input.size, now(), existing.id]);
      return toDrive((await this.q.get("SELECT * FROM drive_nodes WHERE id=?", [existing.id]))!);
    }
    const nid = id();
    await this.q.run("INSERT INTO drive_nodes (id,parent_id,kind,name,object_key,content_type,size,color,added_by,created_at,updated_at) VALUES (?,?,'file',?,?,?,?,NULL,?,?,?)", [nid, input.parentId, input.name, `drive/${nid}`, input.contentType, input.size, input.addedBy ?? "you", now(), now()]);
    return toDrive((await this.q.get("SELECT * FROM drive_nodes WHERE id=?", [nid]))!);
  }
  async updateDriveNode(nid: string, patch: { name?: string; color?: string | null; parentId?: string | null }) {
    const cur = await this.getDriveNode(nid); if (!cur) return null;
    await this.q.run("UPDATE drive_nodes SET name=?, color=?, parent_id=?, updated_at=? WHERE id=?", [patch.name ?? cur.name, patch.color !== undefined ? patch.color : cur.color, patch.parentId !== undefined ? patch.parentId : cur.parentId, now(), nid]);
    return this.getDriveNode(nid);
  }
  async deleteDriveNode(nid: string) {
    const ids: string[] = []; const stack = [nid];
    while (stack.length && ids.length < 5000) {
      const cur = stack.shift()!;
      ids.push(cur);
      for (const c of (await this.q.all("SELECT id FROM drive_nodes WHERE parent_id=?", [cur])) as Row[]) stack.push(c.id as string);
    }
    const rows: Row[] = [];
    for (const i of ids) { const r = await this.q.get("SELECT * FROM drive_nodes WHERE id=?", [i]); if (r) rows.push(r); }
    if (rows.length) {
      const root = rows[0];
      await this.toTrash("drive", nid, (root.name as string) || "Drive item", null,
        root.kind === "folder" ? `folder · ${rows.length - 1} inside` : "file", { drive_nodes: rows });
    }
    await this.q.run("DELETE FROM drive_nodes WHERE id=?", [nid]);
  }

  // ── flows ──
  async listFlows(projectId?: string) {
    const rows = projectId ? await this.q.all("SELECT * FROM flows WHERE project_id=? ORDER BY updated_at DESC", [projectId]) : await this.q.all("SELECT * FROM flows ORDER BY updated_at DESC");
    return (rows as Row[]).map(toFlow);
  }
  async getFlow(fid: string) { const r = await this.q.get("SELECT * FROM flows WHERE id=?", [fid]); return r ? toFlow(r) : null; }
  async createFlow(input: { projectId?: string | null; title: string; kind: FlowKind; scene: string }) {
    const f: Flow = { id: id(), projectId: input.projectId ?? null, title: input.title, kind: input.kind, scene: input.scene, createdAt: now(), updatedAt: now() };
    await this.q.run("INSERT INTO flows (id,project_id,title,kind,scene,created_at,updated_at) VALUES (?,?,?,?,?,?,?)", [f.id, f.projectId, f.title, f.kind, f.scene, f.createdAt, f.updatedAt]);
    return f;
  }
  async updateFlow(fid: string, patch: Partial<Pick<Flow, "title" | "kind" | "scene">>) {
    const cur = await this.getFlow(fid); if (!cur) return null;
    await this.q.run("UPDATE flows SET title=?, kind=?, scene=?, updated_at=? WHERE id=?", [patch.title ?? cur.title, patch.kind ?? cur.kind, patch.scene ?? cur.scene, now(), fid]);
    return this.getFlow(fid);
  }
  async deleteFlow(fid: string) {
    const r = await this.q.get("SELECT * FROM flows WHERE id=?", [fid]);
    if (r) await this.toTrash("flow", fid, (r.title as string) || "Mind-map", (r.project_id as string) ?? null, (r.kind as string) ?? null, { flows: [r] });
    await this.q.run("DELETE FROM flows WHERE id=?", [fid]);
  }

  // ── boards ──
  async listBoards(projectId?: string) {
    const rows = projectId ? await this.q.all("SELECT * FROM boards WHERE project_id=? ORDER BY updated_at DESC", [projectId]) : await this.q.all("SELECT * FROM boards ORDER BY updated_at DESC");
    return (rows as Row[]).map(toBoard);
  }
  async getBoard(bid: string) {
    const b = await this.q.get("SELECT * FROM boards WHERE id=?", [bid]); if (!b) return null;
    const columns = ((await this.q.all("SELECT * FROM board_columns WHERE board_id=? ORDER BY position", [bid])) as Row[]).map(toColumn);
    const cards = ((await this.q.all(
      `SELECT c.*, (SELECT COUNT(*) FROM card_moves m WHERE m.card_id=c.id AND m.kind='move') AS move_count
       FROM cards c JOIN board_columns col ON c.column_id=col.id WHERE col.board_id=? ORDER BY c.position`, [bid])) as Row[])
      .map((r) => ({ ...toCard(r), moveCount: N(r.move_count) }));
    return { ...toBoard(b), columns, cards };
  }
  async createBoard(input: { projectId?: string | null; title: string }) {
    const bid = await this.createBoardFor(input.projectId ?? null, input.title);
    return toBoard((await this.q.get("SELECT * FROM boards WHERE id=?", [bid]))!);
  }
  async updateBoard(bid: string, patch: { title: string }) {
    const cur = await this.q.get("SELECT * FROM boards WHERE id=?", [bid]);
    if (!cur) return null;
    await this.q.run("UPDATE boards SET title=?, updated_at=? WHERE id=?", [patch.title, now(), bid]);
    return toBoard((await this.q.get("SELECT * FROM boards WHERE id=?", [bid]))!);
  }
  async deleteBoard(bid: string) {
    const board = await this.q.get("SELECT * FROM boards WHERE id=?", [bid]);
    if (board) {
      const cols = await this.rows("board_columns", "board_id=?", bid);
      const cards: Row[] = [];
      for (const c of cols) cards.push(...await this.rows("cards", "column_id=?", c.id));
      const moves: Row[] = [];
      for (const c of cards) moves.push(...await this.rows("card_moves", "card_id=?", c.id));
      await this.toTrash("board", bid, (board.title as string) || "Board", (board.project_id as string) ?? null,
        `${cols.length} lanes · ${cards.length} cards`, { boards: [board], board_columns: cols, cards, card_moves: moves });
    }
    await this.q.run("DELETE FROM boards WHERE id=?", [bid]);
  }

  // ── columns ──
  async createColumn(input: { boardId: string; title: string; color?: string | null; kind?: string | null }) {
    const c: BoardColumn = { id: id(), boardId: input.boardId, title: input.title, position: await this.maxPos("board_columns", "board_id", input.boardId), color: input.color ?? null, kind: input.kind ?? null };
    await this.q.run("INSERT INTO board_columns (id,board_id,title,position,color,kind) VALUES (?,?,?,?,?,?)", [c.id, c.boardId, c.title, c.position, c.color, c.kind]);
    return c;
  }
  async renameColumn(cid: string, title: string) { await this.q.run("UPDATE board_columns SET title=? WHERE id=?", [title, cid]); }
  async deleteColumn(cid: string) {
    const col = await this.q.get("SELECT * FROM board_columns WHERE id=?", [cid]);
    if (col) {
      const cards = await this.rows("cards", "column_id=?", cid);
      const moves: Row[] = [];
      for (const c of cards) moves.push(...await this.rows("card_moves", "card_id=?", c.id));
      const board = await this.q.get("SELECT title, project_id FROM boards WHERE id=?", [col.board_id]);
      await this.toTrash("column", cid, (col.title as string) || "Lane", (board?.project_id as string) ?? null,
        `${(board?.title as string) ?? "Board"} · ${cards.length} cards`, { board_columns: [col], cards, card_moves: moves });
    }
    await this.q.run("DELETE FROM board_columns WHERE id=?", [cid]);
  }

  // ── cards ──
  // >>> RULE: mirror sqlite.ts — a card's history logs create + edit + shift, each a
  // card_moves row so it is timestamped. Only 'move' rows count as shifts (moveCount).
  private async logCardEvent(cardId: string, kind: "create" | "edit", toCol: string | null, note: string | null, by: string) {
    // `by` is a RESERVED word — quote it like the move/feedback inserts below, or MariaDB
    // rejects every card create and edit (this one was missed when they were written).
    await this.q.run(`INSERT INTO card_moves (id,card_id,kind,from_col,to_col,note,${this.d.qi("by")},created_at) VALUES (?,?,?,?,?,?,?,?)`, [id(), cardId, kind, null, toCol, note, by, now()]);
  }
  async createCard(input: { columnId: string; title: string; body?: string | null; tags?: string[]; appRef?: string | null; by?: string }) {
    const c: Card = { id: id(), ref: await this.nextRef("card"), columnId: input.columnId, appRef: input.appRef?.trim() || null, title: input.title, body: input.body ?? null, tags: input.tags ?? [], priority: null, position: await this.maxPos("cards", "column_id", input.columnId), createdAt: now(), updatedAt: now() };
    await this.q.run("INSERT INTO cards (id,ref,column_id,app_ref,title,body,tags,priority,position,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", [c.id, c.ref, c.columnId, c.appRef ?? null, c.title, c.body, JSON.stringify(c.tags), c.priority, c.position, c.createdAt, c.updatedAt]);
    const col = await this.q.get("SELECT title FROM board_columns WHERE id=?", [input.columnId]);
    await this.logCardEvent(c.id, "create", (col?.title as string) ?? null, null, input.by ?? "ai");
    return c;
  }
  async getCard(cid: string) { const r = await this.q.get("SELECT * FROM cards WHERE id=?", [cid]); return r ? toCard(r) : null; }
  async updateCard(cid: string, patch: Partial<Pick<Card, "title" | "body" | "tags" | "priority" | "appRef">>, by?: string) {
    const r = await this.q.get("SELECT * FROM cards WHERE id=?", [cid]); if (!r) return null;
    const cur = toCard(r);
    await this.q.run("UPDATE cards SET title=?, body=?, tags=?, priority=?, app_ref=?, updated_at=? WHERE id=?", [patch.title ?? cur.title, patch.body !== undefined ? patch.body : cur.body, JSON.stringify(patch.tags ?? cur.tags), patch.priority !== undefined ? patch.priority : cur.priority, patch.appRef !== undefined ? (patch.appRef?.trim() || null) : cur.appRef, now(), cid]);
    const note = cardEditNote(cur, patch);
    if (note) await this.logCardEvent(cid, "edit", null, note, by ?? "ai");
    return toCard((await this.q.get("SELECT * FROM cards WHERE id=?", [cid]))!);
  }
  async moveCard(cid: string, toColumnId: string, toPosition: number, opts?: { note?: string | null; by?: string }) {
    const card = await this.q.get("SELECT * FROM cards WHERE id=?", [cid]); if (!card) return;
    const fromColumnId = card.column_id as string;
    await this.q.run("UPDATE cards SET column_id=?, updated_at=? WHERE id=?", [toColumnId, now(), cid]);
    const target = ((await this.q.all("SELECT id FROM cards WHERE column_id=? AND id<>? ORDER BY position", [toColumnId, cid])) as Row[]).map((r) => r.id as string);
    target.splice(Math.max(0, Math.min(toPosition, target.length)), 0, cid);
    for (let i = 0; i < target.length; i++) await this.q.run("UPDATE cards SET position=? WHERE id=?", [i, target[i]]);
    if (fromColumnId !== toColumnId) {
      const src = ((await this.q.all("SELECT id FROM cards WHERE column_id=? ORDER BY position", [fromColumnId])) as Row[]).map((r) => r.id as string);
      for (let i = 0; i < src.length; i++) await this.q.run("UPDATE cards SET position=? WHERE id=?", [i, src[i]]);
      const nameOf = async (colId: string) => ((await this.q.get("SELECT title FROM board_columns WHERE id=?", [colId]))?.title as string) ?? null;
      await this.q.run(`INSERT INTO card_moves (id,card_id,kind,from_col,to_col,note,${this.d.qi("by")},created_at) VALUES (?,?,'move',?,?,?,?,?)`, [id(), cid, await nameOf(fromColumnId), await nameOf(toColumnId), opts?.note ?? null, opts?.by ?? "ai", now()]);
    }
  }
  async deleteCard(cid: string) {
    const card = await this.q.get("SELECT * FROM cards WHERE id=?", [cid]);
    if (card) {
      const where = await this.q.get("SELECT b.title AS board, c.title AS lane, b.project_id AS pid FROM board_columns c JOIN boards b ON c.board_id=b.id WHERE c.id=?", [card.column_id]);
      await this.toTrash("card", cid, (card.title as string) || "Card", (where?.pid as string) ?? null,
        where ? `${where.board} · ${where.lane}` : null,
        { cards: [card], card_moves: await this.rows("card_moves", "card_id=?", cid) });
    }
    await this.q.run("DELETE FROM cards WHERE id=?", [cid]);
  }
  async addCardFeedback(input: { cardId: string; note: string; by?: string }) {
    const m: CardMove = { id: id(), cardId: input.cardId, kind: "feedback", fromCol: null, toCol: null, note: input.note, by: input.by ?? "you", createdAt: now() };
    await this.q.run(`INSERT INTO card_moves (id,card_id,kind,from_col,to_col,note,${this.d.qi("by")},created_at) VALUES (?,?,'feedback',NULL,NULL,?,?,?)`, [m.id, m.cardId, m.note, m.by, m.createdAt]);
    await this.q.run("UPDATE cards SET updated_at=? WHERE id=?", [now(), input.cardId]);
    return m;
  }
  async listCardMoves(cardId: string) { return ((await this.q.all("SELECT * FROM card_moves WHERE card_id=? ORDER BY created_at DESC", [cardId])) as Row[]).map(toCardMove); }

  // ── api keys ──
  async listApiKeys() { return ((await this.q.all("SELECT id,name,prefix,created_at,last_used_at FROM api_keys ORDER BY created_at DESC")) as Row[]).map(toApiKey); }
  async countApiKeys() { return N((await this.q.get("SELECT COUNT(*) AS n FROM api_keys"))?.n); }
  async createApiKey(input: { name: string; keyHash: string; prefix: string }) {
    const k: ApiKey = { id: id(), name: input.name, prefix: input.prefix, createdAt: now(), lastUsedAt: null };
    await this.q.run("INSERT INTO api_keys (id,name,prefix,key_hash,created_at,last_used_at) VALUES (?,?,?,?,?,NULL)", [k.id, k.name, k.prefix, input.keyHash, k.createdAt]);
    return k;
  }
  async findApiKeyByHash(keyHash: string) { const r = await this.q.get("SELECT id,name,prefix,created_at,last_used_at FROM api_keys WHERE key_hash=?", [keyHash]); return r ? toApiKey(r) : null; }
  async touchApiKey(kid: string) { await this.q.run("UPDATE api_keys SET last_used_at=? WHERE id=?", [now(), kid]); }
  async revokeApiKey(kid: string) { await this.q.run("DELETE FROM api_keys WHERE id=?", [kid]); }

  // ── forge credentials ──
  async listForgeCredentials() { return ((await this.q.all("SELECT id,label,host,token_type,token_tail,username,created_at,last_used_at FROM forge_credentials ORDER BY created_at DESC")) as Row[]).map(toForge); }
  async getForgeCredential(fid: string) { const r = await this.q.get("SELECT * FROM forge_credentials WHERE id=?", [fid]); return r ? { ...toForge(r), tokenEnc: r.token_enc as string } : null; }
  async createForgeCredential(input: { label: string; host: string; tokenType: string; tokenEnc: string; tokenTail: string; username: string | null }) {
    const c: ForgeCredential = { id: id(), label: input.label, host: input.host, tokenType: input.tokenType, tokenTail: input.tokenTail, username: input.username, createdAt: now(), lastUsedAt: null };
    await this.q.run("INSERT INTO forge_credentials (id,label,host,token_type,token_enc,token_tail,username,created_at,last_used_at) VALUES (?,?,?,?,?,?,?,?,NULL)", [c.id, c.label, c.host, c.tokenType, input.tokenEnc, c.tokenTail, c.username, c.createdAt]);
    return c;
  }
  async touchForgeCredential(fid: string) { await this.q.run("UPDATE forge_credentials SET last_used_at=? WHERE id=?", [now(), fid]); }
  async deleteForgeCredential(fid: string) {
    await this.q.run("DELETE FROM forge_credentials WHERE id=?", [fid]);
    await this.q.run("UPDATE projects SET forge_credential_id=NULL WHERE forge_credential_id=?", [fid]);
  }

  // ── abbreviations ──
  async listAbbreviations() { return ((await this.q.all(`SELECT * FROM abbreviations ORDER BY ${this.d.qi("key")}`)) as Row[]).map(toAbbr); }
  async createAbbreviation(input: { key: string; value: string }) {
    const a: Abbr = { id: id(), key: input.key, value: input.value, createdAt: now() };
    await this.q.run(this.d.upsert("abbreviations", ["id", "key", "value", "created_at"], ["key"], ["value"]), [a.id, a.key, a.value, a.createdAt]);
    return a;
  }
  async deleteAbbreviation(aid: string) { await this.q.run("DELETE FROM abbreviations WHERE id=?", [aid]); }
}
