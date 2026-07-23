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
  /** Human-friendly reference, e.g. "proj7" — shown as #proj7, callable by the AI. */
  ref: string;
  name: string;
  slug: string;
  rootPath: string | null;
  description: string | null;
  githubUrl: string | null;
  gitlabUrl: string | null;
  homepage: string | null;
  /** Markdown "how to set up" the project. */
  setupGuide: string | null;
  /** The guiding AI/project philosophy (markdown) — how the AI should work here. */
  aiPhilosophy: string | null;
  /** The UI philosophy (markdown) — how this project's UI/brand should look & feel. */
  uiPhilosophy: string | null;
  /** The project's brand colour (hex, e.g. "#4f46e5") — tints its page. */
  brandColor: string | null;
  /** The project's colour palette (named colours) — for a project that has a UI. */
  palette: PaletteColor[];
  /** The AI's creative, grouped view of the codebase structure (null until generated). */
  structure: StructureDoc | null;
  /** The asset id used as the project's logo (resolved to an image), or null. */
  logoAssetId: string | null;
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
  /** Detected dependencies with versions — for the per-library cheatsheets. */
  libraries: Library[];
  /** The project's own docs: every .md file + dirs missing a README (from indexing). */
  docs: ProjectDocsIndex;
  /** Compact feature-level dependency graph (from real imports). Null until indexed. */
  depGraph: DepGraph | null;
  /** The auto-generated dependency mind-map flow id (regenerated each index). */
  depFlowId: string | null;
  createdAt: string;
  updatedAt: string;
}
/**
 * The COMPACT, feature-level dependency graph — the whole point of Pass 4. Real
 * file imports are parsed then aggregated up to features, so a 300 GB repo becomes
 * a handful of nodes + edges Claude can grasp for a few tokens.
 */
export interface DepGraph {
  nodes: { feature: string; tag: string; files: number; size: number }[];
  edges: { from: string; to: string; weight: number }[]; // feature → feature, weight = import count
  sourceFiles: number;  // source files actually parsed
  parsedAt: string;
}
export interface TechEntry { name: string; url: string | null; kind: "language" | "framework" | "tool" | "database" }
/** A detected dependency WITH its version — the substrate for per-library cheatsheets. */
export interface Library {
  name: string;
  version: string;
  kind: "framework" | "library" | "tool" | "language" | "plugin";
  url: string | null;
  source: string;   // "package.json" | "Cargo.toml" | "requirements.txt" | "go.mod"
  dev: boolean;
}
/** A per-library cheatsheet (markdown) — bundled default or AI/user version-specific. */
export interface Cheatsheet {
  id: string;
  projectId: string;
  library: string;
  content: string;        // markdown
  version: string | null; // the version it was written for
  updatedAt: string;
}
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
  libraries: Library[];
  docs: ProjectDocsIndex;
  depGraph: DepGraph;
}

