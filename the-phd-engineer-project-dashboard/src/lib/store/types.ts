/**
 * Storage contracts — the seam the whole app is built on.
 *
 * >>> WHY: these interfaces are DOMAIN-SHAPED (deep modules) — `listProjects`, `createCard`, … —
 * not a query language. The app never learns which backend is live: Firestore when hosted, an
 * in-memory driver for tests and a nothing-is-saved trial; file bytes in a Cloud Storage bucket
 * or a local folder. A raw-query interface would tie every caller to one engine's idea of a
 * query. (See ARCHITECTURE.md ADR-001 and ADR-007.)
 */

import type { Readable } from "node:stream";
import type { NoteDoc } from "@/lib/noteDoc";

// ─────────────────────────── domain entities ───────────────────────────

/** The repository of one app of a bench and the account an owner chose for it, saved together (lib/appAccounts). */
export interface AppAccount { repoUrl: string; forgeCredentialId: string }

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
  /** Accounts of single apps of a bench, by the app's name. Empty for a project of one repository. */
  appAccounts: Record<string, AppAccount>;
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
  /** Comma-separated technology IDs, e.g. "frappe,python". A single legacy ID is valid. */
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
export interface LanguageStat { name: string; bytes: number; files?: number }
export interface DirNode { languages?: LanguageStat[]; languagesPartial?: boolean; name: string; path: string; size: number; files: number; children: DirNode[] }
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

/**
 * What a card IS. Cards are the only unit of work — there is no separate task or bug list — so
 * a card says which it is with this tag. Null = untyped (a plain card).
 * >>> The AI sets it when it files work (`phd_add_card` / `phd_update_card`); a person can change
 * it on the board. It is a TAG, not a workflow: a bug moves through the same lanes as a task.
 */
export type CardKind = "task" | "bug";
export const CARD_KINDS: readonly CardKind[] = ["task", "bug"];
export const CARD_PRIORITIES = ["high", "medium", "low"] as const;
/**
 * Whose an entry is, beside the word that says a person or Claude did it (`by`, `actor`, `author`, `addedBy`, `deletedBy`).
 * >>> RULE: that word stays "you" for every person (#card1676). It decides what counts as a person's own word: what Claude is
 * told of, what the digest repeats and what the pages count.
 */
