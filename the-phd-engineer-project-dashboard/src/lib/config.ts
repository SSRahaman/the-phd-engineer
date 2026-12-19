import "server-only";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { diskIsDurable, runtimeMode } from "./mode";
import { MB, SKILL_LIMITS, SKILLS_MAX_ENV, SKILLS_QUOTA_ENV } from "./skills/contract";

/**
 * Where the data lives — read from the ENVIRONMENT, and nowhere else.
 *
 * >>> WHY environment only: a container image is read-only and identical on every instance, so
 * on Cloud Run there is nothing to write a config file to — and a file that exists only on a
 * laptop is a second source of truth that drifts. One mechanism, everywhere: set a variable.
 * Settings a PERSON changes at runtime (retention, workspace name) live in the database
 * (DocStore `settings`), which every instance shares.
 *
 * >>> The database is Firestore on Google Cloud, and that is the default everywhere. For a
 * dashboard on a machine of the owner's own (a Mac mini, a rented server) there is one more:
 *   PHD_DB_BACKEND=sqlite      one file on that machine's disk, through Node's own `node:sqlite`
 *                              (ADR-018). The file is PHD_SQLITE_FILE, by default
 *                              `phd-store.sqlite` under PHD_DATA_DIR.
 *   PHD_DB_BACKEND=postgres    a PostgreSQL server (ADR-018, amended): the address is the secret
 *                              PHD_DATABASE_URL, read where the connection is opened; the tables live
 *                              in the schema PHD_PG_SCHEMA (default `phd`).
 * File bytes go to a bucket, and the operator chooses whose:
 *   PHD_GCS_BUCKET=<name>      Google Cloud Storage (PHD_OBJECTS_BACKEND=gcs)
 *   PHD_S3_BUCKET=<name>       Amazon S3, or any store that speaks its protocol, such as Utho
 *                              object storage (PHD_OBJECTS_BACKEND=s3). With it: PHD_S3_REGION,
 *                              and for a service other than Amazon PHD_S3_ENDPOINT=https://host.
 *                              Optional: PHD_S3_PREFIX, PHD_S3_ADDRESSING=path|virtual.
 * Two stand-ins exist for working without any cloud account:
 *   PHD_DB_BACKEND=memory      nothing is saved; for a quick look and for the tests
 *   PHD_OBJECTS_BACKEND=fs     files in a folder under the data dir; the local default
 * Against the Firestore EMULATOR nothing changes but one variable (FIRESTORE_EMULATOR_HOST).
 *
 * >>> RESTRICTION: only NON-secret choices are read here. Secrets the process needs (PHD_SECRET,
 * OAuth client secrets, PHD_CRON_SECRET) are read from `process.env` at their one point of use
 * and never copied into this object, so they can never ride out in a config dump.
 */

export type DbBackend = "firestore" | "memory" | "sqlite" | "postgres";
export type ObjectBackend = "gcs" | "s3" | "fs";

export interface DbConfig {
  backend: DbBackend;
  /** GCP project id (omit to let Application Default Credentials decide). */
  projectId?: string;
  /** Database id — "(default)" unless the deploy created a named one. */
  databaseId?: string;
  /** Collection-name prefix (default "phd") — lets two workspaces share one database. */
  prefix?: string;
  /**
   * sqlite: the database file (PHD_SQLITE_FILE). Unset means the default name
   * (`DEFAULT_SQLITE_FILE` in store/sqlite/db.ts). Relative resolves under dataDir.
   * `:memory:` is for tests: like PHD_DB_BACKEND=memory it keeps nothing, and the self-check
   * (lib/cloudStatus.ts) fails a hosted dashboard that runs on it.
   */
  file?: string;
  /**
   * postgres: the schema the tables live in (PHD_PG_SCHEMA, default `phd`). Checked here so a bad
   * name stops the app at start; the store reads it again where it opens the connection
   * (`pgTarget()` in store/index.ts), beside the URL.
   */
  schema?: string;
}
export interface ObjectConfig {
  backend: ObjectBackend;
  /** gcs, s3: bucket name. */
  bucket?: string;
  /** gcs: GCP project id (omit to let Application Default Credentials decide). */
  projectId?: string;
  /** gcs, s3: key prefix inside the bucket (no leading/trailing slash) — lets a bucket be shared. */
  prefix?: string;
  /** s3: the region requests are signed for. */
  region?: string;
  /** s3: the address of a service other than Amazon S3 (`https://host`). Unset means Amazon. */
  endpoint?: string;
  /** s3: `path` (`host/bucket/key`) or `virtual` (`bucket.host/key`). Unset lets the adapter choose. */
  addressing?: "path" | "virtual";
  /** fs: directory. Relative resolves under dataDir. */
  dir?: string;
}
/** The skills library's size limits, in bytes. */
export interface SkillsConfig {
  /** Most bytes ONE version of one skill may hold (`PHD_SKILLS_MAX_MB`). */
  maxBytes: number;
  /** Most bytes all skills together may hold (`PHD_SKILLS_QUOTA_MB`). */
  quotaBytes: number;
}
export interface PhdConfig {
  app: { name: string; port: number };
  /** Scratch space (and the `fs` object folder). On Cloud Run only /tmp is writable — and it is memory. */
  dataDir: string;
  db: DbConfig;
  objects: ObjectConfig;
  skills: SkillsConfig;
}

