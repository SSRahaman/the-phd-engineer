/**
 * Storage contracts — the seam the whole app is built on.
 *
 * >>> WHY: the product must run on SQLite (portable default), Postgres, MySQL/
 * MariaDB or MongoDB, with objects on the local disk, MinIO or Google Cloud
 * Storage — chosen by the server owner in a first-run wizard, local OR remote,
 * and relocatable to an SSD. A raw-SQL interface could never satisfy MongoDB, so
 * these interfaces are DOMAIN-SHAPED (deep modules): every adapter implements the
 * same small vocabulary its own way, and the rest of the app never learns which
 * backend is live. Add a backend by writing one adapter — never by touching a
 * caller. (See references/engineering-loops.md §C in the the-phd-engineer skill.)
 */

// ─────────────────────────── domain entities ───────────────────────────

/** A codebase / effort the engineer is managing. `rootPath` is the folder we index. */
export interface Project {
  id: string;
  name: string;
  slug: string;
  rootPath: string | null;
  description: string | null;
  githubUrl: string | null;
  gitlabUrl: string | null;
  homepage: string | null;
  /** Markdown "how to set up" the project. */
  setupGuide: string | null;
  // ── indexer-populated (auto, never hand-edited) ──
  sizeBytes: number | null;
  fileCount: number | null;
  indexedAt: string | null;
  /** Detected technologies, each linked to its own repo/site. */
  techStack: TechEntry[];
  /** Directory tree for the bubble visualization (null until indexed). */
  dirTree: DirNode | null;
  /** Feature → directories map, produced by the indexer (not by the AI). */
  features: FeatureRef[];
  createdAt: string;
  updatedAt: string;
}
export interface TechEntry { name: string; url: string | null; kind: "language" | "framework" | "tool" | "database" }
/** A node in the directory tree; `size`/`files` aggregate the subtree. */
export interface DirNode { name: string; path: string; size: number; files: number; children: DirNode[] }
export interface FeatureRef { name: string; tag: string; dirs: string[] }
/** What the indexer computes for a project in one pass. */
export interface ProjectIndex {
  sizeBytes: number;
  fileCount: number;
  techStack: TechEntry[];
  dirTree: DirNode;
  features: FeatureRef[];
}

/** A task or issue on a project. Humans raise them; the AI also creates + resolves them. */
export interface ProjectItem {
  id: string;
  projectId: string;
  kind: "task" | "issue";
  status: "open" | "closed" | "resolved";
  title: string;
  /** Rich-text/markdown body (plain for now; Tiptap in a later pass). */
  body: string | null;
  createdAt: string;
  updatedAt: string;
}
/** A durable per-project memory note (the "project cloud memory"). */
export interface MemoryEntry {
  id: string;
  projectId: string;
  content: string;
  author: string;
  createdAt: string;
}
/** A planning / roadmap / upcoming-feature item. */
export interface RoadmapItem {
  id: string;
  projectId: string;
  title: string;
  detail: string | null;
  status: "planned" | "in_progress" | "done";
  position: number;
  createdAt: string;
}

/** A visual scene: the file-path mind-map, an architecture diagram, or a flowchart. */
export interface Flow {
  id: string;
  projectId: string | null;
  title: string;
  kind: FlowKind;
  /** Opaque, already-validated scene JSON (see lib/flow/scene.ts). */
  scene: string;
  createdAt: string;
  updatedAt: string;
}
export type FlowKind = "mindmap" | "architecture" | "flow";

export interface Board {
  id: string;
  projectId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
}
export interface BoardColumn {
  id: string;
  boardId: string;
  title: string;
  position: number;
  color: string | null;
}
export interface Card {
  id: string;
  columnId: string;
  title: string;
  body: string | null;
  /** Feature tags — the same vocabulary the mind-map uses, so work links to files. */
  tags: string[];
  position: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * An API key the owner generates and pastes into the CLI / skill so Claude can
 * reach the endpoints.
 * >>> RESTRICTION: only the SHA-256 `keyHash` is ever stored — the raw key is
 * shown to the owner exactly once, at creation, and is unrecoverable after. Never
 * add the raw key or the hash to any list/response that leaves the server.
 */
export interface ApiKey {
  id: string;
  name: string;
  /** First few chars of the raw key, for humans to recognise it (e.g. "phd_a1b2"). */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

// ─────────────────────────── the data store ───────────────────────────

/**
 * The domain-shaped persistence seam. One method per meaningful operation, so a
 * SQL adapter and a document adapter can both satisfy it. Callers depend on THIS,
 * never on a driver.
 */
export interface DataStore {
  readonly backend: string;
  /** Create tables / indexes / collections if missing. Idempotent. */
  init(): Promise<void>;
  /** Cheap liveness probe for /api/health and the setup wizard's "test" button. */
  ping(): Promise<void>;

