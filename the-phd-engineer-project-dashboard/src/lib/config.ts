import "server-only";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runtimeMode } from "./mode";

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
 *
 * >>> ENV FIRST (the hosted posture): a container image is read-only and identical on every
 * instance, so on Cloud Run there IS no config file — every choice arrives as an environment
 * variable and always wins over the file (`fromEnv`). Hosted defaults are Firestore + Cloud
 * Storage with Application Default Credentials: no key file, no password, nothing to leak.
 * In hosted mode `saveConfig()` refuses to write; settings a user can change at runtime live in
 * the store (DocStore `settings`), which every instance shares.
 */

export type DbBackend = "sqlite" | "postgres" | "mysql" | "mariadb" | "mongodb" | "firestore";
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
  /** firestore: GCP project id (omit to let Application Default Credentials decide). */
  projectId?: string;
  /** firestore: database id — "(default)" unless the deploy created a named one. */
  databaseId?: string;
  /** firestore: collection-name prefix (default "phd") — lets two workspaces share one database. */
  prefix?: string;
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
  /** gcs: path to a service-account key file. secret. Leave unset on Cloud Run (ADC). */
  keyFile?: string;
  /** gcs: GCP project id (omit to let Application Default Credentials decide). */
  projectId?: string;
  /** gcs: key prefix inside the bucket (no leading/trailing slash) — lets a bucket be shared. */
  prefix?: string;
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

/**
 * Zero-setup defaults.
 * Local: SQLite + local FS under ./data (portable — copy the folder, the workspace moves).
 * Hosted: Firestore + Cloud Storage, and a scratch dir under /tmp (the only writable path in a
 * Cloud Run container; it is memory-backed and per-instance, so NOTHING durable may live there).
 */
function defaults(): PhdConfig {
  const hosted = runtimeMode() === "hosted";
  return {
    app: { name: "The PhD Engineer", port: Number(process.env.PORT) || 4319 },
    dataDir: hosted ? "/tmp/phd-data" : path.join(process.cwd(), "data"),
    db: hosted ? { backend: "firestore" } : { backend: "sqlite", path: "phd.db" },
    objects: hosted ? { backend: "gcs" } : { backend: "fs", dir: "objects" },
    security: {},
    setupComplete: false,
  };
}

const DB_BACKENDS: readonly DbBackend[] = ["sqlite", "postgres", "mysql", "mariadb", "mongodb", "firestore"];
const OBJECT_BACKENDS: readonly ObjectBackend[] = ["fs", "minio", "gcs"];

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

/**
 * Lay the environment over a config. ENV ALWAYS WINS.
 *
 * >>> RULE: an unknown backend name is an operator typo, and guessing would silently point the
 * app at the wrong (empty) database — so it throws, loudly, at first use.
 * >>> RESTRICTION: only NON-secret choices are read here. Secrets the process needs
 * (PHD_SECRET, OAuth client secrets, PHD_CRON_SECRET) are read from `process.env` at their one
 * point of use and never copied into this object, so they can never ride out in a config dump.
 */
function fromEnv(c: PhdConfig): PhdConfig {
  const db = { ...c.db };
  const objects = { ...c.objects };
  const dbBackend = env("PHD_DB_BACKEND")?.toLowerCase();
  if (dbBackend) {
    if (!DB_BACKENDS.includes(dbBackend as DbBackend)) throw new Error(`PHD_DB_BACKEND="${dbBackend}" is not a known backend (${DB_BACKENDS.join(", ")})`);
    db.backend = dbBackend as DbBackend;
  }
  const objBackend = env("PHD_OBJECTS_BACKEND")?.toLowerCase();
  if (objBackend) {
    if (!OBJECT_BACKENDS.includes(objBackend as ObjectBackend)) throw new Error(`PHD_OBJECTS_BACKEND="${objBackend}" is not a known backend (${OBJECT_BACKENDS.join(", ")})`);
    objects.backend = objBackend as ObjectBackend;
  }
  const gcp = env("PHD_GCP_PROJECT") || env("GOOGLE_CLOUD_PROJECT") || env("GCLOUD_PROJECT");
  if (gcp) { db.projectId = gcp; objects.projectId = gcp; }
  const fsDb = env("PHD_FIRESTORE_DATABASE");
  if (fsDb) db.databaseId = fsDb;
  const fsPrefix = env("PHD_FIRESTORE_PREFIX");
  if (fsPrefix) db.prefix = fsPrefix;
  const bucket = env("PHD_GCS_BUCKET");
  if (bucket) objects.bucket = bucket;
  const gcsPrefix = env("PHD_GCS_PREFIX");
  if (gcsPrefix) objects.prefix = gcsPrefix.replace(/^\/+|\/+$/g, "");
  return { ...c, dataDir: env("PHD_DATA_DIR") || c.dataDir, db, objects };
}

let cached: PhdConfig | null = null;

export function loadConfig(): PhdConfig {
  if (cached) return cached;
  const base = defaults();
  let merged = base;
  if (existsSync(CONFIG_PATH)) {
    try {
      const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Partial<PhdConfig>;
      merged = {
        ...base,
        ...raw,
        app: { ...base.app, ...raw.app },
        db: { ...base.db, ...raw.db },
        objects: { ...base.objects, ...raw.objects },
        security: { ...base.security, ...raw.security },
      };
    } catch {
      merged = base; // corrupt config → fall back to portable defaults, never crash
    }
  }
  cached = fromEnv(merged);
  return cached;
}

/** Forget the memoized config so the next loadConfig() re-reads file + environment. Tests only. */
export function resetConfigCache(): void {
  cached = null;
}

export function saveConfig(next: PhdConfig): void {
  // >>> A hosted image is read-only AND shared by every instance: a file written here would be
  // invisible to the next instance and gone on the next deploy. Refuse rather than pretend.
  if (runtimeMode() === "hosted") {
    throw new Error("the hosted dashboard is configured by environment variables — change them on the Cloud Run service (settings a user can change live in the store)");
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
  cached = fromEnv(next);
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