const DB_BACKENDS: readonly DbBackend[] = ["firestore", "memory", "sqlite", "postgres"];
const OBJECT_BACKENDS: readonly ObjectBackend[] = ["gcs", "s3", "fs"];

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

/**
 * >>> RULE: an unknown backend name is an operator typo, and guessing would silently point the
 * app at the wrong (empty) database — so it throws, loudly, at first use.
 */
function pick<T extends string>(variable: string, allowed: readonly T[], fallback: T): T {
  const v = env(variable)?.toLowerCase();
  if (!v) return fallback;
  if (!allowed.includes(v as T)) throw new Error(`${variable}="${v}" is not a known backend (${allowed.join(", ")})`);
  return v as T;
}

/**
 * A size limit given in megabytes. Unset → the default.
 * >>> RULE: a value that is not a whole number from 1 throws, like an unknown backend name does —
 * a typo must not silently become "no limit" or "nothing fits".
 */
function megabytes(variable: string, fallbackMb: number): number {
  const v = env(variable);
  if (v === undefined) return fallbackMb * MB;
  if (!/^\d{1,9}$/.test(v) || Number(v) < 1) throw new Error(`${variable}="${v}" is not a whole number of megabytes (1 or more)`);
  return Number(v) * MB;
}

let cached: PhdConfig | null = null;

export function loadConfig(): PhdConfig {
  if (cached) return cached;
  const hosted = runtimeMode() === "hosted";
  const gcp = env("PHD_GCP_PROJECT") || env("GOOGLE_CLOUD_PROJECT") || env("GCLOUD_PROJECT");
  const gcsBucket = env("PHD_GCS_BUCKET");
  const s3Bucket = env("PHD_S3_BUCKET");
  /*
    >>> RULE: two bucket names and no stated choice is an operator mistake, and guessing would
    send every new file to one bucket while the old files sit in the other. It throws.
  */
  if (gcsBucket && s3Bucket && !env("PHD_OBJECTS_BACKEND")) {
    throw new Error("both PHD_GCS_BUCKET and PHD_S3_BUCKET are set: say which bucket holds the files with PHD_OBJECTS_BACKEND=gcs or PHD_OBJECTS_BACKEND=s3");
  }
  /*
    >>> RULE: PHD_DISK_DURABLE is `1` or `0` (or unset, which is `0`). Another spelling throws:
    read as "no" it would send a Mac mini looking for a Google bucket, read as "yes" it would let
    a Cloud Run instance keep its only copy of the data in memory.
  */
  const durableSaid = env("PHD_DISK_DURABLE");
  if (durableSaid !== undefined && durableSaid !== "1" && durableSaid !== "0") {
    throw new Error(`PHD_DISK_DURABLE="${durableSaid}" is not 1 or 0: set it to 1 only on a machine whose disk outlives the dashboard (a Mac mini, a server with a real disk)`);
  }
  const durable = diskIsDurable();
  // A bucket name is the tell: with one, files go to that kind of bucket; without, to a local
  // folder — when hosted only if the owner has said this machine's disk outlives the process
  // (an ordinary hosted instance's disk is memory and is gone with the instance).
  const objectBackend = pick("PHD_OBJECTS_BACKEND", OBJECT_BACKENDS, s3Bucket ? "s3" : gcsBucket || (hosted && !durable) ? "gcs" : "fs");
  const dbBackend = pick("PHD_DB_BACKEND", DB_BACKENDS, "firestore");
  const dataDirSaid = env("PHD_DATA_DIR");
  /*
    >>> RULE: a hosted dashboard keeps its ONLY copy of data on local disk in two cases — the
    SQLite database, and the files folder on a durable disk — and both must be told where.
    The hosted default folder is under /tmp, which a Mac empties at every start.
    >>> RULE: hosted + sqlite also needs PHD_DISK_DURABLE=1. On Cloud Run the file would be in
    memory: every project would vanish with the instance, and two instances would each have
    their own. Saying so is one line for the owner of a real machine and a wall for a mistake.
  */
  if (hosted && dbBackend === "sqlite" && !durable) {
    throw new Error("PHD_DB_BACKEND=sqlite keeps the database in a file on this machine. On a hosted dashboard that is only safe when the machine's disk outlives the process: set PHD_DISK_DURABLE=1 (a Mac mini, a server with a real disk) and PHD_DATA_DIR to a folder on that disk. On Cloud Run use firestore");
  }
  if (hosted && !dataDirSaid && (dbBackend === "sqlite" || (objectBackend === "fs" && durable))) {
    throw new Error("PHD_DATA_DIR is not set: a hosted dashboard that keeps its data on this machine must be told which folder to keep it in (the default is under /tmp, which is emptied when the machine restarts)");
  }
  /*
    >>> RULE: hosted + postgres needs neither PHD_DISK_DURABLE nor PHD_DATA_DIR for the database:
    the server keeps the data, wherever it runs. (A files folder on this machine still follows the
    rule above.) The URL is a secret and is not read here; without it the first use fails and
    Settings → Cloud says so.
  */
  const sqliteFile = env("PHD_SQLITE_FILE");
  const pgSchema = dbBackend === "postgres" ? pgSchemaSetting() : undefined;
  const s3Endpoint = env("PHD_S3_ENDPOINT");
  const s3Addressing = env("PHD_S3_ADDRESSING")?.toLowerCase();
  if (s3Addressing !== undefined && s3Addressing !== "path" && s3Addressing !== "virtual") {
    throw new Error(`PHD_S3_ADDRESSING="${s3Addressing}" is not "path" or "virtual"`);
  }
  const slashless = (v: string | undefined) => v?.replace(/^\/+|\/+$/g, "");
  cached = {
    /* >>> WHY `turbopackIgnore` on process.cwd(): this module is reached from the request proxy, and
       an open-ended path join there makes the build trace the WHOLE project into the standalone
       output — the image would ship its own source. The data dir is a runtime location, not a
       file the build needs to find. */
    app: { name: env("PHD_APP_NAME") || "The PhD Engineer", port: Number(process.env.PORT) || 4319 },
    dataDir: dataDirSaid || (hosted ? "/tmp/phd-data" : path.join(/* turbopackIgnore: true */ process.cwd(), "data")),
    db: dbBackend === "sqlite"
      ? { backend: dbBackend, file: sqliteFile }
      : dbBackend === "postgres"
      ? { backend: dbBackend, schema: pgSchema }
      : {
          backend: dbBackend,
          projectId: gcp,
          databaseId: env("PHD_FIRESTORE_DATABASE"),
          prefix: env("PHD_FIRESTORE_PREFIX"),
        },
    objects: objectBackend === "s3"
      ? {
          backend: objectBackend,
          bucket: s3Bucket,
          prefix: slashless(env("PHD_S3_PREFIX")),
          /* >>> WHY the fallbacks: AWS_REGION is what Amazon's own hosts set for a container, so on
             AWS the region usually needs no variable of ours. A named endpoint (Utho, MinIO) has
             no real regions; "us-east-1" is the name such services sign with by default. */
          region: env("PHD_S3_REGION") || env("AWS_REGION") || env("AWS_DEFAULT_REGION") || (s3Endpoint ? "us-east-1" : undefined),
          endpoint: s3Endpoint,
          addressing: s3Addressing,
          dir: env("PHD_OBJECTS_DIR") || "objects",
        }
      : {
          backend: objectBackend,
          bucket: gcsBucket,
          projectId: gcp,
          prefix: slashless(env("PHD_GCS_PREFIX")),
          dir: env("PHD_OBJECTS_DIR") || "objects",
        },
    skills: {
      maxBytes: megabytes(SKILLS_MAX_ENV, SKILL_LIMITS.defaultSkillMb),
      quotaBytes: megabytes(SKILLS_QUOTA_ENV, SKILL_LIMITS.defaultQuotaMb),
    },
  };
  return cached;
}

