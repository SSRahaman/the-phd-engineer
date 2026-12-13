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

import type { NoteDoc } from "@/lib/noteDoc";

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
  /** The canonical git repo the user manually sets — push / PR target (host derived from it). */
  repoUrl: string | null;
  /** The default forge credential (token/account) assigned to this project, if any. */
  forgeCredentialId: string | null;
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
  /** Framework the project is built on (e.g. "frappe", "nextjs") — asked at creation. */
  framework: string | null;
  /**
   * For a Frappe project, the name of the app that IS the project (e.g. "yoddha").
   * >>> RULE: a bench root is not a git repo; each app under `apps/` is. Git and indexing must
   * run in the APP. Resolve paths through `lib/projectPaths` (codeRoot / benchRoot) — never by
   * hand — because two layouts exist: modern projects put the APP in `rootPath` and the bench in
   * `benchPath`; projects made before that rework put the BENCH in `rootPath` with only this name.
   */
  frappeApp: string | null;
  /**
   * For a Frappe project, the BENCH folder — the parent of many apps, where `bench` commands run
   * and sites are managed. Supporting infrastructure, NOT the project's code (that's `rootPath`).
   * Null on legacy projects, where `rootPath` was the bench itself.
   */
  benchPath: string | null;
  /** The project group (product/system) this project belongs to, if any — its siblings share services. */
  groupId: string | null;
  /** This project's role within its group, e.g. "backend", "mobile app", "cloud service". */
  groupRole: string | null;
  /**
   * When THIS project connects to a group AS a specific app in its bench (e.g. only `yoddha`
   * of the bench is the backend), the app name. Null = the whole project participates.
   */
  groupAppRef: string | null;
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
 * A GROUP of related projects that form one product/system and share services with each
 * other — e.g. a Frappe backend + a React-Native app + a Node.js cloud service. Membership
 * lives on the projects (groupId + groupRole); the AI reads a project's group so it knows
 * its siblings and the shared-service relationship while working in any one of them.
 */