  // projects
  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  /** Creating a project ALSO auto-creates its linked board (user directive). */
  createProject(input: { name: string; slug: string; rootPath?: string | null }): Promise<Project>;
  updateProject(id: string, patch: Partial<Pick<Project, "name" | "rootPath" | "description" | "githubUrl" | "gitlabUrl" | "homepage" | "setupGuide">>): Promise<Project | null>;
  /** Persist what the indexer computed (size, tech, dir tree, features) — automation, not hand-edits. */
  saveProjectIndex(id: string, index: ProjectIndex): Promise<Project | null>;
  deleteProject(id: string): Promise<void>;

  // project tasks + issues
  listProjectItems(projectId: string, opts?: { kind?: "task" | "issue" }): Promise<ProjectItem[]>;
  createProjectItem(input: { projectId: string; kind: "task" | "issue"; title: string; body?: string | null }): Promise<ProjectItem>;
  setProjectItemStatus(id: string, status: ProjectItem["status"]): Promise<ProjectItem | null>;
  deleteProjectItem(id: string): Promise<void>;

  // project cloud memory
  listMemory(projectId: string): Promise<MemoryEntry[]>;
  addMemory(input: { projectId: string; content: string; author: string }): Promise<MemoryEntry>;
  deleteMemory(id: string): Promise<void>;

  // roadmap / planning / upcoming
  listRoadmap(projectId: string): Promise<RoadmapItem[]>;
  addRoadmapItem(input: { projectId: string; title: string; detail?: string | null; status?: RoadmapItem["status"] }): Promise<RoadmapItem>;
  setRoadmapStatus(id: string, status: RoadmapItem["status"]): Promise<void>;
  deleteRoadmapItem(id: string): Promise<void>;

  // flows (mind-maps / diagrams)
  listFlows(projectId?: string): Promise<Flow[]>;
  getFlow(id: string): Promise<Flow | null>;
  createFlow(input: { projectId?: string | null; title: string; kind: FlowKind; scene: string }): Promise<Flow>;
  updateFlow(id: string, patch: Partial<Pick<Flow, "title" | "kind" | "scene">>): Promise<Flow | null>;
  deleteFlow(id: string): Promise<void>;

  // boards + columns + cards (kanban)
  listBoards(projectId?: string): Promise<Board[]>;
  getBoard(id: string): Promise<(Board & { columns: BoardColumn[]; cards: Card[] }) | null>;
  createBoard(input: { projectId?: string | null; title: string }): Promise<Board>;
  deleteBoard(id: string): Promise<void>;

  createColumn(input: { boardId: string; title: string; color?: string | null }): Promise<BoardColumn>;
  renameColumn(id: string, title: string): Promise<void>;
  deleteColumn(id: string): Promise<void>;

  createCard(input: { columnId: string; title: string; body?: string | null; tags?: string[] }): Promise<Card>;
  updateCard(id: string, patch: Partial<Pick<Card, "title" | "body" | "tags">>): Promise<Card | null>;
  /** Move a card to a column at a position — the drag-and-drop primitive. */
  moveCard(id: string, toColumnId: string, toPosition: number): Promise<void>;
  deleteCard(id: string): Promise<void>;

  // api keys (the token the CLI / skill presents). Hash-only, show-once, revocable.
  listApiKeys(): Promise<ApiKey[]>;
  countApiKeys(): Promise<number>;
  createApiKey(input: { name: string; keyHash: string; prefix: string }): Promise<ApiKey>;
  /** Query only (CQS): find an active key by its hash, or null. */
  findApiKeyByHash(keyHash: string): Promise<ApiKey | null>;
  touchApiKey(id: string): Promise<void>;
  revokeApiKey(id: string): Promise<void>;
}

// ─────────────────────────── the object store ───────────────────────────

/**
 * Blob storage seam (exports, uploads, indexer artifacts). Local FS today; MinIO
 * and Google Cloud Storage adapters slot in behind the same three methods.
 *
 * >>> RESTRICTION: every `key` is treated as untrusted and must be path-guarded
 * by the adapter (strip `..`, absolute paths, backslashes) so a caller can never
 * read or write outside its prefix. Never bypass the guard.
 */
export interface ObjectStore {
  readonly backend: string;
  put(key: string, data: Buffer | Uint8Array | string, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}