/**
 * The PostgreSQL schema (`PHD_PG_SCHEMA`, default `phd`), read from the environment at each call.
 * >>> RULE: lower case letters, digits and _ only, starting with a letter, at most 41 characters —
 * the name is written into every statement (store/postgres/pool.ts `schemaName` refuses anything
 * else too). A wrong name throws here, like an unknown backend name, instead of making a new
 * empty schema beside the real one.
 */
export function pgSchemaSetting(): string {
  const v = env("PHD_PG_SCHEMA") ?? "phd";
  if (!/^[a-z][a-z0-9_]{0,40}$/.test(v)) {
    throw new Error(`PHD_PG_SCHEMA="${v.slice(0, 60)}" is not a schema name this dashboard accepts (a lower-case letter, then up to 40 lower-case letters, digits or _)`);
  }
  return v;
}

/** Forget the memoized config so the next loadConfig() re-reads the environment. Tests only. */
export function resetConfigCache(): void {
  cached = null;
}

/** Absolute path under the data dir. Creates the parent folder if missing. */
export function dataPath(...parts: string[]): string {
  const cfg = loadConfig();
  const root = path.isAbsolute(cfg.dataDir) ? cfg.dataDir : path.join(/* turbopackIgnore: true */ process.cwd(), cfg.dataDir);
  const p = path.join(root, ...parts);
  mkdirSync(path.dirname(p), { recursive: true });
  return p;
}

/** The ONLY shape allowed to reach the browser — names of things, never a secret. */
export function publicConfig() {
  const c = loadConfig();
  return {
    app: c.app,
    db: { backend: c.db.backend, emulator: Boolean(process.env.FIRESTORE_EMULATOR_HOST) },
    objects: { backend: c.objects.backend },
  };
}