export interface ProjectGroup {
  id: string;
  /** Human-friendly reference, e.g. "grp3" — shown as #grp3. */
  ref: string;
  name: string;
  /** Markdown: the architecture — how the members depend on / share services with each other. */
  description: string | null;
  createdAt: string;
  updatedAt: string;
}
/** A group with its member projects attached (the shape the UI + AI context consume). */
export interface ProjectGroupWithMembers extends ProjectGroup {
  members: GroupMember[];
}
export interface GroupMember {
  id: string;
  name: string;
  ref: string;
  /** Role within the group, e.g. "backend", "mobile app", "cloud service". */
  role: string | null;
  framework: string | null;
  /** The specific app of the member (a Frappe bench) that participates, if any. */
  app: string | null;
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
/**
 * A person's own MARKS on a `.claude` session transcript, keyed by its uuid — the name they gave
 * it and whether they starred it. The two are independent: a session can be starred but unnamed.
 * >>> The `.claude` folder is READ-ONLY to this app (see lib/claudeScan) — Claude Code owns it.
 * These marks therefore live in OUR store, and a session with no row simply shows its uuid.
 */
export interface ClaudeSessionMark {
  sessionId: string;
  name: string | null;
  starred: boolean;
  updatedAt: string;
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
/** A raised work item's kind: a task, an issue (bug), or an improvement (enhancement). */
export type ItemKind = "task" | "issue" | "improvement";

export interface ProjectItem {
  /** For a Frappe bench, the app this belongs to. Null = the project/bench as a whole. */
  appRef?: string | null;
  /**
   * The board lane this work sits in — so a task or bug moves through To do → Working on it →
   * Testing like a card, and a fetch of ANY lane returns it. Null = the backlog lane.
   * >>> Resolve it through `lib/boardLanes.laneForItem`, never by hand: it carries no foreign
   * key (an item must survive a deleted lane), so it can name a lane that is gone.
   */
  columnId?: string | null;
  id: string;
  /** Human-friendly reference: "task34" / "bug34" / "imp34" — shown as #ref, callable by the AI. */
  ref: string;
  projectId: string;
  kind: ItemKind;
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
  /** For a Frappe bench, the app this belongs to. Null = the project/bench as a whole. */
  appRef?: string | null;
  id: string;
  projectId: string;
  content: string;
  author: string;
  createdAt: string;
  deletedAt?: string | null;   // set when removed; the note is kept so it can be revived
}
/** A planning / roadmap / upcoming-feature item. */
export interface RoadmapItem {
  /** For a Frappe bench, the app this belongs to. Null = the project/bench as a whole. */
  appRef?: string | null;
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
  kind: "move" | "feedback" | "create" | "edit";
  note: string | null;
  createdAt: string;
}

/**
 * One numbered SOP step for a project — the "read this BEFORE touching the code"
 * checklist (#1, #2, …), each pointing at a directory and/or a required skill.
 * This is the-phd-engineer's Phase-1 discipline, per project.
 */
/**
 * Max characters for a SOP step's text. A step is often a long standing instruction (a pasted
 * prompt, a checklist with code) — the old 1000-char cap silently truncated it on save.
 */
export const SOP_MAX_TEXT = 40000;

export interface SopStep {
  id: string;
  projectId: string;
  position: number;         // #(position+1)
  text: string;
  dirRef: string | null;    // e.g. "src/lib/store"
  skillRef: string | null;  // e.g. "the-phd-engineer"
  /** For a Frappe bench, the app this step belongs to. Null = the project/bench as a whole. */
  appRef: string | null;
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
  /** For a Frappe bench: which app this asset belongs to (null = the bench/project itself). */
  appRef: string | null;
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
  /** For a Frappe bench, the app this belongs to. Null = the project/bench as a whole. */
  appRef?: string | null;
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
  /** Human-friendly sequential ref, e.g. `card34` (like `#task`/`#bug`). Backfilled for old cards. */
  ref: string | null;
  columnId: string;
  /**
   * For a Frappe bench, the app this card's work belongs to. Null = the project/bench as a whole.
   * >>> WHY a card needs one: a bench holds many apps behind ONE board, so a card that doesn't
   * name its app leaves the reader (and Claude, reading the board over the API) guessing which
   * `apps/<app>` the work is in. It also DEFAULTS the briefing a card move hands back, so
   * claiming a card scopes the mission to that app's SOP, path and connections.
   */
  appRef: string | null;
  title: string;
  body: string | null;
  /** Feature tags — the same vocabulary the mind-map uses, so work links to files. */
  tags: string[];
  /** Optional priority: "high" | "medium" | "low" | null (none). */
  priority: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  /** How many times this card has shifted columns (count of 'move' history rows). Populated by getBoard. */
  moveCount?: number;
}
/**
 * A short "what changed" note for a card edit — null when nothing actually changed, so a
 * no-op PATCH writes no history row. Shared by both store adapters (DRY: one definition of
 * what an "edit" means). Compares only the fields a card edit can touch.
 */
export function cardEditNote(
  cur: Pick<Card, "title" | "body" | "tags" | "priority" | "appRef">,
  patch: Partial<Pick<Card, "title" | "body" | "tags" | "priority" | "appRef">>,
): string | null {
  const changed: string[] = [];
  if (patch.title !== undefined && patch.title !== cur.title) changed.push("title");
  if (patch.body !== undefined && (patch.body ?? "") !== (cur.body ?? "")) changed.push("description");
  if (patch.tags !== undefined && JSON.stringify(patch.tags) !== JSON.stringify(cur.tags)) changed.push("tags");
  if (patch.priority !== undefined && patch.priority !== cur.priority) changed.push("priority");
  if (patch.appRef !== undefined && (patch.appRef ?? null) !== (cur.appRef ?? null)) changed.push("app");
  return changed.length ? `Edited ${changed.join(", ")}` : null;
}

/**
 * One entry in a card's lifecycle trail: created (kind "create"), edited (kind "edit"),
 * a column shift (kind "move", carrying the purpose/remarks) or a UAT note (kind
 * "feedback"). `by` = "ai" | "you". Every entry carries `createdAt` — the timestamp.
 */
export interface CardMove {
  id: string;
  cardId: string;
  kind: "move" | "feedback" | "create" | "edit";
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

/**
 * A stored GitHub/GitLab credential in the user's token vault — MANY allowed, each
 * user-named (`label`). The masked shape safe for the browser: the raw token lives
 * only as `token_enc` in the DB and never leaves the server. `tokenType` =
 * "fine-grained" | "classic" (GitHub) | "pat" (GitLab).
 */
export interface ForgeCredential {
  id: string;
  label: string;
  host: string;
  tokenType: string;
  username: string | null;
  tokenTail: string;
  createdAt: string;
  lastUsedAt: string | null;
}
/** Internal server-only shape — carries the ENCRYPTED token for decryption at use. */
export interface ForgeCredentialFull extends ForgeCredential { tokenEnc: string; }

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
/** A user-written NOTE on a project (markdown / rich text). App-scoped like docs. */
export interface Note {
  id: string;
  projectId: string;
  /** For a Frappe bench: which app this note belongs to (null = the bench/project itself). */
  appRef: string | null;
  title: string;
  /** Markdown (format 'md') or the flattened HTML of a doc — always the searchable/plain form. */
  content: string;
  /** Chosen at CREATION and never changed: 'doc' = rich document (tabs, pages, tables, colour). */
  format: "doc" | "md";
  /** doc format only: tabs → pages of rich HTML (see lib/noteDoc.ts). */
  doc: NoteDoc | null;
  /** Page furniture for the exported .docx (document properties, not on-canvas chrome). */
  header: string | null;
  footer: string | null;
  /** Auto page numbering ('Page X of Y') in the exported .docx footer. */
  pageNumbers: boolean;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * A doc-format note's structure: named tabs, each holding one or more pages.
 * Defined in lib/noteDoc.ts alongside the live-index resolver — re-exported here so store callers
 * keep importing their types from one place.
 */
export type { NoteDoc, NoteTab, NotePage } from "@/lib/noteDoc";

/**
 * A connection owned by ONE APP of a Frappe bench — "this app works with that project".
 *
 * >>> WHY per app and not per project: a bench is a container of independent apps. Project GROUPS
 * connect whole projects (one group per project), so every app in a bench inherited the same
 * connections. This is the finer grain the bench actually has.
 *
 * >>> Frappe ONLY, by user directive: a non-bench project has no apps to hang these off, and would
 * just be duplicating groups.
 */
export interface AppConnection {
  id: string;
  /** The bench project that owns this connection. */
  projectId: string;
  /** Which app of that bench. */
  appRef: string;
  /** The project it works with. */
  connectedId: string;
  /** If the connected project is a bench too, which of ITS apps — else null. */
  connectedApp: string | null;
  /** What the connected project is TO this app, e.g. "cloud service", "mobile app". */
  role: string | null;
  /** What they share (markdown). */
  note: string | null;
  createdAt: string;
  updatedAt: string;
}
/** An AppConnection with the far end resolved — what both the UI and the AI actually read. */
export interface AppConnectionView extends AppConnection {
  /** The far end, from whichever side you are looking. */
  otherName: string;
  otherRef: string;
  otherFramework: string | null;
  otherRootPath: string | null;
  /** True when THIS project is the far end (someone else's app connects to us). */
  inbound: boolean;
  /** For an inbound connection: which bench + app is pointing at us. */
  ownerName?: string;
  ownerRef?: string;
}

/**
 * One entry in the BIN. Deleting snapshots the entity's RAW ROWS, so restoring re-inserts them
 * with their original ids — it returns to exactly the place it left (same lane + position, same
 * parent, same project), and every reference to it keeps working.
 */
export interface TrashEntry {
  id: string;
  kind: "card" | "board" | "column" | "project" | "flow" | "doc" | "note" | "sop" | "item" | "roadmap" | "asset" | "drive" | "connection";
  entityId: string;
  projectId: string | null;
  /** What the user sees in the bin. */
  label: string;
  /** Human "where it lived", e.g. "The PhD Engineer board · UAT". */
  origin: string | null;
  deletedBy: string;
  deletedAt: string;
}

export interface DataStore {
  readonly backend: string;
  /** Create tables / indexes / collections if missing. Idempotent. */
  init(): Promise<void>;
  /**
   * Release the backend's handles (SQLite holds a live file lock). Only the
   * storage-relocation flow calls this — it must close before moving the files,
   * then the factory rebuilds at the new path.
   */
  close?(): void;
  /** Cheap liveness probe for /api/health and the setup wizard's "test" button. */
  ping(): Promise<void>;

