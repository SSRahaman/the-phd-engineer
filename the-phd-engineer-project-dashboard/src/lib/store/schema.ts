/**
 * Relational schema for the SQL adapters (SQLite today; the same DDL, minus the
 * SQLite-isms, seeds Postgres/MySQL later). String ids (nanoid) — never
 * auto-increment — so ids are stable across a backend migration and safe to
 * share. Timestamps are ISO-8601 text.
 *
 * >>> RULE (project name is UNIQUE — user directive): enforced at the column. The
 * API turns the resulting constraint error into a friendly 409.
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
  dep_flow_id  TEXT,
  ai_philosophy TEXT,
  ui_philosophy TEXT,
  brand_color  TEXT,
  palette_json TEXT,
  structure_json TEXT,
  logo_asset_id TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS flows (
  id         TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'mindmap',
  scene      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flows_project ON flows(project_id);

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
  column_id  TEXT NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT,
  tags       TEXT NOT NULL DEFAULT '[]',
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
  created_at TEXT NOT NULL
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
  "ALTER TABLE projects ADD COLUMN dep_flow_id TEXT",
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
  "ALTER TABLE projects ADD COLUMN libraries_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE projects ADD COLUMN structure_json TEXT",
  "ALTER TABLE projects ADD COLUMN docs_json TEXT",
  "ALTER TABLE drive_nodes ADD COLUMN added_by TEXT NOT NULL DEFAULT 'you'",
  "ALTER TABLE board_columns ADD COLUMN kind TEXT",
  "ALTER TABLE project_log ADD COLUMN session_id TEXT",
];