export interface Signed {
  /**
   * The person's account, on the server only (`toCardMove` and its neighbours). It is made of the e-mail address, so it is not
   * enumerable and no answer holds it. `withNames` (lib/whoDidIt.ts) puts `person` in its place.
   */
  readonly personId?: string;
  /** In an answer: the name of a person who is not the reader, or null when nobody knows who it was. Left out for the reader's own. */
  person?: string | null;
}
/** Who does something. `personId` counts beside "you" only: what Claude does is not the person's, though it uses their sign-in. */
export interface DoneBy { by: string; personId?: string | null }
/** A durable per-project memory note (the "project cloud memory"). */
export interface MemoryEntry extends Signed {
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
export interface LogEntry extends Signed {
  id: string;
  projectId: string;
  actor: string;   // "ai" | "you" | a name
  action: string;  // what was done
  /** The Claude session id that wrote this — the AI always records it (resume-context). */
  sessionId: string | null;
  createdAt: string;
}
/** A card awaiting the AI's attention — a human's UAT feedback/rework, with the card's title. */
export interface HumanFeedback extends Signed {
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

/** What the indexer finds about a project's OWN docs: every .md file + dirs missing a README. */
export interface ProjectDocsIndex { files: string[]; undocumentedDirs: string[] }
/** An authored documentation page (developer or user-facing), markdown. */
export interface DocSyncFields {
  syncPath?: string;
  sourceTime?: string | null;
  imageHash?: string;
}

export interface Doc extends DocSyncFields {
  /** For a Frappe bench, the app this belongs to. Null = the project/bench as a whole. */
  appRef?: string | null;
  id: string;
  projectId: string;
  kind: "dev" | "user";
  title: string;
  content: string;   // markdown
  updatedAt: string;
}
/** A page without its text: what a list of pages needs. */
export type DocInfo = Omit<Doc, "content">;
/** The same with the SHA-256 of its file: of its picture, or of its text. What a sync compares. */
export type DocHash = DocInfo & { hash: string };

/** Did a file take the place of one with its name? That one is in the Bin now. */
export interface Replaced { replaced: boolean }
/** What is different about a thing that came back from the Bin: the name of a file whose own is taken, or its place, at the top of the Drive when its folder is gone for good. */
export interface Restored { as?: string; atTop?: true }

/** A node in the workspace Drive (a file manager over the ObjectStore). */
export interface DriveNode extends Signed {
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
  /** Feature tags — the same vocabulary as the indexer's feature map, so work links to files. */
  tags: string[];
  /** Optional priority: "high" | "medium" | "low" | null (none). */
  priority: string | null;
  /** "task" | "bug" | null — see CardKind. */
  kind: CardKind | null;
  /** Sorts the cards of one lane. From `getBoard` it is the place in the lane: 0, 1, 2… Elsewhere it may have gaps or be negative. */
  position: number;
  createdAt: string;
  updatedAt: string;
}
/** A card without its description: what a list of cards needs. */
export type CardInfo = Omit<Card, "body">;
/** A board with everything on it. */
export type FullBoard = Board & { columns: BoardColumn[]; cards: Card[] };
/** A board as a screen draws it. */
export type BoardInfo = Board & { columns: BoardColumn[]; cards: CardInfo[] };
/**
 * A short "what changed" note for a card edit — null when nothing actually changed, so a
 * no-op PATCH writes no history row. Shared by both store adapters (DRY: one definition of
 * what an "edit" means). Compares only the fields a card edit can touch.
 */
/** The fields of a card that an edit may change. */
export type CardPatch = Partial<Pick<Card, "title" | "body" | "tags" | "priority" | "appRef" | "kind">>;
/** What a person saw in the fields they are changing. */
export type CardWas = Partial<Pick<Card, "title" | "body" | "tags">>;

/** A `#ref` resolved to what it names. A card carries where it lives, so a caller can link to it. */
export type ResolvedRef =
  | { type: "project"; entity: Project }
  | { type: "card"; entity: Card; boardId: string | null; projectId: string | null; lane: string | null };

export function cardEditNote(
  cur: Pick<Card, "title" | "body" | "tags" | "priority" | "appRef" | "kind">,
  patch: CardPatch,
): string | null {
  const changed: string[] = [];
  if (patch.title !== undefined && patch.title !== cur.title) changed.push("title");
  if (patch.body !== undefined && (patch.body ?? "") !== (cur.body ?? "")) changed.push("description");
  if (patch.tags !== undefined && JSON.stringify(patch.tags) !== JSON.stringify(cur.tags)) changed.push("tags");
  if (patch.priority !== undefined && patch.priority !== cur.priority) changed.push("priority");
  if (patch.appRef !== undefined && (patch.appRef ?? null) !== (cur.appRef ?? null)) changed.push("app");
  if (patch.kind !== undefined && (patch.kind ?? null) !== (cur.kind ?? null)) changed.push("kind");
  return changed.length ? `Edited ${changed.join(", ")}` : null;
}

/**
 * One entry in a card's lifecycle trail: created (kind "create"), edited (kind "edit"),
 * a column shift (kind "move", carrying the purpose/remarks) or a UAT note (kind
 * "feedback"). `by` = "ai" | "you". Every entry carries `createdAt` — the timestamp.
 */
export interface CardMove extends Signed {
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
  /**
   * >>> RULE: the role of the project at the OTHER end, whose name stands beside it. For the app that is what the connected
   * project is to it, such as "mobile app". On the page of that project (`inbound`) it is what the app is: "backend". The row
   * holds both, `role` and `app_role`. With one for both ends, a bench read that its phone app is the backend (#card1718).
   */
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

/** What a purge leaves to do outside the tables. */
export interface Purged {
  /** Files to delete: assets and Drive files. Their bytes are kept while an entry is in the bin, so a restore still resolves. */
  keys: string[];
  /** The projects whose bin entry went. Their own files are not among `keys`: they go by folder. */
  projects: string[];
  /** How many of the entries stay, because their thing is still being deleted or is there in part. When that is all of them, the purge is refused. */
  left?: number;
  /** None of the entries that were asked for is there. */
  none?: true;
  /** Some files are not among `keys`: their thing came back meanwhile, and rows that are still to come may name them. The nightly run looks once more. */
  later?: true;
}

/**
 * One entry in the BIN. Deleting snapshots the entity's RAW ROWS, so restoring re-inserts them
 * with their original ids — it returns to exactly the place it left (same lane + position, same
 * parent, same project), and every reference to it keeps working.
 */
export interface TrashEntry extends Signed {
  id: string;
  /**
   * What was deleted.
   * >>> A bin filled before mind-maps were removed can still hold entries whose stored kind is
   * "flow". Nothing writes that kind any more, so it is not in this union; such an entry is
   * still listed (so it can be purged) and its restore is refused by name — see store/rawRows.ts.
   */
  kind: "card" | "board" | "column" | "project" | "doc" | "note" | "sop" | "item" | "roadmap" | "asset" | "drive" | "connection";
  entityId: string;
  projectId: string | null;
  /** What the user sees in the bin. */
  label: string;
  /** Human "where it lived", e.g. "The PhD Engineer board · UAT". */
  origin: string | null;
  deletedBy: string;
  deletedAt: string;
}

/** What a call of Claude's can add (`McpTool.adds`). "feedback" is a note on a card, "drive" a folder there. */
export type AddedKind = "project" | "board" | "card" | "feedback" | "log" | "sop" | "memory" | "roadmap" | "doc" | "folder" | "drive" | "connection";

/** How much is in a project that a person or Claude put there. A project that was just created has none of it. */
export interface ContentCounts {
  /** On all its boards, the finished ones too. */
  cards: number;
  notes: number;
  /** Steps of the SOP that are not standard ones. */
  steps: number;
  /** Notes of the memory. A removed one does not count. */
  memory: number;
  /** Activity: what was asked, and what was done. Every request to Claude in a linked folder is in it. */
  log: number;
  roadmap: number;
  files: number;
  /** Pages of the documentation, without the pictures. */
  pages: number;
  /** Those that were last saved in the dashboard. No repository may have them. */
  ownPages: number;
  /** What was written about the project itself: description, setup guide, both philosophies, cheat sheets. */
  texts: number;
  /** What somebody set up besides: a further board, a folder of their own, an icon, the logo, a colour, a connection of a single app. */
  other: number;
}

/*
  >>> RULE: a method that changes one row by its id answers null when that row is not there, also when somebody
  deleted it while the change was on its way. The route then answers 404 (#card1435). Deleting what is gone is no error.
*/
export interface DataStore {
  readonly backend: string;
  /** Create tables / indexes / collections if missing. Idempotent. */
  init(): Promise<void>;
  /**
   * Release the backend's handles, when it holds any. Called when the stores are reset
   * (tests; a changed configuration) so the factory can rebuild.
   */
  close?(): void;
  /** Cheap liveness probe for /api/health and the setup wizard's "test" button. */
  ping(): Promise<void>;