/** A task or issue on a project. Humans raise them; the AI also creates + resolves them. */
export interface ProjectItem {
  id: string;
  /** Human-friendly reference: "task34" or "bug34" — shown as #task34 / #bug34, callable by the AI. */
  ref: string;
  projectId: string;
  kind: "task" | "issue";
  status: "open" | "closed" | "resolved";
  title: string;
  /** Rich-text (sanitized HTML) body. */
  body: string | null;
  /** The module / directory / section the item concerns (from the feature map, or free text). */
  dirRef: string | null;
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

/** A timestamped AI/human working-log entry (project-wise). */
export interface LogEntry {
  id: string;
  projectId: string;
  actor: string;   // "ai" | "you" | a name
  action: string;  // what was done
  /** The Claude session id that wrote this — the AI always records it (resume-context). */
  sessionId: string | null;
  createdAt: string;
}
/** A card awaiting the AI's attention — a human's UAT feedback/rework, with the card's title. */
export interface HumanFeedback {
  cardId: string;
  cardTitle: string;
  boardId: string;
  kind: "move" | "feedback";
  note: string | null;
  createdAt: string;
}

/**
 * One numbered SOP step for a project — the "read this BEFORE touching the code"
 * checklist (#1, #2, …), each pointing at a directory and/or a required skill.
 * This is the-phd-engineer's Phase-1 discipline, per project.
 */
export interface SopStep {
  id: string;
  projectId: string;
  position: number;         // #(position+1)
  text: string;
  dirRef: string | null;    // e.g. "src/lib/store"
  skillRef: string | null;  // e.g. "the-phd-engineer"
  createdAt: string;
}

/** A folder in a project's asset store (default: assets · icons · live-codebase). */
export interface AssetFolder { id: string; projectId: string; path: string; createdAt: string }
/** An uploaded asset (logo, icon, image, file) held in the ObjectStore. */
export interface Asset {
  id: string;
  projectId: string;
  folder: string;       // the folder path it lives in
  name: string;
  key: string;          // object-store key (path-guarded)
  contentType: string;
  size: number;
  /** Searchable tags the user assigns. */
  tags: string[];
  createdAt: string;
  /** Bumped when the file is re-uploaded (id stays the same) or re-tagged. */
  updatedAt: string;
}
/** A named colour in a project's palette (when the project has a UI). */
export interface PaletteColor { name: string; color: string }

/**
 * A CREATIVE, AI-authored view of the codebase structure (Pass 7): folders
 * grouped into logical zones (UI layer, data layer, …) with per-folder purpose
 * annotations. Reflects understanding, not mechanics (that's the dir bubble).
 */
export interface StructureNode { path: string; label: string; purpose: string }
export interface StructureGroup { name: string; color: string; summary: string; nodes: StructureNode[] }
export interface StructureDoc { summary: string; groups: StructureGroup[]; generatedAt: string; by: string }

/** What the indexer finds about a project's OWN docs: every .md file + dirs missing a README. */
export interface ProjectDocsIndex { files: string[]; undocumentedDirs: string[] }
/** An authored documentation page (developer or user-facing), markdown. */
export interface Doc {
  id: string;
  projectId: string;
  kind: "dev" | "user";
  title: string;
  content: string;   // markdown
  updatedAt: string;
}

/** A node in the workspace Drive (a file manager over the ObjectStore). */
export interface DriveNode {
  id: string;
  parentId: string | null;   // null = root
  kind: "folder" | "file";
  name: string;
  objectKey: string | null;  // files only (under the "drive/" prefix, path-guarded)
  contentType: string | null;
  size: number;
  color: string | null;      // folders only
  addedBy: string;           // "ai" | "you" — who created it
  createdAt: string;         // added time
  updatedAt: string;         // modified time
}
/**
 * An icon assignment: which uploaded icon stands for a given scope+key —
 * module-wise, section-wise, or option-wise (e.g. option/back, option/like).
 */
export interface IconConfig {
  id: string;
  projectId: string;
  scope: "module" | "section" | "option";
  key: string;          // e.g. a module/section name, or "back" / "post" / "like"
  assetId: string;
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
  /** Semantic role, robust to renames. "uat" = the human feedback/rework lane. */
  kind: string | null;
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
  /** How many times this card has shifted columns (count of 'move' history rows). Populated by getBoard. */
  moveCount?: number;
}
/**
 * One entry in a card's lifecycle trail: a column shift (kind "move", carrying
 * the purpose/remarks) or a UAT note (kind "feedback"). `by` = "ai" | "you".
 */
export interface CardMove {
  id: string;
  cardId: string;
  kind: "move" | "feedback";
  fromCol: string | null;
  toCol: string | null;
  note: string | null;
  by: string;
  createdAt: string;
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

/** A text-expansion abbreviation for the rich editor's `$`-menu (e.g. $me → your name). */
export interface Abbr {
  id: string;
  /** The trigger typed after `$` (e.g. "me", "sig"). */
  key: string;
  /** What it expands to. */
  value: string;
  createdAt: string;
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
  updateProject(id: string, patch: Partial<Pick<Project, "name" | "rootPath" | "description" | "githubUrl" | "gitlabUrl" | "homepage" | "setupGuide" | "aiPhilosophy" | "uiPhilosophy" | "brandColor">>): Promise<Project | null>;
  /** Persist what the indexer computed (size, tech, dir tree, features, dep graph) — automation, not hand-edits. */
  saveProjectIndex(id: string, index: ProjectIndex): Promise<Project | null>;
  /** Record the id of the auto-generated dependency mind-map for this project. */
  setProjectDepFlow(id: string, flowId: string): Promise<void>;
  deleteProject(id: string): Promise<void>;

  // project tasks + issues
  listProjectItems(projectId: string, opts?: { kind?: "task" | "issue" }): Promise<ProjectItem[]>;
  createProjectItem(input: { projectId: string; kind: "task" | "issue"; title: string; body?: string | null; dirRef?: string | null }): Promise<ProjectItem>;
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

  // human-friendly refs (#proj7 / #task34 / #bug34) — resolve one to its entity
  resolveRef(ref: string): Promise<{ type: "project" | "task" | "issue"; entity: Project | ProjectItem } | null>;

  // AI/human working log (project-wise, timestamped, session-stamped)
  listLog(projectId: string, limit?: number): Promise<LogEntry[]>;
  addLog(input: { projectId: string; actor: string; action: string; sessionId?: string | null }): Promise<LogEntry>;
  /** Recent human UAT feedback/rework across the project's boards — the human→AI channel. */
  listHumanFeedback(projectId: string, limit?: number): Promise<HumanFeedback[]>;

  // project SOP (numbered steps to read before touching the code)
  listSop(projectId: string): Promise<SopStep[]>;
  addSopStep(input: { projectId: string; text: string; dirRef?: string | null; skillRef?: string | null }): Promise<SopStep>;
  deleteSopStep(id: string): Promise<void>;

