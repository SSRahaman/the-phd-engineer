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
  color    TEXT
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

-- Tasks + issues raised on a project.
CREATE TABLE IF NOT EXISTS project_items (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,          -- 'task' | 'issue'
  status     TEXT NOT NULL,          -- 'open' | 'closed' | 'resolved'
  title      TEXT NOT NULL,
  body       TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_project ON project_items(project_id);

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
];