  // projects
  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  /**
   * The same without the file tree, the dependency graph and the documentation index (empty), like a row of
   * `listProjects`. One read; those three are up to a dozen and 2 MB. Enough to see that a project exists.
   */
  getProjectInfo(id: string): Promise<Project | null>;
  /** Creating a project ALSO auto-creates its linked board (user directive). */
  createProject(input: { name: string; slug: string; rootPath?: string | null; repoUrl?: string | null; forgeCredentialId?: string | null }): Promise<Project>;
  /**
   * `was` holds what the caller saw in the fields it changes. `StaleDoc`, and nothing is written, when one of them holds
   * something else by now, or when the project is written at the same moment. The same words sent again are no conflict.
   */
  updateProject(id: string, patch: Partial<Pick<Project, "name" | "rootPath" | "description" | "repoUrl" | "forgeCredentialId" | "githubUrl" | "gitlabUrl" | "homepage" | "setupGuide" | "aiPhilosophy" | "uiPhilosophy" | "brandColor" | "framework" | "frappeApp" | "benchPath" | "groupId" | "groupRole" | "groupAppRef">>, expectedUpdatedAt?: string, was?: Record<string, unknown>): Promise<Project | null>;
  /** Saves the repository and the account of one app together. Null takes them away. Accounts of other apps stay, also when two owners choose at once. */
  setAppAccount(projectId: string, app: string, pair: AppAccount | null): Promise<Project | null>;
  /** Persist what the indexer computed (size, tech, dir tree, features, dep graph) — automation, not hand-edits. */
  saveProjectIndex(id: string, index: ProjectIndex): Promise<Project | null>;
  /** How much is in a project, in every app of it. Null when it is not there. `standardSteps` are the steps of a SOP that nobody wrote. */
  countContents(id: string, standardSteps: ReadonlySet<string>): Promise<ContentCounts | null>;
  /**
   * Each `delete…` that puts a thing into the Bin resolves false when no such thing is there, nor in the Bin.
   * >>> RULE: deleted a second time it is true (#card1797). Two tabs do that, and a press that is sent again after a lost answer: nothing failed.
   */
  deleteProject(id: string, who?: DoneBy): Promise<boolean>;

  // project groups — a product/system of related projects that share services
  /** Every group, each with its member projects (id, name, role, framework) attached. */
  listGroups(): Promise<ProjectGroupWithMembers[]>;
  getGroup(id: string): Promise<ProjectGroupWithMembers | null>;
  createGroup(input: { name: string; description?: string | null }): Promise<ProjectGroup>;
  /** With `was`, the text the edit started from, it throws `StaleDoc` when the group has another one by now. */
  updateGroup(id: string, patch: Partial<Pick<ProjectGroup, "name" | "description">>, was?: { description: string }): Promise<ProjectGroup | null>;
  deleteGroup(id: string): Promise<boolean>;

  // project cloud memory
  listMemory(projectId: string, app?: string | null): Promise<MemoryEntry[]>;  // live notes only; `app` scopes to one bench app
  listDeletedMemory(projectId: string): Promise<MemoryEntry[]>;    // removed, revivable
  addMemory(input: { projectId: string; content: string; author: string; personId?: string | null; appRef?: string | null }): Promise<MemoryEntry>;
  deleteMemory(id: string): Promise<boolean>;                         // soft — sets deleted_at
  reviveMemory(id: string): Promise<MemoryEntry | null>;           // clears deleted_at

  // roadmap / planning / upcoming
  /** `app` scopes to one app of a Frappe bench; omit for the project's own roadmap. */
  listRoadmap(projectId: string, app?: string | null): Promise<RoadmapItem[]>;
  addRoadmapItem(input: { projectId: string; title: string; detail?: string | null; status?: RoadmapItem["status"]; appRef?: string | null }): Promise<RoadmapItem>;
  setRoadmapStatus(id: string, status: RoadmapItem["status"]): Promise<RoadmapItem | null>;
  deleteRoadmapItem(id: string, who?: DoneBy): Promise<boolean>;