  // asset folders + assets (object-storage backed)
  listFolders(projectId: string): Promise<AssetFolder[]>;
  createFolder(input: { projectId: string; path: string }): Promise<AssetFolder>;
  deleteFolder(id: string): Promise<void>;
  listAssets(projectId: string, folder?: string): Promise<Asset[]>;
  getAsset(id: string): Promise<Asset | null>;
  /** Upsert on (projectId, folder, name): re-uploading a file KEEPS its id, bumps updatedAt. */
  upsertAsset(input: { projectId: string; folder: string; name: string; key: string; contentType: string; size: number }): Promise<Asset>;
  updateAsset(id: string, patch: { tags?: string[] }): Promise<Asset | null>;
  /** Move an asset to another folder (the caller has already moved the object bytes to newKey). */
  moveAsset(id: string, toFolder: string, newKey: string): Promise<Asset | null>;
  deleteAsset(id: string): Promise<void>;
  setProjectLogo(projectId: string, assetId: string | null): Promise<void>;
  setProjectPalette(projectId: string, palette: PaletteColor[]): Promise<void>;
  /** Store the AI's creative structure view (null clears it). */
  setProjectStructure(projectId: string, structure: StructureDoc | null): Promise<Project | null>;

  // icon configs (module / section / option → an uploaded icon)
  listIconConfig(projectId: string): Promise<IconConfig[]>;
  setIconConfig(input: { projectId: string; scope: IconConfig["scope"]; key: string; assetId: string }): Promise<IconConfig>;
  deleteIconConfig(id: string): Promise<void>;

  // per-library cheatsheets (version-specific notes; upsert on (projectId, library))
  listCheatsheets(projectId: string): Promise<Cheatsheet[]>;
  getCheatsheet(projectId: string, library: string): Promise<Cheatsheet | null>;
  setCheatsheet(input: { projectId: string; library: string; content: string; version?: string | null }): Promise<Cheatsheet>;
  deleteCheatsheet(id: string): Promise<void>;

  // authored documentation (dev + user)
  listDocs(projectId: string, kind?: "dev" | "user"): Promise<Doc[]>;
  getDoc(id: string): Promise<Doc | null>;
  createDoc(input: { projectId: string; kind: "dev" | "user"; title: string; content: string }): Promise<Doc>;
  updateDoc(id: string, patch: { title?: string; content?: string }): Promise<Doc | null>;
  deleteDoc(id: string): Promise<void>;

  // Drive — a workspace file manager (folders + files) over the ObjectStore
  listDrive(parentId: string | null): Promise<DriveNode[]>;
  /** Search the WHOLE drive by name (type filtering + sort are applied client-side). */
  searchDrive(query: string, limit?: number): Promise<DriveNode[]>;
  getDriveNode(id: string): Promise<DriveNode | null>;
  drivePath(id: string): Promise<DriveNode[]>;               // breadcrumb: root → node
  driveSubtree(id: string): Promise<DriveNode[]>;            // node + all descendants (recursive delete)
  createDriveFolder(input: { parentId: string | null; name: string; color?: string | null; addedBy?: string }): Promise<DriveNode>;
  /** Upsert a file on (parentId, name) so re-uploading keeps the id + object key. Key = drive/{id}. */
  upsertDriveFile(input: { parentId: string | null; name: string; contentType: string; size: number; addedBy?: string }): Promise<DriveNode>;
  updateDriveNode(id: string, patch: { name?: string; color?: string | null; parentId?: string | null }): Promise<DriveNode | null>;
  deleteDriveNode(id: string): Promise<void>;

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

  createColumn(input: { boardId: string; title: string; color?: string | null; kind?: string | null }): Promise<BoardColumn>;
  renameColumn(id: string, title: string): Promise<void>;
  deleteColumn(id: string): Promise<void>;

  createCard(input: { columnId: string; title: string; body?: string | null; tags?: string[] }): Promise<Card>;
  updateCard(id: string, patch: Partial<Pick<Card, "title" | "body" | "tags">>): Promise<Card | null>;
  /**
   * Move a card to a column at a position — the drag-and-drop primitive.
   * A cross-column move records a 'move' history row (its purpose/remarks + who).
   */
  moveCard(id: string, toColumnId: string, toPosition: number, opts?: { note?: string | null; by?: string }): Promise<void>;
  deleteCard(id: string): Promise<void>;
  /** Append a UAT note to a card's trail (kind 'feedback'). The human carve-out. */
  addCardFeedback(input: { cardId: string; note: string; by?: string }): Promise<CardMove>;
  /** A card's full lifecycle trail (moves + feedback), newest first. */
  listCardMoves(cardId: string): Promise<CardMove[]>;

  // abbreviations (the rich editor's `$`-menu expansions)
  listAbbreviations(): Promise<Abbr[]>;
  createAbbreviation(input: { key: string; value: string }): Promise<Abbr>;
  deleteAbbreviation(id: string): Promise<void>;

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