  // projects
  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  /** Creating a project ALSO auto-creates its linked board (user directive). */
  createProject(input: { name: string; slug: string; rootPath?: string | null }): Promise<Project>;
  updateProject(id: string, patch: Partial<Pick<Project, "name" | "rootPath" | "description" | "repoUrl" | "forgeCredentialId" | "githubUrl" | "gitlabUrl" | "homepage" | "setupGuide" | "aiPhilosophy" | "uiPhilosophy" | "brandColor" | "framework" | "frappeApp" | "benchPath" | "groupId" | "groupRole" | "groupAppRef">>): Promise<Project | null>;
  /** Persist what the indexer computed (size, tech, dir tree, features, dep graph) — automation, not hand-edits. */
  saveProjectIndex(id: string, index: ProjectIndex): Promise<Project | null>;
  /** Record the id of the auto-generated dependency mind-map for this project. */
  setProjectDepFlow(id: string, flowId: string): Promise<void>;
  deleteProject(id: string): Promise<void>;

  // project groups — a product/system of related projects that share services
  /** Every group, each with its member projects (id, name, role, framework) attached. */
  listGroups(): Promise<ProjectGroupWithMembers[]>;
  getGroup(id: string): Promise<ProjectGroupWithMembers | null>;
  createGroup(input: { name: string; description?: string | null }): Promise<ProjectGroup>;
  updateGroup(id: string, patch: Partial<Pick<ProjectGroup, "name" | "description">>): Promise<ProjectGroup | null>;
  deleteGroup(id: string): Promise<void>;