  /** Is this thing still there? One row. A memory note that was removed can come back, and counts as gone. */
  isThere(kind: AddedKind, id: string): Promise<boolean>;

  /*
    Human-friendly refs — `#proj7` names a project, anything else a card (`#card12`, and the
    `#task34` / `#bug7` / `#imp3` refs that work carried before it was folded into the board).
  */
  resolveRef(ref: string): Promise<ResolvedRef | null>;

  // AI/human working log (project-wise, timestamped, session-stamped)
  listLog(projectId: string, limit?: number): Promise<LogEntry[]>;
  addLog(input: { projectId: string; actor: string; personId?: string | null; action: string; sessionId?: string | null }): Promise<LogEntry>;
  /** Recent human UAT feedback/rework across the project's boards — the human→AI channel. */
  /** `boards` = this project's boards when the caller has read them: finding the cards again costs one billed read each. */
  listHumanFeedback(projectId: string, limit?: number, boards?: BoardInfo[]): Promise<HumanFeedback[]>;
  /**
   * How many notes people have left on cards, in the whole workspace. One read. A caller that finds the
   * number it saw last time knows there is nothing new to list. Read it BEFORE the notes.
   */
  countHumanNotes(): Promise<number>;

  // project SOP (numbered steps to read before touching the code)
  /** `app` scopes to one app in a Frappe bench; omit for the project's own SOP. */
  listSop(projectId: string, app?: string | null): Promise<SopStep[]>;
  addSopStep(input: { projectId: string; text: string; dirRef?: string | null; skillRef?: string | null; appRef?: string | null }): Promise<SopStep>;
  getSopStep(id: string): Promise<SopStep | null>;
  /**
   * Edit a step in place — a SOP is refined as the project's standard changes.
   * With `textWas`, the text the edit started from, it throws `StaleDoc` when the step holds another one by now.
   */
  updateSopStep(id: string, patch: { text?: string; dirRef?: string | null; skillRef?: string | null }, textWas?: string): Promise<SopStep | null>;
  deleteSopStep(id: string, who?: DoneBy): Promise<boolean>;

  // notes (the user's own writing surface, per project · app-scoped)
  listNotes(projectId: string, app?: string | null): Promise<Note[]>;
  /** One note by id (for export / direct fetch). */
  findNote(id: string): Promise<Note | null>;
  // ── app-wise connections (Frappe benches only) ──
  /** Connections OWNED by this project's apps (optionally one app), plus the ones pointing AT it. */
  listAppConnections(projectId: string, app?: string | null): Promise<AppConnectionView[]>;
  addAppConnection(input: { projectId: string; appRef: string; connectedId: string; connectedApp?: string | null; role?: string | null; appRole?: string | null; note?: string | null }): Promise<AppConnection>;
  /** With `was`, the words the edit started from, it throws `StaleDoc` when the connection holds others by now. */
  updateAppConnection(id: string, patch: { role?: string | null; note?: string | null }, was?: { role?: string; note?: string }, inbound?: boolean): Promise<AppConnection | null>;
  deleteAppConnection(id: string, who?: DoneBy): Promise<boolean>;

  /** `id`: chosen by the caller. One that is taken is refused (`isTaken`). */
  createNote(input: { id?: string; projectId: string; title: string; content: string; appRef?: string | null; format?: "doc" | "md"; doc?: NoteDoc | null; header?: string | null; footer?: string | null; tags?: string[]; pageNumbers?: boolean; pinned?: boolean }): Promise<Note>;
  /** With `base`, the `updatedAt` the edit started from, it throws `StaleDoc` when the note is another one by now. */
  updateNote(id: string, patch: { title?: string; content?: string; pinned?: boolean; doc?: NoteDoc | null; header?: string | null; footer?: string | null; tags?: string[]; pageNumbers?: boolean }, base?: string): Promise<Note | null>;
  deleteNote(id: string, who?: DoneBy): Promise<boolean>;

  // the bin — deletes land here; restore puts them back exactly where they were
  /** Newest first. "oldest" turns the order round, for the nightly run that works from the old end. */
  listTrash(limit?: number, from?: "newest" | "oldest"): Promise<TrashEntry[]>;
  restoreTrash(id: string): Promise<(TrashEntry & Restored) | null>;
  // >>> RULE: only lib/bin.ts calls the next three. It does what is left to do after them.
  // `before` is given the projects among the entries and every file they name, and is waited for before anything is deleted.
  purgeTrash(ids: string | string[], before?: (all: Purged) => Promise<void>): Promise<Purged>;
  emptyTrash(before?: (all: Purged) => Promise<void>): Promise<Purged>;
  /**
   * Drop the rows of a deleted project that its bin entry did not hold. Resolves false, with nothing
   * touched, when the project is there or can still be restored.
   */
  forgetProject(id: string): Promise<boolean>;
  /** Is this project neither there nor in the Bin? Then nothing brings it back. */
  projectGone(id: string): Promise<boolean>;
  /**
   * Those of these object-store keys that no asset, no Drive file, no page and nothing in the bin names. `nodes`: the files and
   * folders of the Drive whose entries can name one. Without it, every entry of the Drive is read.
   */
  unreferenced(keys: string[], nodes?: string[]): Promise<string[]>;

