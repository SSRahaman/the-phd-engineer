import type {
  Project, Board, BoardColumn, Card, CardInfo, CardMove, ApiKey, ForgeCredential,
  CardKind, MemoryEntry, RoadmapItem, TechEntry, DirNode, FeatureRef, DepGraph,
  LogEntry, SopStep, AssetFolder, Asset, IconConfig, PaletteColor, Library, Cheatsheet,
  ProjectDocsIndex, Doc, DocInfo, DriveNode, ProjectGroup, Note, TrashEntry, AppConnection,
  ClaudeSessionMark, DoneBy, Signed,
} from "./types";
import { readAppAccounts } from "@/lib/appAccounts";
import { normalizeDoc } from "@/lib/noteDoc";

/**
 * Row → domain converters. They read a plain `Row` (column names → values), which is what BOTH
 * row drivers hand back (Firestore and the in-memory driver store the same snake_case columns), so there is
 * one definition of every shape — change a column once, here.
 */

export type Row = Record<string, unknown>;

export const jparse = <T,>(raw: unknown, fallback: T): T => {
  if (raw == null) return fallback;
  if (typeof raw === "object") return raw as T; // tolerate a JSON column that arrives already parsed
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
  appAccounts: readAppAccounts(jparse<unknown>(r.app_accounts, null)),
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
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toGroup = (r: Row): ProjectGroup => ({
  id: r.id as string, ref: (r.ref as string) ?? "", name: r.name as string,
  description: (r.description as string) ?? null,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
/** The column with the account of whoever did it. Only beside "you" (`DoneBy`). Without sign-in there is none. */
export const personColumn = ({ by, personId }: DoneBy): Row => (by === "you" && personId ? { person_id: personId } : {});
/**
 * The account of whoever did it, with its entry. Entries from before 28 Dec 2026 have none.
 * >>> RULE: not enumerable (`Signed`), so no answer, no copy on a computer and no fingerprint of an entry holds it.
 */
export const withPerson = <T extends object>(entry: T, r: Row): T & Signed => (r.person_id ? Object.defineProperty(entry, "personId", { value: r.person_id }) : entry);

export const toLog = (r: Row): LogEntry => withPerson({
  id: r.id as string, projectId: r.project_id as string, actor: r.actor as string,
  action: r.action as string, sessionId: (r.session_id as string) ?? null, createdAt: r.created_at as string,
}, r);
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
/** Every column of a page but its text. >>> RULE: a new column that `toDocInfo` returns is named here, or lists lack it. */
export const DOC_INFO = ["id", "project_id", "kind", "app_ref", "title", "updated_at", "sync_path", "source_time", "image_hash", "content_hash", "content_hash_at"] as const;
/**
 * The fingerprint a sync compares: of the page's picture, or the one stored for its text. Null when the
 * stored one was made for another version of the page than this (`textHash` in rowStore.ts says when that is).
 * >>> RULE: not part of `toDocInfo`. Pages travel to browsers and into the project's snapshot, and one more
 * field there would give every computer a new snapshot.
 */
export const docHash = (r: Row): string | null =>
  (r.image_hash as string) || (r.content_hash && r.content_hash_at === r.updated_at ? (r.content_hash as string) : null);
export const toDocInfo = (r: Row): DocInfo => ({
  ...(r.sync_path ? { syncPath: String(r.sync_path) } : {}),
  ...(r.source_time ? { sourceTime: String(r.source_time) } : {}),
  ...(r.image_hash ? { imageHash: String(r.image_hash) } : {}),
  id: r.id as string, projectId: r.project_id as string, kind: r.kind as Doc["kind"], appRef: (r.app_ref as string) ?? null, title: r.title as string, updatedAt: r.updated_at as string });
export const toDoc = (r: Row): Doc => ({ ...toDocInfo(r), content: r.content as string });
export const toDrive = (r: Row): DriveNode => withPerson({
  id: r.id as string, parentId: (r.parent_id as string) ?? null, kind: r.kind as DriveNode["kind"], name: r.name as string,
  objectKey: (r.object_key as string) ?? null, contentType: (r.content_type as string) ?? null, size: num(r.size) ?? 0,
  color: (r.color as string) ?? null, addedBy: (r.added_by as string) ?? "you", createdAt: r.created_at as string, updatedAt: r.updated_at as string,
}, r);
export const toMemory = (r: Row): MemoryEntry => withPerson({ id: r.id as string, projectId: r.project_id as string, content: r.content as string, author: r.author as string, appRef: (r.app_ref as string) ?? null, createdAt: r.created_at as string, deletedAt: (r.deleted_at as string) ?? null }, r);
export const toRoadmap = (r: Row): RoadmapItem => ({
  id: r.id as string, projectId: r.project_id as string, title: r.title as string,
  detail: (r.detail as string) ?? null, status: r.status as RoadmapItem["status"], appRef: (r.app_ref as string) ?? null,
  position: num(r.position) ?? 0, createdAt: r.created_at as string,
});
export const toBoard = (r: Row): Board => ({
  id: r.id as string, projectId: (r.project_id as string) ?? null,
  title: r.title as string, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toColumn = (r: Row): BoardColumn => ({
  id: r.id as string, boardId: r.board_id as string, title: r.title as string,
  position: num(r.position) ?? 0, color: (r.color as string) ?? null, kind: (r.kind as string) ?? null,
});
export const toCardMove = (r: Row): CardMove => withPerson({
  id: r.id as string, cardId: r.card_id as string, kind: (r.kind as "move" | "feedback"),
  fromCol: (r.from_col as string) ?? null, toCol: (r.to_col as string) ?? null,
  note: (r.note as string) ?? null, by: r.by as string, createdAt: r.created_at as string,
}, r);
/** Every column of a card but its description. >>> RULE: a new column that `toCardInfo` returns is named here, or boards lack it. */
export const CARD_INFO = ["id", "ref", "column_id", "app_ref", "title", "tags", "priority", "kind", "position", "created_at", "updated_at"] as const;
export const toCardInfo = (r: Row): CardInfo => ({
  id: r.id as string, ref: (r.ref as string) ?? null, columnId: r.column_id as string, appRef: (r.app_ref as string) ?? null,
  title: r.title as string,
  tags: safeTags(r.tags), priority: (r.priority as string) ?? null,
  kind: toCardKind(r.kind),
  position: num(r.position) ?? 0, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export const toCard = (r: Row): Card => ({ ...toCardInfo(r), body: (r.body as string) ?? null });
/** Anything that is not exactly 'task' or 'bug' is "untyped" — a stray value never reaches the UI. */
export function toCardKind(raw: unknown): CardKind | null {
  return raw === "task" || raw === "bug" ? raw : null;
}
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
export const toTrash = (r: Row): TrashEntry => withPerson({
  id: r.id as string, kind: r.kind as TrashEntry["kind"], entityId: r.entity_id as string,
  projectId: (r.project_id as string) ?? null, label: r.label as string, origin: (r.origin as string) ?? null,
  deletedBy: (r.deleted_by as string) ?? "you", deletedAt: r.deleted_at as string,
}, r);

/** One app-wise connection row (the far end is resolved by the adapter, not here). */
/**
 * `inbound`: read from the page of the connected project.
 * A row from before #card1718 has one role and no `app_role`, and nobody knows whose it is. Both pages go on showing it.
 */
export const toAppConnection = (r: Row, inbound = false): AppConnection => ({
  id: r.id as string,
  projectId: r.project_id as string,
  appRef: r.app_ref as string,
  connectedId: r.connected_id as string,
  connectedApp: ((r.connected_app as string) || null),
  role: ((inbound && r.app_role !== undefined ? r.app_role : r.role) as string) ?? null,
  note: (r.note as string) ?? null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});