  // project tasks + issues
  /**
   * `app` scopes to one app of a Frappe bench; omit for the project's own items.
   * `allApps` returns EVERY app's items plus the bench's own — the union the board needs,
   * where the whole backlog is meant to live in one place (each item names its app).
   */
  listProjectItems(projectId: string, opts?: { kind?: ItemKind; app?: string | null; allApps?: boolean }): Promise<ProjectItem[]>;
  /**
   * One item by its id — the plain lookup `getCard` has always had.
   * >>> WHY it was added: without it, routes reached for `resolveRef`, which matches on the
   * human REF ("bug80") and not the id — so `/api/items/{id}` answered 404 for a real id.
   */
  getProjectItem(id: string): Promise<ProjectItem | null>;
  createProjectItem(input: { projectId: string; kind: ItemKind; title: string; body?: string | null; dirRef?: string | null; appRef?: string | null }): Promise<ProjectItem>;
  setProjectItemStatus(id: string, status: ProjectItem["status"]): Promise<ProjectItem | null>;
  /**
   * Re-file an item under a different app of a Frappe bench (null = the bench itself).
   * >>> WHY an item's app can change, when a note's or a doc's cannot: an item is WORK, and where
   * work belongs is discovered — a bug reported against "the bench" turns out to live in one app.
   * It is also raised under whatever scope the tab happened to be showing, so a wrong app is easy
   * to create and, until this existed, impossible to correct outside SQL. Same rule as a card's.
   */
  setProjectItemApp(id: string, appRef: string | null): Promise<ProjectItem | null>;
  /** Move an item to a board lane (null = back to the backlog). Its status is untouched. */
  setProjectItemColumn(id: string, columnId: string | null): Promise<ProjectItem | null>;
  deleteProjectItem(id: string): Promise<void>;