  // asset folders + assets (object-storage backed)
  listFolders(projectId: string): Promise<AssetFolder[]>;
  createFolder(input: { projectId: string; path: string }): Promise<AssetFolder>;
  /** "stays": one that every project has. */
  deleteFolder(id: string): Promise<"deleted" | "stays" | "none">;
  listAssets(projectId: string, folder?: string, app?: string | null): Promise<Asset[]>;
  /** What `listAssets` gives for each project, in one query for all of them. */
  listAllAssets(): Promise<Asset[]>;
  getAsset(id: string): Promise<Asset | null>;
  /** The asset with this name in this folder. */
  getAssetAt(projectId: string, folder: string, name: string, app?: string | null): Promise<Asset | null>;
  /** This name, or the next one that no asset of the folder has: "logo-2.png". */
  freeAssetName(projectId: string, folder: string, name: string, app?: string | null): Promise<string>;
  /**
   * Upsert on (projectId, folder, name): re-uploading a file KEEPS its id, bumps updatedAt. `key` names the bytes, which are
   * stored already (`storeFile`). What the file held before is in the Bin then, as a file of its own.
   */
  upsertAsset(input: { projectId: string; folder: string; name: string; key: string; contentType: string; size: number; appRef?: string | null } & Partial<DoneBy>): Promise<Asset & Replaced>;
  updateAsset(id: string, patch: { tags?: string[] }, tagsWas?: string[]): Promise<Asset | null>;
  /** Puts an asset into another folder. Its bytes stay where they are. Throws `StaleDoc` when it has changed since `seen`. */
  moveAsset(id: string, toFolder: string, seen: Asset): Promise<Asset | null>;
  deleteAsset(id: string, who?: DoneBy): Promise<boolean>;
  setProjectLogo(projectId: string, assetId: string | null): Promise<Project | null>;
  setProjectPalette(projectId: string, palette: PaletteColor[], was?: PaletteColor[]): Promise<Project | null>;

  // icon configs (module / section / option → an uploaded icon)
  listIconConfig(projectId: string): Promise<IconConfig[]>;
  setIconConfig(input: { projectId: string; scope: IconConfig["scope"]; key: string; assetId: string }): Promise<IconConfig>;

  // the person's own marks on `.claude` session transcripts (the folder itself stays read-only)
  /** Of every session, or of those in `ids`. */
  listClaudeSessionMarks(ids?: string[]): Promise<ClaudeSessionMark[]>;
  /** Name a session, or clear the name with `null`/`""`. */
  setClaudeSessionName(sessionId: string, name: string | null): Promise<ClaudeSessionMark | null>;
  /** Star or un-star a session. Independent of its name — either mark keeps the row alive. */
  setClaudeSessionStar(sessionId: string, starred: boolean): Promise<ClaudeSessionMark | null>;
  /** False: there is none with this id. The same for a cheatsheet and an abbreviation. */
  deleteIconConfig(id: string): Promise<boolean>;

  // per-library cheatsheets (version-specific notes; upsert on (projectId, library))
  listCheatsheets(projectId: string): Promise<Cheatsheet[]>;
  getCheatsheet(projectId: string, library: string): Promise<Cheatsheet | null>;
  setCheatsheet(input: { projectId: string; library: string; content: string; version?: string | null }): Promise<Cheatsheet>;
  deleteCheatsheet(id: string): Promise<boolean>;

  // authored documentation (dev + user)
  listDocs(projectId: string, kind?: "dev" | "user", app?: string | null): Promise<Doc[]>;
  /** The same rows without the text. A bench with a thousand pages is 19 MB with it. */
  listDocInfo(projectId: string, kind?: "dev" | "user", app?: string | null): Promise<DocInfo[]>;
  /** The project's own pages (none of an app), each with its fingerprint. No text is loaded, but for a page that has none stored yet. */
  listDocHashes(projectId: string): Promise<DocHash[]>;
  getDoc(id: string): Promise<Doc | null>;
  createDoc(input: DocSyncFields & { syncId?: string; projectId: string; kind: "dev" | "user"; title: string; content: string; appRef?: string | null }): Promise<Doc>;
  updateDoc(id: string, patch: DocSyncFields & { title?: string; content?: string }, expectedUpdatedAt?: string): Promise<Doc | null>;
  deleteDoc(id: string, expectedUpdatedAt?: string, who?: DoneBy): Promise<void>;

