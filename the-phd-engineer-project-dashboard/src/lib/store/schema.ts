/**
 * Relational schema for the SQL adapters (SQLite today; the same DDL, minus the
 * SQLite-isms, seeds Postgres/MySQL later). String ids (nanoid) — never
 * auto-increment — so ids are stable across a backend migration and safe to
 * share. Timestamps are ISO-8601 text.
 *
 * >>> RULE (project name is UNIQUE — user directive): enforced at the column. The
 * API turns the resulting constraint error into a friendly 409.
 *
 * >>> RULE (a removed feature leaves NO trace here, and NO DROP anywhere): when the mind-map
 * and the Structure tab were removed, the `flows` table and `projects.dep_flow_id` /
 * `projects.structure_json` simply stopped being declared — below and in SQLITE_MIGRATIONS —
 * so a new database never gets them. A database made earlier keeps them, unread and unwritten:
 * dropping would destroy data on an upgrade for no gain. The code that has to cope with rows
 * captured under the older shape (the bin, a backend migration) is store/rawRows.ts.
 */
export const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id           TEXT PRIMARY KEY,
  ref          TEXT,
  name         TEXT NOT NULL UNIQUE,
  slug         TEXT NOT NULL UNIQUE,
  root_path    TEXT,
  description  TEXT,
  github_url   TEXT,
  gitlab_url   TEXT,
  homepage     TEXT,
  setup_guide  TEXT,
  size_bytes   INTEGER,
  file_count   INTEGER,
  indexed_at   TEXT,
  tech_json    TEXT NOT NULL DEFAULT '[]',
  tree_json    TEXT,
  features_json TEXT NOT NULL DEFAULT '[]',
  libraries_json TEXT NOT NULL DEFAULT '[]',
  docs_json    TEXT,
  dep_json     TEXT,
  ai_philosophy TEXT,
  ui_philosophy TEXT,
  brand_color  TEXT,
  palette_json TEXT,
  logo_asset_id TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS boards (
  id         TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_boards_project ON boards(project_id);

CREATE TABLE IF NOT EXISTS board_columns (
  id       TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  title    TEXT NOT NULL,
  position INTEGER NOT NULL,
  color    TEXT,
  -- Optional semantic role, robust to renames. 'uat' marks the lane where a
  -- human may leave rich-text feedback / request rework (the one board write a
  -- person is allowed). NULL = an ordinary lane.
  kind     TEXT
);
CREATE INDEX IF NOT EXISTS idx_columns_board ON board_columns(board_id);

CREATE TABLE IF NOT EXISTS cards (
  id         TEXT PRIMARY KEY,
  ref        TEXT,
  column_id  TEXT NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
  -- For a Frappe bench, the app this card's work belongs to (app-scoped like
  -- items/memory/docs). NULL = the bench itself. A bench holds many apps behind
  -- ONE board, so without this a card never says which app to open.
  app_ref    TEXT,
  title      TEXT NOT NULL,
  body       TEXT,
  tags       TEXT NOT NULL DEFAULT '[]',
  priority   TEXT,
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cards_column ON cards(column_id);

-- A card's lifecycle trail: every column shift (kind='move', with the purpose/
-- remarks) and every UAT note (kind='feedback'). The shift count is just the
-- number of 'move' rows. from_col/to_col store column TITLES so the history
-- still reads correctly after a column is renamed or deleted.
CREATE TABLE IF NOT EXISTS card_moves (
  id         TEXT PRIMARY KEY,
  card_id    TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL DEFAULT 'move',
  from_col   TEXT,
  to_col     TEXT,
  note       TEXT,
  by         TEXT NOT NULL DEFAULT 'ai',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_card_moves_card ON card_moves(card_id);

-- Tasks + issues raised on a project.
CREATE TABLE IF NOT EXISTS project_items (
  id         TEXT PRIMARY KEY,
  ref        TEXT,                   -- 'task34' | 'bug34'
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,          -- 'task' | 'issue'
  status     TEXT NOT NULL,          -- 'open' | 'closed' | 'resolved'
  title      TEXT NOT NULL,
  body       TEXT,
  dir_ref    TEXT,                   -- the module/dir/section the item concerns
  -- The board lane this work sits in, so a task/bug moves through To do → Working
  -- on it → Testing like a card. NULL = the backlog lane (the default, and where a
  -- lane that has since been deleted resolves back to). NO foreign key on purpose:
  -- a card CASCADEs with its lane, an item must SURVIVE one — see lib/boardLanes.
  column_id  TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_project ON project_items(project_id);
CREATE INDEX IF NOT EXISTS idx_items_ref ON project_items(ref);

-- Sequential counters for human-friendly refs (#proj / #task / #bug).
CREATE TABLE IF NOT EXISTS counters (
  name TEXT PRIMARY KEY,
  n    INTEGER NOT NULL
);

-- AI/human working log (project-wise, timestamped).
CREATE TABLE IF NOT EXISTS project_log (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  -- The Claude session that wrote this entry — the AI always records it, so a
  -- future session can trace what a past one did and resume its context.
  session_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_log_project ON project_log(project_id);

-- Project SOP — numbered steps to read before touching the code.
CREATE TABLE IF NOT EXISTS project_sop (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  text       TEXT NOT NULL,
  dir_ref    TEXT,
  skill_ref  TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sop_project ON project_sop(project_id);

-- Durable per-project memory ("project cloud memory").
CREATE TABLE IF NOT EXISTS project_memory (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  content    TEXT NOT NULL,
  author     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- Soft delete: a removed memory keeps its row so it can be REVIVED. NULL = live.
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_project ON project_memory(project_id);

-- Planning / roadmap / upcoming features.
CREATE TABLE IF NOT EXISTS project_roadmap (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  detail     TEXT,
  status     TEXT NOT NULL,          -- 'planned' | 'in_progress' | 'done'
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_roadmap_project ON project_roadmap(project_id);

-- Authored documentation pages (developer + user-facing), markdown.
CREATE TABLE IF NOT EXISTS project_docs (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,   -- 'dev' | 'user'
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_project ON project_docs(project_id);

-- Per-library cheatsheets (markdown; version-specific). Upsert on (project, library).
CREATE TABLE IF NOT EXISTS project_cheatsheets (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  library    TEXT NOT NULL,
  content    TEXT NOT NULL,
  version    TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, library)
);
CREATE INDEX IF NOT EXISTS idx_cheatsheets_project ON project_cheatsheets(project_id);

-- Asset folders (default: assets · icons · live-codebase; plus user-created).
CREATE TABLE IF NOT EXISTS project_folders (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, path)
);
CREATE INDEX IF NOT EXISTS idx_folders_project ON project_folders(project_id);

-- Uploaded assets (logo, icons, images, files) — bytes live in the ObjectStore.
CREATE TABLE IF NOT EXISTS project_assets (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  folder       TEXT NOT NULL,
  name         TEXT NOT NULL,
  object_key   TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  tags         TEXT NOT NULL DEFAULT '[]',
  created_at   TEXT NOT NULL,
  updated_at   TEXT,
  UNIQUE(project_id, folder, name)
);
CREATE INDEX IF NOT EXISTS idx_assets_project ON project_assets(project_id);

-- Icon configs: module/section/option → an uploaded icon.
CREATE TABLE IF NOT EXISTS project_icons (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope      TEXT NOT NULL,   -- 'module' | 'section' | 'option'
  key        TEXT NOT NULL,
  asset_id   TEXT NOT NULL,
  UNIQUE(project_id, scope, key)
);
CREATE INDEX IF NOT EXISTS idx_icons_project ON project_icons(project_id);

-- A person's own MARKS on a .claude session transcript, keyed by its uuid: the name they
-- gave it and whether they starred it.
--
-- >>> The table is called ..._names because that is all it first held. Renaming it would take a
-- bespoke copy-the-rows migration across three SQL dialects for a cosmetic win, so the comment
-- carries the truth instead. A row exists only while the person has SOME mark on the session —
-- clearing the name of an unstarred session removes it, and the uuid shows again.
--
-- >>> WHY it lives HERE and not in the .claude folder: lib/claudeScan is read-only by
-- restriction — Claude Code owns that directory and this app never writes into it. A
-- session is otherwise listed only by its uuid, so this table is the dashboard
-- remembering a label for something it can only read. No row = no name (the uuid shows).
CREATE TABLE IF NOT EXISTS claude_session_names (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,   -- the transcript's uuid (its filename, minus .jsonl)
  name       TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Drive — a workspace file manager (folders + files). Bytes live in the ObjectStore.
CREATE TABLE IF NOT EXISTS drive_nodes (
  id           TEXT PRIMARY KEY,
  parent_id    TEXT REFERENCES drive_nodes(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,        -- 'folder' | 'file'
  name         TEXT NOT NULL,
  object_key   TEXT,
  content_type TEXT,
  size         INTEGER NOT NULL DEFAULT 0,
  color        TEXT,
  added_by     TEXT NOT NULL DEFAULT 'you',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_drive_parent ON drive_nodes(parent_id);

-- Rich-editor $-menu abbreviations.
CREATE TABLE IF NOT EXISTS abbreviations (
  id         TEXT PRIMARY KEY,
  key        TEXT NOT NULL UNIQUE,
  value      TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- API keys: hash-only (never the raw key), unique so a hash lookup is O(1).
CREATE TABLE IF NOT EXISTS api_keys (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  last_used_at TEXT
);

-- Forge credentials (GitHub/GitLab). MANY per host, each user-named (label) —
-- a token vault. The token is stored AES-256-GCM ENCRYPTED (token_enc), never in
-- plaintext (see lib/secret.ts); token_tail is the only maskable hint. Projects
-- reference one as their default via projects.forge_credential_id.
CREATE TABLE IF NOT EXISTS forge_credentials (
  id           TEXT PRIMARY KEY,
  label        TEXT NOT NULL,             -- user-given name, e.g. "Work GitHub"
  host         TEXT NOT NULL,             -- 'github' | 'gitlab'
  token_type   TEXT NOT NULL,             -- 'fine-grained' | 'classic' | 'pat'
  token_enc    TEXT NOT NULL,
  token_tail   TEXT NOT NULL,
  username     TEXT,
  created_at   TEXT NOT NULL,
  last_used_at TEXT
);

-- A product/system made of several related projects that share services with each other
-- (e.g. a Frappe backend + a React-Native app + a Node.js cloud service). Membership is on
-- projects (group_id + group_role), so the AI can see a project's siblings and shared services.
CREATE TABLE IF NOT EXISTS project_groups (
  id           TEXT PRIMARY KEY,
  ref          TEXT,
  name         TEXT NOT NULL,
  description  TEXT,                       -- markdown: the architecture / how they share services
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
-- Group membership as ROWS (the read source), so a project — and later a specific bench APP —
-- can belong to a group. Backfilled from projects.group_id on first boot and kept in step by
-- updateProject; the columns on projects stay a write-through mirror so nothing is lost.
CREATE TABLE IF NOT EXISTS project_group_members (
  id         TEXT PRIMARY KEY,
  group_id   TEXT NOT NULL REFERENCES project_groups(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role       TEXT,
  app_ref    TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(group_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_gm_group ON project_group_members(group_id);

-- APP-WISE CONNECTIONS — a Frappe bench only.
--
-- >>> WHY a second table and not more group columns: a group is one membership for a WHOLE project
-- (projects.group_id is single-valued), so a bench of twenty apps gets exactly one connection list
-- between them all, so two apps of one bench cannot point at different projects. A bench is a
-- container of independent apps, so the connection belongs to the APP, not to the bench.
--
-- One row = one directed statement: "app X of this bench works with project Y (optionally as app Z)".
-- It is READ from both ends — the other project sees who connects to it — so there is no second row
-- to keep in step, and no way for the two halves to disagree.
CREATE TABLE IF NOT EXISTS app_connections (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,  -- the bench
  app_ref       TEXT NOT NULL,                                            -- which app OF that bench
  connected_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,  -- the project it works with
  -- "" (never NULL) when the far end is not an app: SQL does not compare NULLs, so a NULL here
  -- would slip past the UNIQUE below and let the same connection be created without limit.
  connected_app TEXT NOT NULL DEFAULT '',
  role          TEXT,                                                     -- what the other one IS to this app
  note          TEXT,                                                     -- what they share (markdown)
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE(project_id, app_ref, connected_id, connected_app)
);
CREATE INDEX IF NOT EXISTS idx_appconn_owner ON app_connections(project_id, app_ref);
CREATE INDEX IF NOT EXISTS idx_appconn_target ON app_connections(connected_id);

-- Per-project NOTES — the user's own writing surface (markdown / rich text), app-scoped like docs.
CREATE TABLE IF NOT EXISTS project_notes (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  app_ref    TEXT,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  format     TEXT NOT NULL DEFAULT 'md',   -- 'doc' (rich document) | 'md' — set at creation, locked
  doc_json   TEXT,                          -- doc format: {tabs:[{id,title,pages:[html]}]}
  header     TEXT,                          -- page furniture, rendered into the exported .docx
  footer     TEXT,
  tags       TEXT NOT NULL DEFAULT '[]',
  page_numbers INTEGER NOT NULL DEFAULT 0,  -- auto 'Page X of Y' in the exported footer
  pinned     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_project ON project_notes(project_id);

-- The BIN. Anything deleted is snapshotted here as its RAW ROWS, so restoring re-inserts them
-- with the SAME ids — the thing comes back in exactly the place it left (same lane + position,
-- same parent, same project). The snapshot column is {"<table>": [row, ...], ...}.
CREATE TABLE IF NOT EXISTS trash (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,       -- card | board | column | project | doc | note | sop | item | roadmap | asset | drive | connection
  entity_id  TEXT NOT NULL,
  project_id TEXT,
  label      TEXT NOT NULL,       -- what the user sees in the bin
  origin     TEXT,                -- human "where it lived", e.g. "The PhD Engineer board · UAT"
  snapshot   TEXT NOT NULL,
  deleted_by TEXT NOT NULL DEFAULT 'you',
  deleted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trash_deleted ON trash(deleted_at);

`;

/**
 * Idempotent column adds for DBs created before these columns existed. SQLite
 * throws "duplicate column name" if already present — the adapter runs each in a
 * try/catch. (A pre-existing `projects` table won't gain the UNIQUE(name) index
 * this way; that only applies to fresh installs, which is fine pre-release.)
 */
export const SQLITE_MIGRATIONS: string[] = [
  "ALTER TABLE projects ADD COLUMN description TEXT",
  "ALTER TABLE projects ADD COLUMN github_url TEXT",
  "ALTER TABLE projects ADD COLUMN gitlab_url TEXT",
  "ALTER TABLE projects ADD COLUMN homepage TEXT",
  "ALTER TABLE projects ADD COLUMN setup_guide TEXT",
  "ALTER TABLE projects ADD COLUMN size_bytes INTEGER",
  "ALTER TABLE projects ADD COLUMN file_count INTEGER",
  "ALTER TABLE projects ADD COLUMN indexed_at TEXT",
  "ALTER TABLE projects ADD COLUMN tech_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE projects ADD COLUMN tree_json TEXT",
  "ALTER TABLE projects ADD COLUMN features_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE projects ADD COLUMN dep_json TEXT",
  "ALTER TABLE projects ADD COLUMN ref TEXT",
  "ALTER TABLE project_items ADD COLUMN ref TEXT",
  "ALTER TABLE project_items ADD COLUMN dir_ref TEXT",
  "ALTER TABLE projects ADD COLUMN ai_philosophy TEXT",
  "ALTER TABLE projects ADD COLUMN logo_asset_id TEXT",
  "ALTER TABLE projects ADD COLUMN ui_philosophy TEXT",
  "ALTER TABLE projects ADD COLUMN brand_color TEXT",
  "ALTER TABLE projects ADD COLUMN palette_json TEXT",
  "ALTER TABLE project_assets ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE project_assets ADD COLUMN updated_at TEXT",
  "ALTER TABLE project_assets ADD COLUMN app_ref TEXT",
  // Notes: format is chosen at CREATION and locked ('doc' = rich document, 'md' = markdown).
  // A doc note carries its own structure (tabs → pages) + page furniture, exported into the .docx.
  "ALTER TABLE project_notes ADD COLUMN format TEXT NOT NULL DEFAULT 'md'",
  "ALTER TABLE project_notes ADD COLUMN doc_json TEXT",
  "ALTER TABLE project_notes ADD COLUMN header TEXT",
  "ALTER TABLE project_notes ADD COLUMN footer TEXT",
  "ALTER TABLE project_notes ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE project_notes ADD COLUMN page_numbers INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE projects ADD COLUMN libraries_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE projects ADD COLUMN docs_json TEXT",
  "ALTER TABLE drive_nodes ADD COLUMN added_by TEXT NOT NULL DEFAULT 'you'",
  "ALTER TABLE board_columns ADD COLUMN kind TEXT",
  "ALTER TABLE project_log ADD COLUMN session_id TEXT",
  "ALTER TABLE projects ADD COLUMN repo_url TEXT",
  "ALTER TABLE projects ADD COLUMN forge_credential_id TEXT",
  "ALTER TABLE project_memory ADD COLUMN deleted_at TEXT",
  "ALTER TABLE cards ADD COLUMN ref TEXT",
  "ALTER TABLE cards ADD COLUMN priority TEXT",
  "ALTER TABLE projects ADD COLUMN framework TEXT",
  "ALTER TABLE projects ADD COLUMN frappe_app TEXT",
  "ALTER TABLE projects ADD COLUMN group_id TEXT",
  "ALTER TABLE projects ADD COLUMN group_role TEXT",
  "ALTER TABLE projects ADD COLUMN group_app_ref TEXT",
  "ALTER TABLE projects ADD COLUMN bench_path TEXT",
  "ALTER TABLE project_sop ADD COLUMN app_ref TEXT",
  "ALTER TABLE project_items ADD COLUMN app_ref TEXT",
  "ALTER TABLE project_memory ADD COLUMN app_ref TEXT",
  "ALTER TABLE project_docs ADD COLUMN app_ref TEXT",
  "ALTER TABLE project_roadmap ADD COLUMN app_ref TEXT",
  // >>> RULE: an app_ref column belongs in BOTH the CREATE TABLE (fresh installs) and this
  // list (DBs made before it existed). project_notes shipped with only the DDL half, so an
  // older DB never grew the column — that ALTER is the belated other half.
  "ALTER TABLE project_notes ADD COLUMN app_ref TEXT",
  "ALTER TABLE cards ADD COLUMN app_ref TEXT",
  // >>> A task/bug travels the board's lanes like a card. Deliberately a plain TEXT column with
  // NO foreign key: a lane can be deleted while its items must survive (a card CASCADEs, an item
  // must not), and the ALTER has to mean the same thing on SQLite, MariaDB and Postgres. A lane
  // that no longer exists is resolved back to the backlog in code — see lib/boardLanes.
  "ALTER TABLE project_items ADD COLUMN column_id TEXT",
  // A star is the second mark a person can put on a session (the first was its name).
  "ALTER TABLE claude_session_names ADD COLUMN starred INTEGER NOT NULL DEFAULT 0",
];