  // project cloud memory
  listMemory(projectId: string, app?: string | null): Promise<MemoryEntry[]>;  // live notes only; `app` scopes to one bench app
  listDeletedMemory(projectId: string): Promise<MemoryEntry[]>;    // removed, revivable
  addMemory(input: { projectId: string; content: string; author: string; appRef?: string | null }): Promise<MemoryEntry>;
  deleteMemory(id: string): Promise<void>;                         // soft — sets deleted_at
  reviveMemory(id: string): Promise<void>;                         // clears deleted_at

  // roadmap / planning / upcoming
  /** `app` scopes to one app of a Frappe bench; omit for the project's own roadmap. */
  listRoadmap(projectId: string, app?: string | null): Promise<RoadmapItem[]>;
  addRoadmapItem(input: { projectId: string; title: string; detail?: string | null; status?: RoadmapItem["status"]; appRef?: string | null }): Promise<RoadmapItem>;
  setRoadmapStatus(id: string, status: RoadmapItem["status"]): Promise<void>;
  deleteRoadmapItem(id: string): Promise<void>;

  // human-friendly refs (#proj7 / #task34 / #bug34) — resolve one to its entity
  resolveRef(ref: string): Promise<{ type: "project" | ItemKind; entity: Project | ProjectItem } | null>;

  // AI/human working log (project-wise, timestamped, session-stamped)
  listLog(projectId: string, limit?: number): Promise<LogEntry[]>;
  addLog(input: { projectId: string; actor: string; action: string; sessionId?: string | null }): Promise<LogEntry>;
  /** Recent human UAT feedback/rework across the project's boards — the human→AI channel. */
  listHumanFeedback(projectId: string, limit?: number): Promise<HumanFeedback[]>;

  // project SOP (numbered steps to read before touching the code)
  /** `app` scopes to one app in a Frappe bench; omit for the project's own SOP. */
  listSop(projectId: string, app?: string | null): Promise<SopStep[]>;
  addSopStep(input: { projectId: string; text: string; dirRef?: string | null; skillRef?: string | null; appRef?: string | null }): Promise<SopStep>;
  /** Edit a step in place — a SOP is refined as the project's standard changes. */
  updateSopStep(id: string, patch: { text?: string; dirRef?: string | null; skillRef?: string | null }): Promise<SopStep | null>;
  deleteSopStep(id: string): Promise<void>;

  // notes (the user's own writing surface, per project · app-scoped)
  listNotes(projectId: string, app?: string | null): Promise<Note[]>;
  /** One note by id (for export / direct fetch). */
  findNote(id: string): Promise<Note | null>;
  // ── app-wise connections (Frappe benches only) ──
  /** Connections OWNED by this project's apps (optionally one app), plus the ones pointing AT it. */
  listAppConnections(projectId: string, app?: string | null): Promise<AppConnectionView[]>;
  addAppConnection(input: { projectId: string; appRef: string; connectedId: string; connectedApp?: string | null; role?: string | null; note?: string | null }): Promise<AppConnection>;
  updateAppConnection(id: string, patch: { role?: string | null; note?: string | null }): Promise<AppConnection | null>;
  deleteAppConnection(id: string): Promise<void>;

  createNote(input: { projectId: string; title: string; content: string; appRef?: string | null; format?: "doc" | "md"; doc?: NoteDoc | null; tags?: string[] }): Promise<Note>;
  updateNote(id: string, patch: { title?: string; content?: string; pinned?: boolean; doc?: NoteDoc | null; header?: string | null; footer?: string | null; tags?: string[]; pageNumbers?: boolean }): Promise<Note | null>;
  deleteNote(id: string): Promise<void>;

  // the bin — deletes land here; restore puts them back exactly where they were
  listTrash(limit?: number): Promise<TrashEntry[]>;
  restoreTrash(id: string): Promise<TrashEntry | null>;
  /** Purge one entry. Returns the object-store KEYS the caller must now delete (assets/drive files):
   *  bytes are kept while an entry sits in the bin so a restore still resolves. */
  purgeTrash(id: string): Promise<string[]>;
  /** Empty the bin. Returns every object-store key to delete. */
  emptyTrash(): Promise<string[]>;