  // Drive — a workspace file manager (folders + files) over the ObjectStore
  listDrive(parentId: string | null): Promise<DriveNode[]>;
  /** The files of the whole Drive, at most `limit`, in no order. No folder is read. */
  listDriveFiles(limit: number): Promise<DriveNode[]>;
  /** Search the WHOLE drive by name (type filtering + sort are applied client-side). */
  searchDrive(query: string, limit?: number): Promise<DriveNode[]>;
  getDriveNode(id: string): Promise<DriveNode | null>;
  /** The file of this name in this folder: the one `upsertDriveFile` replaces. */
  findDriveFile(parentId: string | null, name: string): Promise<DriveNode | null>;
  /** This name, or the next one that no file of the folder has: "plan 2.md". */
  freeDriveName(parentId: string | null, name: string): Promise<string>;
  drivePath(id: string): Promise<DriveNode[]>;               // breadcrumb: root → node
  driveSubtree(id: string): Promise<DriveNode[]>;            // node + all descendants (recursive delete)
  createDriveFolder(input: { parentId: string | null; name: string; color?: string | null; addedBy?: string; personId?: string | null }): Promise<DriveNode>;
  /** As `upsertAsset`, on (parentId, name). Throws "FOREIGN KEY constraint failed" when the folder is gone (`intoFolder`, lib/api.ts). */
  upsertDriveFile(input: { parentId: string | null; name: string; key: string; contentType: string; size: number; addedBy?: string; personId?: string | null }): Promise<DriveNode & Replaced>;
  /** New bytes for this one file, whatever its name and folder are now. The caller deletes the older ones. Throws `StaleDoc` when it has changed since `seen`. */
  editDriveFile(seen: DriveNode, next: { key: string; contentType: string; size: number }): Promise<DriveNode | null>;
  updateDriveNode(id: string, patch: { name?: string; color?: string | null; parentId?: string | null }): Promise<DriveNode | null>;
  deleteDriveNode(id: string, who?: DoneBy): Promise<boolean>;

  // boards + columns + cards (kanban)
  listBoards(projectId?: string): Promise<Board[]>;
  /** `keep`: for a reader that comes back often. The store may keep the cards and ask only for what changed (FindOpts.keep). */
  getBoard(id: string, opts?: { keep?: true }): Promise<FullBoard | null>;
  /**
   * The same board without the descriptions. A board of 1,300 cards is 3 MB with them and half a megabyte without.
   * `lanes` picks the lanes whose cards are read; without it, all of them.
   */
  getBoardInfo(id: string, lanes?: (columns: BoardColumn[]) => BoardColumn[]): Promise<BoardInfo | null>;
  /** The lanes of a board in order, without a single card. To find a lane, ask this and not `getBoard`. */
  listColumns(boardId: string): Promise<BoardColumn[]>;
  /** The board and the project of one lane, or null when it is gone. Two rows. */
  laneAt(id: string): Promise<{ boardId: string; projectId: string | null } | null>;
  createBoard(input: { projectId?: string | null; title: string }): Promise<Board>;
  /** Rename a board (its title). Returns null when the board does not exist. */
  updateBoard(id: string, patch: { title: string }): Promise<Board | null>;
  deleteBoard(id: string, who?: DoneBy): Promise<boolean>;

  createColumn(input: { boardId: string; title: string; color?: string | null; kind?: string | null }): Promise<BoardColumn>;
  renameColumn(id: string, title: string): Promise<BoardColumn | null>;
  deleteColumn(id: string, who?: DoneBy): Promise<boolean>;

  createCard(input: { columnId: string; title: string; body?: string | null; tags?: string[]; appRef?: string | null; kind?: CardKind | null; priority?: string | null } & Partial<DoneBy>): Promise<Card>;
  getCard(id: string): Promise<Card | null>;
  /**
   * >>> A card's `appRef` IS patchable, unlike every other app-scoped entity (an item's, a note's
   * and a doc's app is fixed at creation). Two reasons: the board is fully the user's to edit
   * (policy 2026-07-26), and every card that predates app scope carries none — if the app could
   * only be set at creation, an existing board could never be categorised at all. The change lands
   * in the card's history like any other edit.
   * `was` is what the edit started from. When the card holds another title, text or tags by now, nothing
   * is written and StaleDoc is thrown. Not the card's `updatedAt`: that changes with every move.
   * What is there already is no conflict: a save whose answer was lost is sent again.
   */
  updateCard(id: string, patch: CardPatch, by?: string | DoneBy, was?: CardWas): Promise<Card | null>;
  /**
   * Move a card to a column at a position — the drag-and-drop primitive.
   * A cross-column move records a 'move' history row (its purpose/remarks + who).
   * `toPosition` is a place in the lane, not counting the card itself. 0 is the top. The top and "end"
   * of another lane need no read of that lane, so a caller that means the end says so.
   * With `from`, the lane the caller saw the card in, it throws `StaleDoc` when the card is in another one, or is
   * written by someone else at the same moment.
   */
  moveCard(id: string, toColumnId: string, toPosition: number | "end", opts?: { note?: string | null; from?: string } & Partial<DoneBy>): Promise<Card | null>;
  deleteCard(id: string, who?: DoneBy): Promise<boolean>;
  /** Append a UAT note to a card's trail (kind 'feedback'). The human carve-out. */
  addCardFeedback(input: { cardId: string; note: string } & Partial<DoneBy>): Promise<CardMove | null>;
  /** A card's full lifecycle trail (moves + feedback), newest first. */
  listCardMoves(cardId: string): Promise<CardMove[]>;

  // abbreviations (the rich editor's `$`-menu expansions)
  listAbbreviations(): Promise<Abbr[]>;
  createAbbreviation(input: { key: string; value: string }): Promise<Abbr>;
  deleteAbbreviation(id: string): Promise<boolean>;

