import type {
  Project, Flow, FlowKind, Board, BoardColumn, Card, CardMove, ApiKey, ForgeCredential,
  ProjectItem, MemoryEntry, RoadmapItem, TechEntry, DirNode, FeatureRef, DepGraph,
  LogEntry, SopStep, AssetFolder, Asset, IconConfig, PaletteColor, Library, Cheatsheet,
  StructureDoc, ProjectDocsIndex, Doc, DriveNode, ProjectGroup, Note, TrashEntry, AppConnection,
  ClaudeSessionMark,
} from "./types";
import { normalizeDoc } from "@/lib/noteDoc";

/**
 * Row → domain converters, shared by EVERY SQL backend (SQLite, MariaDB/MySQL,
 * Postgres). They read a plain `Row` (column names → values), so one definition
 * keeps all adapters mapping identically — change a column's shape once, here.
 *
 * >>> WHY shared: the risk with multiple SQL adapters is that two copies of
 * `toProject` drift apart and one backend silently returns a wrong shape. A single
 * source removes that whole class of bug (DRY — Pragmatic §7).
 */

export type Row = Record<string, unknown>;

export const jparse = <T,>(raw: unknown, fallback: T): T => {
  if (raw == null) return fallback;
  if (typeof raw === "object") return raw as T; // pg returns JSON columns already parsed
  if (typeof raw !== "string") return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};
export function safeTags(raw: unknown): string[] {
  const t = jparse<unknown>(raw, []);
  return Array.isArray(t) ? t.map(String) : [];
}
/** Some drivers hand back numbers as strings — coerce for numeric columns. */
const num = (v: unknown): number | null => (v == null ? null : Number(v));