  // asset folders + assets (object-storage backed)
  listFolders(projectId: string): Promise<AssetFolder[]>;
  createFolder(input: { projectId: string; path: string }): Promise<AssetFolder>;
  deleteFolder(id: string): Promise<void>;
  listAssets(projectId: string, folder?: string, app?: string | null): Promise<Asset[]>;
  getAsset(id: string): Promise<Asset | null>;
  /** Upsert on (projectId, folder, name): re-uploading a file KEEPS its id, bumps updatedAt. */
  upsertAsset(input: { projectId: string; folder: string; name: string; key: string; contentType: string; size: number; appRef?: string | null }): Promise<Asset>;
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

  // the person's own marks on `.claude` session transcripts (the folder itself stays read-only)
  listClaudeSessionMarks(): Promise<ClaudeSessionMark[]>;
  /** Name a session, or clear the name with `null`/`""`. */
  setClaudeSessionName(sessionId: string, name: string | null): Promise<ClaudeSessionMark | null>;
  /** Star or un-star a session. Independent of its name — either mark keeps the row alive. */
  setClaudeSessionStar(sessionId: string, starred: boolean): Promise<ClaudeSessionMark | null>;
  deleteIconConfig(id: string): Promise<void>;

  // per-library cheatsheets (version-specific notes; upsert on (projectId, library))
  listCheatsheets(projectId: string): Promise<Cheatsheet[]>;
  getCheatsheet(projectId: string, library: string): Promise<Cheatsheet | null>;
  setCheatsheet(input: { projectId: string; library: string; content: string; version?: string | null }): Promise<Cheatsheet>;
  deleteCheatsheet(id: string): Promise<void>;

  // authored documentation (dev + user)
  listDocs(projectId: string, kind?: "dev" | "user", app?: string | null): Promise<Doc[]>;
  getDoc(id: string): Promise<Doc | null>;
  createDoc(input: { projectId: string; kind: "dev" | "user"; title: string; content: string; appRef?: string | null }): Promise<Doc>;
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
  /** Rename a board (its title). Returns null when the board does not exist. */
  updateBoard(id: string, patch: { title: string }): Promise<Board | null>;
  deleteBoard(id: string): Promise<void>;

  createColumn(input: { boardId: string; title: string; color?: string | null; kind?: string | null }): Promise<BoardColumn>;
  renameColumn(id: string, title: string): Promise<void>;
  deleteColumn(id: string): Promise<void>;

  createCard(input: { columnId: string; title: string; body?: string | null; tags?: string[]; appRef?: string | null; by?: string }): Promise<Card>;
  getCard(id: string): Promise<Card | null>;
  /**
   * >>> A card's `appRef` IS patchable, unlike every other app-scoped entity (an item's, a note's
   * and a doc's app is fixed at creation). Two reasons: the board is fully the user's to edit
   * (policy 2026-07-26), and every card that predates app scope carries none — if the app could
   * only be set at creation, an existing board could never be categorised at all. The change lands
   * in the card's history like any other edit.
   */
  updateCard(id: string, patch: Partial<Pick<Card, "title" | "body" | "tags" | "priority" | "appRef">>, by?: string): Promise<Card | null>;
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

  // forge credentials (GitHub/GitLab token vault — many, named, ENCRYPTED at rest)
  listForgeCredentials(): Promise<ForgeCredential[]>;               // masked (no token)
  getForgeCredential(id: string): Promise<ForgeCredentialFull | null>; // full — server-only, for decryption
  createForgeCredential(input: { label: string; host: string; tokenType: string; tokenEnc: string; tokenTail: string; username: string | null }): Promise<ForgeCredential>;
  touchForgeCredential(id: string): Promise<void>;
  deleteForgeCredential(id: string): Promise<void>;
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