  // search across everything (docs/designs/search.md, section 5)
  /**
   * The newest `limit` rows of ONE kind, across the whole workspace — what search reads.
   *
   * >>> WHY search has a read of its own: every other list is scoped (a project's notes, a
   * board's cards) and most filter on `app_ref`, so walking them would cost a query per project
   * and still miss what belongs to a sub-project. One bounded read per kind is both cheaper and
   * complete.
   * >>> RULE: a READ — it changes nothing and announces nothing (its name starts with `list`, which
   * is how the live wrapper tells a read from a change).
   * >>> RULE: bounded. `capped` is true when the table held more than `limit` rows, so the caller
   * can say "older ones were not searched" instead of pretending the answer is whole.
   * >>> RESTRICTION: heavy columns are left behind (a project's file tree, a document note's
   * pages, its header and footer). The rows are for matching titles and text, not for showing.
   */
  listForSearch<K extends keyof SearchRows>(kind: K, limit: number): Promise<SearchPage<SearchRows[K]>>;

  // api keys (the token the CLI / skill presents). Hash-only, show-once, revocable.
  listApiKeys(): Promise<ApiKey[]>;
  countApiKeys(): Promise<number>;
  createApiKey(input: { name: string; keyHash: string; prefix: string }): Promise<ApiKey>;
  /** Query only (CQS): find an active key by its hash, or null. */
  findApiKeyByHash(keyHash: string): Promise<ApiKey | null>;
  touchApiKey(id: string): Promise<void>;
  revokeApiKey(id: string): Promise<boolean>;