export const toProject = (r: Row): Project => ({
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
  sizeBytes: num(r.size_bytes),
  fileCount: num(r.file_count),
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
export const toGroup = (r: Row): ProjectGroup => ({
  id: r.id as string, ref: (r.ref as string) ?? "", name: r.name as string,
  description: (r.description as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toItem = (r: Row): ProjectItem => ({
  id: r.id as string, ref: (r.ref as string) ?? "", projectId: r.project_id as string, kind: r.kind as ProjectItem["kind"], appRef: (r.app_ref as string) ?? null,
  status: r.status as ProjectItem["status"], title: r.title as string, body: (r.body as string) ?? null,
  dirRef: (r.dir_ref as string) ?? null, columnId: (r.column_id as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toLog = (r: Row): LogEntry => ({
  id: r.id as string, projectId: r.project_id as string, actor: r.actor as string,
  action: r.action as string, sessionId: (r.session_id as string) ?? null, createdAt: r.created_at as string,
});
export const toSop = (r: Row): SopStep => ({
  id: r.id as string, projectId: r.project_id as string, position: num(r.position) ?? 0,
  text: r.text as string, dirRef: (r.dir_ref as string) ?? null, skillRef: (r.skill_ref as string) ?? null,
  appRef: (r.app_ref as string) ?? null,
  createdAt: r.created_at as string,
});
export const toFolder = (r: Row): AssetFolder => ({ id: r.id as string, projectId: r.project_id as string, path: r.path as string, createdAt: r.created_at as string });
export const toAsset = (r: Row): Asset => ({
  id: r.id as string, projectId: r.project_id as string, folder: r.folder as string, name: r.name as string,
  key: r.object_key as string, contentType: r.content_type as string, size: num(r.size) ?? 0,
  tags: safeTags(r.tags), appRef: (r.app_ref as string) ?? null,
  createdAt: r.created_at as string, updatedAt: (r.updated_at as string) ?? (r.created_at as string),
});
export const toIcon = (r: Row): IconConfig => ({ id: r.id as string, projectId: r.project_id as string, scope: r.scope as IconConfig["scope"], key: r.key as string, assetId: r.asset_id as string });
export const toCheatsheet = (r: Row): Cheatsheet => ({ id: r.id as string, projectId: r.project_id as string, library: r.library as string, content: r.content as string, version: (r.version as string) ?? null, updatedAt: r.updated_at as string });
export const toDoc = (r: Row): Doc => ({ id: r.id as string, projectId: r.project_id as string, kind: r.kind as Doc["kind"], appRef: (r.app_ref as string) ?? null, title: r.title as string, content: r.content as string, updatedAt: r.updated_at as string });
export const toDrive = (r: Row): DriveNode => ({
  id: r.id as string, parentId: (r.parent_id as string) ?? null, kind: r.kind as DriveNode["kind"], name: r.name as string,
  objectKey: (r.object_key as string) ?? null, contentType: (r.content_type as string) ?? null, size: num(r.size) ?? 0,
  color: (r.color as string) ?? null, addedBy: (r.added_by as string) ?? "you", createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toMemory = (r: Row): MemoryEntry => ({ id: r.id as string, projectId: r.project_id as string, content: r.content as string, author: r.author as string, appRef: (r.app_ref as string) ?? null, createdAt: r.created_at as string, deletedAt: (r.deleted_at as string) ?? null });
export const toRoadmap = (r: Row): RoadmapItem => ({
  id: r.id as string, projectId: r.project_id as string, title: r.title as string,
  detail: (r.detail as string) ?? null, status: r.status as RoadmapItem["status"], appRef: (r.app_ref as string) ?? null,
  position: num(r.position) ?? 0, createdAt: r.created_at as string,
});
export const toFlow = (r: Row): Flow => ({
  id: r.id as string, projectId: (r.project_id as string) ?? null,
  title: r.title as string, kind: r.kind as FlowKind, scene: r.scene as string,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toBoard = (r: Row): Board => ({
  id: r.id as string, projectId: (r.project_id as string) ?? null,
  title: r.title as string, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toColumn = (r: Row): BoardColumn => ({
  id: r.id as string, boardId: r.board_id as string, title: r.title as string,
  position: num(r.position) ?? 0, color: (r.color as string) ?? null, kind: (r.kind as string) ?? null,
});
export const toCardMove = (r: Row): CardMove => ({
  id: r.id as string, cardId: r.card_id as string, kind: (r.kind as "move" | "feedback"),
  fromCol: (r.from_col as string) ?? null, toCol: (r.to_col as string) ?? null,
  note: (r.note as string) ?? null, by: r.by as string, createdAt: r.created_at as string,
});
export const toCard = (r: Row): Card => ({
  id: r.id as string, ref: (r.ref as string) ?? null, columnId: r.column_id as string, appRef: (r.app_ref as string) ?? null,
  title: r.title as string,
  body: (r.body as string) ?? null, tags: safeTags(r.tags), priority: (r.priority as string) ?? null,
  position: num(r.position) ?? 0, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toSessionMark = (r: Row): ClaudeSessionMark => ({
  sessionId: r.session_id as string, name: (r.name as string) || null,
  starred: !!num(r.starred), updatedAt: r.updated_at as string,
});
export const toApiKey = (r: Row): ApiKey => ({
  id: r.id as string, name: r.name as string, prefix: r.prefix as string,
  createdAt: r.created_at as string, lastUsedAt: (r.last_used_at as string) ?? null,
});
export const toForge = (r: Row): ForgeCredential => ({
  id: r.id as string, label: r.label as string, host: r.host as string, tokenType: r.token_type as string,
  username: (r.username as string) ?? null, tokenTail: r.token_tail as string,
  createdAt: r.created_at as string, lastUsedAt: (r.last_used_at as string) ?? null,
});
export const toAbbr = (r: Row) => ({ id: r.id as string, key: r.key as string, value: r.value as string, createdAt: r.created_at as string });

export const toNote = (r: Row): Note => ({
  id: r.id as string, projectId: r.project_id as string, appRef: (r.app_ref as string) ?? null,
  title: r.title as string, content: r.content as string,
  format: ((r.format as string) === "doc" ? "doc" : "md"),
  // >>> Normalize on the way OUT so every reader sees today's shape — legacy docs stored pages as
  // bare HTML strings, and upcasting here means no caller has to know that.
  doc: r.doc_json == null ? null : normalizeDoc(jparse<unknown>(r.doc_json, null)),
  header: (r.header as string) ?? null, footer: (r.footer as string) ?? null,
  pageNumbers: !!(r.page_numbers as number),
  tags: jparse<string[]>(r.tags, []),
  pinned: !!(r.pinned as number),
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toTrash = (r: Row): TrashEntry => ({
  id: r.id as string, kind: r.kind as TrashEntry["kind"], entityId: r.entity_id as string,
  projectId: (r.project_id as string) ?? null, label: r.label as string, origin: (r.origin as string) ?? null,
  deletedBy: (r.deleted_by as string) ?? "you", deletedAt: r.deleted_at as string,
});

/** One app-wise connection row (the far end is resolved by the adapter, not here). */
export const toAppConnection = (r: Row): AppConnection => ({
  id: r.id as string,
  projectId: r.project_id as string,
  appRef: r.app_ref as string,
  connectedId: r.connected_id as string,
  connectedApp: ((r.connected_app as string) || null),
  role: (r.role as string) ?? null,
  note: (r.note as string) ?? null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});
