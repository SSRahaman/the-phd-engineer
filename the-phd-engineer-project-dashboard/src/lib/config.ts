import "server-only";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Config file loader.
 *
 * >>> WHY: one file holds every backend choice + secret so the app is portable —
 * copy the config + the data dir (which may live on an external SSD) and the
 * whole workspace moves. Secrets (DB passwords, object-store keys, the API token
 * the skill authenticates with) live ONLY here; `publicConfig()` is the only
 * thing allowed to cross to the browser and it carries no secret.
 * >>> RESTRICTION: never log the raw config, never return a secret from an API,
 * never add a secret field to publicConfig(). The setup wizard (later pass)
 * writes this file chmod 600.
 */

export type DbBackend = "sqlite" | "postgres" | "mysql" | "mariadb" | "mongodb";
export type ObjectBackend = "fs" | "minio" | "gcs";

export interface DbConfig {
  backend: DbBackend;
  /** sqlite: file path (may point at an SSD). Relative paths resolve under dataDir. */
  path?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string; // secret
  database?: string;
  /** cloud connection string (Cloud SQL, Atlas, …). secret. */
  url?: string;
}
export interface ObjectConfig {
  backend: ObjectBackend;
  /** fs: directory (may point at an SSD). Relative resolves under dataDir. */
  dir?: string;
  endpoint?: string;
  region?: string;
  bucket?: string;
  accessKey?: string; // secret
  secretKey?: string; // secret
  /** gcs: path to a service-account key file. secret. */
  keyFile?: string;
}
export interface PhdConfig {
  app: { name: string; port: number };
  /** Root for portable local data (sqlite db + fs objects). Relocate to an SSD here. */
  dataDir: string;
  db: DbConfig;
  objects: ObjectConfig;
  security: {
    /** Bearer token the `the-phd-engineer` skill / MCP server present to the API. secret. */
    apiToken?: string;
  };
  setupComplete: boolean;
}

const CONFIG_PATH =
  process.env.PHD_CONFIG || path.join(process.cwd(), "phd.config.json");

/** Portable, zero-setup defaults: SQLite + local FS under ./data. */
function defaults(): PhdConfig {
  return {
    app: { name: "The PhD Engineer", port: Number(process.env.PORT) || 4319 },
    dataDir: path.join(process.cwd(), "data"),
    db: { backend: "sqlite", path: "phd.db" },
    objects: { backend: "fs", dir: "objects" },
    security: {},
    setupComplete: false,
  };
}

let cached: PhdConfig | null = null;

export function loadConfig(): PhdConfig {
  if (cached) return cached;
  const base = defaults();
  if (existsSync(CONFIG_PATH)) {
    try {
      const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Partial<PhdConfig>;
      cached = {
        ...base,
        ...raw,
        app: { ...base.app, ...raw.app },
        db: { ...base.db, ...raw.db },
        objects: { ...base.objects, ...raw.objects },
        security: { ...base.security, ...raw.security },
      };
    } catch {
      cached = base; // corrupt config → fall back to portable defaults, never crash
    }
  } else {
    cached = base;
  }
  return cached;
}

export function saveConfig(next: PhdConfig): void {
  cached = next;
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
}

/** Absolute path under the (possibly SSD-relocated) data dir. Creates it if missing. */
export function dataPath(...parts: string[]): string {
  const cfg = loadConfig();
  const root = path.isAbsolute(cfg.dataDir) ? cfg.dataDir : path.join(process.cwd(), cfg.dataDir);
  const p = path.join(root, ...parts);
  mkdirSync(path.dirname(p), { recursive: true });
  return p;
}

/** The ONLY shape allowed to reach the browser — backend names + has-secret flags, never a secret. */
export function publicConfig() {
  const c = loadConfig();
  return {
    app: c.app,
    setupComplete: c.setupComplete,
    db: { backend: c.db.backend },
    objects: { backend: c.objects.backend },
    hasApiToken: Boolean(c.security.apiToken),
  };
}

/** True if the request's bearer token matches the configured API token. */
export function checkApiToken(header: string | null): boolean {
  const token = loadConfig().security.apiToken;
  if (!token) return true; // no token configured (local dev) → open
  const presented = header?.replace(/^Bearer\s+/i, "").trim();
  return presented === token;
}