  // forge credentials (GitHub/GitLab token vault — many, named, ENCRYPTED at rest)
  listForgeCredentials(): Promise<ForgeCredential[]>;               // masked (no token)
  getForgeCredential(id: string): Promise<ForgeCredentialFull | null>; // full — server-only, for decryption
  createForgeCredential(input: { label: string; host: string; tokenType: string; tokenEnc: string; tokenTail: string; username: string | null }): Promise<ForgeCredential>;
  updateForgeCredential(id: string, input: Pick<ForgeCredentialFull, "tokenType" | "tokenEnc" | "tokenTail" | "username" | "label">): Promise<ForgeCredential | null>;
  touchForgeCredential(id: string): Promise<void>;
  deleteForgeCredential(id: string): Promise<void>;
}

/**
 * What `listForSearch` can read, by name. `columns` is here only so a card can be traced to its
 * board (card → column → board); a column is not a search result itself.
 */
export interface SearchRows {
  projects: Project;
  boards: Board;
  columns: BoardColumn;
  cards: Card;
  notes: Note;
  docs: Doc;
  memory: MemoryEntry;
  roadmap: RoadmapItem;
  sop: SopStep;
  cheatsheets: Cheatsheet;
  abbreviations: Abbr;
  drive: DriveNode;
}
export interface SearchPage<T> { rows: T[]; capped: boolean }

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
  /** >>> RULE: who reads meanwhile gets the bytes from before or the new ones, never a part. The backup rests on it. */
  put(key: string, data: Buffer | Uint8Array | string, contentType?: string): Promise<void>;
  /**
   * Changes an object that has more than one writer. `next` gets what is stored (null: nothing yet) and gives what is
   * stored instead. When somebody else was faster it is called again, with what that one stored.
   * >>> RULE: a list that is kept as ONE object is changed with this, never with `get` and `put`. Claude saves several
   * notes at the same moment, and each save took the ones before it off the list (#card1655).
   * >>> RULE: what cannot be read is an error, and nothing is written. Taken for an empty list, it would become one.
   * >>> RESTRICTION: not for a key under a swept folder (objectKey.ts), and `next` must be fit to be called twice, also
   * with what it made itself: when the answer to a write is lost on the way, nobody can tell whose bytes are there.
   */
  change(key: string, next: (now: Buffer | null) => string, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  /**
   * The first `maxBytes` bytes of an object — all of it when it is smaller; null when it does not
   * exist (same rule as `get`). For a bounded look at a file that may be large (the usage scan of
   * the Files page, lib/files.ts) without downloading all of it.
   */
  getHead(key: string, maxBytes: number): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  /**
   * Keys under a FOLDER-style prefix ("rich/", "claude/sessions/<id>/"), in key order, at most
   * `limit` (default 1000). Used by housekeeping, the attachments view and the cloud self-check —
   * never on a request's hot path.
   */
  list(prefix: string, limit?: number): Promise<ObjectListing[]>;
  /**
   * The keys under a FOLDER-style prefix that come after the key `after` (null: from the first), in
   * key order, at most `limit`. Fewer than `limit` means that nothing follows. `after` is a place in
   * the order and need not exist. It is how a whole folder is walked (the backup): `list` always
   * starts at the first key, so it can only be cut short.
   * >>> RULE: a part that cannot be read throws. A short answer would read as "that was all".
   */
  listAfter(prefix: string, after: string | null, limit: number): Promise<ObjectListing[]>;

  /*
    ── objects that are never held whole ──
    >>> WHY these exist: `put` and `get` hold an object in memory (32 MB at most). The skills
    library stores files of up to 512 MB, so it needs to look at an object without its bytes,
    read a slice of it, stream it in and out, and join parts the client sent one at a time.
    Both adapters behave the same; test/objects.test.ts runs one set of assertions on each.
  */
  /** Size and last change, without the bytes. null when the object does not exist. */
  stat(key: string): Promise<ObjectStat | null>;
  /**
   * Make an object look just changed WITHOUT rewriting it: `stat().updatedAt` becomes now, the
   * bytes stay as they are. Resolves false when the object does not exist.
   * >>> WHY: content that is reused instead of stored again (a skill file already in the bucket,
   * lib/skills) is about to be named by a new record. Touching it first tells the sweep of unused
   * files "somebody needs this" before that record exists — see `deleteIfOlder`.
   */
  touch(key: string): Promise<boolean>;
  /**
   * Delete the object ONLY IF its last change is older than `before` (ISO-8601). Resolves true
   * when it was deleted; false when it is younger, was changed while this ran, or does not exist.
   * Throws on a `before` that is not a date.
   * >>> RULE: looking and deleting are one step. A `touch` or a new `put` that lands while this
   * runs always wins: either this sees the newer change and leaves the object, or the other call
   * finds the object gone and its caller stores the bytes again. An object is never removed
   * after a caller was told "it is there and fresh".
   * >>> RESTRICTION: for keys whose content never changes (content-addressed). On the filesystem
   * an object that had to be put back never replaces a newer one at the same key.
   * >>> RESTRICTION: only for keys in the swept folders (`SWEPT_PREFIXES`, objectKey.ts). Any other
   * key throws on every backend, because an S3-style store can keep the rule above only where
   * every writer checks for a running sweep.
   */
  deleteIfOlder(key: string, before: string): Promise<boolean>;
  /**
   * Bytes `start..end`, both inclusive; fewer when the object ends sooner, none when it ends
   * before `start`. null when the object does not exist. Throws on a range that is not one.
   */
  getRange(key: string, start: number, end: number): Promise<Buffer | null>;
  /** The object as a stream, optionally one byte range of it (clipped like `getRange`). null when it does not exist. */
  openRead(key: string, range?: ByteRange): Promise<Readable | null>;
  /**
   * Store a stream as ONE object of any size, and resolve the number of bytes written.
   * >>> RULE: the object appears whole or not at all. When the stream fails, nothing is stored
   * under `key` and the stream's own error is what rejects — a caller that aborts a stream
   * because it is too large or its hash is wrong gets its own error back.
   */
  putStream(key: string, body: Readable, contentType?: string): Promise<{ size: number }>;
  /** Server-side copy; `to` is replaced. Throws when `from` does not exist. */
  copy(from: string, to: string): Promise<void>;
  /**
   * Join `parts`, in order, into `to`, then delete the parts. Throws when a part does not exist;
   * `to` then never holds half a join (a new `to` does not appear) and the parts that exist are kept.
   */
  compose(parts: string[], to: string, contentType?: string): Promise<void>;
  /**
   * A URL the CLIENT may PUT exactly `size` bytes of `contentType` to, with the headers it must
   * send, or null when this backend cannot sign (the filesystem; an emulator; a service account
   * that may not sign). The caller then sends the bytes through the app instead.
   * >>> RESTRICTION: only for a key under `SIGNED_PUT_PREFIX` (objectKey.ts); anything else throws.
   */
  signedPutUrl(key: string, o: { size: number; contentType: string; expiresSec: number }): Promise<SignedPut | null>;
  /**
   * A URL the CLIENT may GET the object from, served as a download, or null when this backend
   * cannot sign. >>> RESTRICTION: only for a key under `SIGNED_GET_PREFIX`; anything else throws.
   */
  signedGetUrl(key: string, o: { expiresSec: number; filename?: string }): Promise<string | null>;
  /**
   * What someone with NO credential can do to the bucket, found out by asking the way a stranger
   * would: three requests with no signature. `key` is an object the caller has just written (the
   * read is tried on it); the write is tried on `<key>.anonymous` and undone when it got through.
   * Throws when that could not be found out. All false means that each question was refused.
   * Null where it is not asked: files on this machine's disk, and Cloud Storage, whose bucket the
   * deploy refuses unless it PREVENTS public access (deploy/deploy.sh, step 3) — a setting, which
   * is stronger than a probe.
   * `strangerMs`: how long the three may take. Without it, as long as a page can wait.
   */
  publicAccess(key: string, strangerMs?: number): Promise<PublicAccess | null>;
}

/** What a bucket lets a stranger do. All false is the only answer a workspace's files are safe with. */
export interface PublicAccess { read: boolean; list: boolean; write: boolean }

export interface ObjectStat {
  size: number;
  /** ISO-8601 */
  updatedAt: string;
}
/** Bytes `start..end`, both inclusive. */
export interface ByteRange { start: number; end: number }
/** A signed upload: the URL and the exact headers the client must send with its PUT. */
export interface SignedPut { url: string; headers: Record<string, string> }

export interface ObjectListing {
  key: string;
  size: number;
  /** ISO-8601 */
  updatedAt: string;
}
