import "server-only";
import { loadConfig, pgSchemaSetting } from "./config";
import path from "node:path";
import fs from "node:fs/promises";
import { authRequired, diskIsDurable, isHosted, publicOrigin, redeployHint } from "./runtime";
import { getDocStore, getObjectStore, getStore, postgresFacts } from "./store";
import { SETTINGS } from "./store/collections";
import { BUCKET_LAYOUT, ensureBucketLayout, foldersThere, type BucketFolder } from "./store/bucketLayout";
import { SIGNED_PUT_PREFIX } from "./store/objectKey";
import { DEFAULT_SQLITE_FILE } from "./store/sqlite/db";
import type { ObjectStore } from "./store/types";
import { describeIndex, firestoreIndexes } from "./store/firestore/indexes";
import { collectionPrefix } from "./store/firestore/client";
import { clearMissingRowIndexes, missingRowIndexes } from "./store/firestore/rows";
import { clearMissingFirestoreIndexes, missingFirestoreIndexes } from "./store/firestore/docs";
import { listSessions } from "./claude/sessions";
import { listSessions as listSignInSessions } from "./auth/sessions";
import { isClaimed } from "./auth/users";
import { firebaseCheck, signInCheck } from "./auth/signInCheck";
import { clientAddress, clientIpHeaderSetting, CLIENT_IP_HEADERS, isLoopback } from "./auth/clientAddress";
import { plural } from "./fmt";

/**
 * "Is this deployment wired up?" — answered by DOING each thing, not by reading configuration.
 *
 * Used three ways:
 *   · the deploy script calls it as its last step (`POST /api/cron/setup`), so a deploy that
 *     cannot reach its database or write to its bucket fails in the terminal, not at 2 a.m.;
 *   · Settings → Cloud shows it (`GET /api/cloud/status`) and can repair what the app is allowed
 *     to repair (`POST /api/cloud/setup`);
 *   · it is what creates the bucket's folders, on the first run and after a new one is added.
 *
 * >>> WHAT THE APP CAN AND CANNOT FIX. It can create its folders in the bucket (it has write
 * access to objects). It cannot create an index, a TTL policy or a bucket: those need admin
 * rights the running service is deliberately not given. For those it says exactly what is
 * missing and the command that creates it.
 *
 * >>> A dashboard on a machine of the owner's own (SQLite or PostgreSQL, files in a folder; ADR-018)
 * is a healthy deployment, and this must say so: no "run deploy.sh", no Firestore index list, and
 * a files folder on a durable disk is not a failure.
 *
 * >>> RESTRICTION: nothing here returns a secret, a key or a token — only whether one is set.
 */

export type CheckState = "ok" | "warn" | "fail";
export interface CloudCheck {
  id: string;
  label: string;
  state: CheckState;
  /** what was found, in a sentence */
  detail: string;
  /** what to do about it (only when it is not ok) */
  fix?: string;
}

export interface CloudStatus {
  ok: boolean;
  at: string;
  mode: "local" | "hosted";
  /**
   * `file` is the SQLite file's NAME (never its folder); `schema` the PostgreSQL schema; each null
   * for every other database. The PostgreSQL address is never here: it may hold a password.
   */
  database: { backend: string; project: string | null; databaseId: string; prefix: string; emulator: boolean; file: string | null; schema: string | null };
  /** `present` is null when the bucket could not be asked: nobody knows then what is in it. */
  bucket: { backend: string; name: string | null; prefix: string | null; folders: (BucketFolder & { present: boolean | null })[] };
  indexes: { declared: string[]; missing: string[] };
  checks: CloudCheck[];
}

const timed = async <T>(fn: () => Promise<T>): Promise<{ ms: number; value?: T; error?: string }> => {
  const t0 = Date.now();
  // The value is awaited FIRST: inside one object literal `ms` would be computed before the call ran.
  try { const value = await fn(); return { ms: Date.now() - t0, value }; }
  catch (e) { return { ms: Date.now() - t0, error: e instanceof Error ? e.message.split("\n")[0].slice(0, 300) : String(e) }; }
};

/**
 * Can a big skill file go straight to the bucket? Answered by signing one address, the way an
 * upload does. Null where the question does not arise: files kept on disk, or an emulator (which
 * never signs).
 *
 * >>> WHY a check of its own: signing needs two things outside the app (the IAM Credentials API,
 * and the service account's right to sign as itself — deploy/deploy.sh sets up both), and when
 * either is missing nothing fails: uploads quietly pass through the app in parts. Without this
 * line an owner would never learn that big uploads are on the slow path.
 * >>> RULE: a warning, never a failure. The app works without signing, so a deploy must not stop
 * for it, and `ok` stays true.
 * >>> RESTRICTION: the signed address is thrown away here and never put in the answer — it would
 * let whoever reads the status send one byte to the staging folder for a minute. Nothing is
 * written to the bucket: an address is made, not used.
 * What this cannot see is the bucket's own rule that lets a browser send to it (CORS): the
 * service is deliberately not allowed to read bucket settings. The deploy script sets that rule
 * and reads it back.
 * An S3 bucket (Amazon, Utho, MinIO) signs with the very access key it reads and writes with,
 * so there the answer is "ok" whenever the bucket check before it passed; its CORS rule is set
 * by the owner (deploy/CLOUDS.md).
 */
export async function signingCheck(
  objects: Pick<ObjectStore, "backend" | "signedPutUrl">,
  emulator = Boolean(process.env.STORAGE_EMULATOR_HOST),
): Promise<CloudCheck | null> {
  const s3 = objects.backend === "s3";
  if (objects.backend === "fs" || (!s3 && emulator)) return null;
  const signed = await timed(async () =>
    (await objects.signedPutUrl(`${SIGNED_PUT_PREFIX}selfcheck/probe`, { size: 1, contentType: "application/octet-stream", expiresSec: 60 })) !== null);
  return signed.value
    ? { id: "signing", label: "Big files", state: "ok", detail: "The app can sign an upload address, so a big skill file goes straight to the bucket instead of through the app." }
    : {
        id: "signing", label: "Big files", state: "warn",
        detail: `The app cannot sign an upload address${signed.error ? ` (${signed.error})` : ""}, so big skill files pass through the app in parts. Everything works; large uploads are slower.`,
        fix: s3
          ? "Give the app the access key of the bucket (AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY): it signs upload addresses with the same key it reads and writes with."
          : "Run ./deploy/deploy.sh again — it is safe to repeat and creates only what is missing. It turns on the IAM Credentials API and lets the service account sign as itself; the app tries again within ten minutes.",
      };
}

/**
 * "Can someone without the key reach the files?" — asked of an S3 bucket (Amazon, Utho, MinIO) by
 * writing one small file and then asking for it, for a listing, and to write, with no signature.
 *
 * >>> WHY a FAILURE and not a warning: a bucket its owner's panel made public serves every file of
 * the workspace to anyone who has, or guesses, an address — and the app itself keeps working, so
 * nothing else would ever say so. `ok` turns false, which stops a deploy in the terminal
 * (deploy/deploy.sh's last step) and shows red in Settings → Cloud.
 * >>> Not asked of Cloud Storage (the deploy uses a bucket only when it PREVENTS public access) or
 * of a folder on this machine: `publicAccess` answers null there and no line is shown.
 * >>> "Could not tell" is a warning that says so. It is never shown as "private".
 */
export async function privacyCheck(objects: Pick<ObjectStore, "put" | "delete" | "publicAccess">, bucket: string): Promise<CloudCheck | null> {
  const label = "File privacy";
  // At the root, like the other probe, and named apart from it: the two must not meet.
  const key = `.selfcheck-open-${Date.now().toString(36)}`;
  const asked = await timed(async () => {
    await objects.put(key, "ok", "text/plain");
    try { return await objects.publicAccess(key); } finally { await objects.delete(key).catch(() => {}); }
  });
  if (asked.error) {
    return { id: "privacy", label, state: "warn", detail: `Could not check whether the bucket ${bucket} is private: ${asked.error}`, fix: "Check in the storage provider's panel that the bucket's access is Private, then open this page again." };
  }
  const open = asked.value;
  if (!open) return null;
  const can = [open.read && "read a file", open.list && "list the files", open.write && "store files"].filter((x): x is string => Boolean(x));
  return can.length === 0
    ? { id: "privacy", label, state: "ok", detail: `Without the access key nobody can read, list or store files in the bucket ${bucket} (asked with no key, as a stranger would).` }
    : {
        id: "privacy", label, state: "fail",
        detail: `The bucket ${bucket} is open to everyone on the internet: without any key, anyone can ${can.join(", ")}. The app only shows files to people who signed in; the bucket must refuse everyone else.`,
        fix: "Set the bucket's access to Private in the storage provider's panel (on Utho the bucket's access setting offers Private, Public and Upload), then open this page again. If files were stored while it was open, treat them as seen by others.",
      };
}

/**
 * "Does a commit reach the disk?" — for PostgreSQL on a Mac. macOS's plain fsync leaves the data in
 * the drive's own cache, where a power cut loses it; `wal_sync_method = fsync_writethrough` asks for
 * the real flush (F_FULLFSYNC). deploy/macmini/setup.sh sets it; this notices when it is not.
 * A warning, not a failure: the app works, only a power cut can cost the last commits.
 */
export async function pgDurableCheck(read: () => Promise<{ walSyncMethod: string }> = postgresFacts): Promise<CloudCheck> {
  const label = "Database durability";
  const facts = await timed(read);
  if (facts.error) return { id: "db-durable", label, state: "warn", detail: `Could not read the server's settings: ${facts.error}` };
  const method = facts.value?.walSyncMethod ?? "unknown";
  return method === "fsync_writethrough"
    ? { id: "db-durable", label, state: "ok", detail: "PostgreSQL flushes every commit to the disk itself (wal_sync_method = fsync_writethrough)." }
    : {
        id: "db-durable", label, state: "warn",
        detail: `A power cut can lose the last changes. PostgreSQL's wal_sync_method is ${method}, and on a Mac that can leave them in the drive's cache.`,
        fix: "On the Mac, run bash deploy/macmini/setup.sh again from your clone: it sets wal_sync_method = fsync_writethrough in the cluster's settings and restarts the database.",
      };
}

/** A finished backup folder's name: the time it was started, in UTC (deploy/macmini/bin/phd-store-backup.sh). */
const BACKUP_NAME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
/** After this long without a new copy the nightly backup has missed a night and a half. */
export const BACKUP_STALE_MS = 36 * 3600_000;

/**
 * "Is the nightly copy of the data being made?" — only where the owner keeps backups on this
 * machine (`PHD_BACKUP_DIR`, set by the Mac mini kit). A database in a file has no cloud provider
 * keeping copies of it, so a backup job that stopped quietly is the one failure that loses data.
 * >>> It reads folder NAMES only, never what is in them, and counts only finished copies: the job
 * builds each one in `<stamp>.partial` and renames it when every check passed.
 */
export async function backupCheck(dir: string, now = Date.now()): Promise<CloudCheck> {
  const label = "Nightly backup";
  let names: string[];
  try {
    names = (await fs.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (e) {
    return { id: "backup", label, state: "warn", detail: `Could not read the backup folder: ${(e as NodeJS.ErrnoException).code ?? "error"}.`, fix: "Check that PHD_BACKUP_DIR names a folder the dashboard's user can read." };
  }
  const times = names.map((n) => BACKUP_NAME.exec(n)).filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).filter((t) => Number.isFinite(t));
  if (!times.length) {
    return { id: "backup", label, state: "warn", detail: "No finished backup is in the backup folder yet. The first one is made at night.", fix: "To make one now on a Mac mini: sudo /opt/phd/bin/phdctl backup-now" };
  }
  const newest = Math.max(...times);
  const hours = Math.max(0, Math.round((now - newest) / 3600_000));
  if (now - newest > BACKUP_STALE_MS) {
    return { id: "backup", label, state: "warn", detail: `The newest backup is ${hours} hours old: the nightly copy has stopped being made.`, fix: "On a Mac mini, read the backup log (sudo /opt/phd/bin/phdctl logs backup) and make one now (sudo /opt/phd/bin/phdctl backup-now)." };
  }
  return { id: "backup", label, state: "ok", detail: `The newest backup is ${hours === 0 ? "less than an hour" : hours === 1 ? "1 hour" : `${hours} hours`} old (${times.length} kept).` };
}

/**
 * "Which address did this request count as?" — the sign-in limits count by it, so a dashboard that
 * sees every visitor as one address would lock everyone out together (docs/designs/macmini.md §3).
 * Shown only for a hosted dashboard, and only when it was asked through a request.
 * >>> It reads the request it was asked through, so `phdctl check --public` (which asks through
 * the public address) shows what a real visitor counts as.
 */
export function clientIpCheck(req: Request): CloudCheck {
  const setting = clientIpHeaderSetting();
  const label = "Visitor address";
  if (setting.invalid) {
    return {
      id: "client-ip", label, state: "fail",
      detail: `The app may not see the real address of a visitor, so the limits on sign-in attempts can count wrong. The setting PHD_CLIENT_IP_HEADER names "${setting.invalid}", which is not one of the headers the app may believe.`,
      fix: `Set PHD_CLIENT_IP_HEADER to the header your proxy sets (${[...CLIENT_IP_HEADERS].join(", ")}), or leave it unset.`,
    };
  }
  const { ip, via, peer } = clientAddress(req);
  if (setting.header && !peer) {
    return {
      id: "client-ip", label, state: "warn",
      detail: `The app may not see the real address of a visitor, so the limits on sign-in attempts can count wrong. The setting PHD_CLIENT_IP_HEADER is ${setting.header}, but this server cannot see a request's connection and ignores it.`,
      fix: "Start the server with the body guard: node --require ./server/bodyGuard.cjs server.js (server/README.md).",
    };
  }
  const proxied = Boolean(req.headers.get("cf-ray") || req.headers.get("via") || req.headers.get("x-forwarded-host"));
  if (proxied && (!ip || isLoopback(ip))) {
    return {
      id: "client-ip", label, state: "warn",
      detail: "This request came through a proxy, but it counted as this machine's own address. Every visitor would share one address, so the sign-in limits would lock everyone out together.",
      fix: "Set PHD_CLIENT_IP_HEADER to the header your proxy sets with the visitor's address: cf-connecting-ip for Cloudflare Tunnel, x-real-ip for Caddy with header_up X-Real-IP {remote_host}.",
    };
  }
  const from = via === "header" ? `from the ${setting.header} header, set by the proxy on this machine` : via === "forwarded-for" ? "from the last X-Forwarded-For entry" : "no address was given";
  return { id: "client-ip", label, state: "ok", detail: ip ? `This request counted as ${ip} (${from}).` : `This request carried no address (${from}).` };
}

export async function cloudStatus(opts: { repair?: boolean; req?: Request } = {}): Promise<CloudStatus> {
  const cfg = loadConfig();
  const hosted = isHosted();
  const firestore = cfg.db.backend === "firestore";
  const sqlite = cfg.db.backend === "sqlite";
  const postgres = cfg.db.backend === "postgres";
  const pgSchema = postgres ? pgSchemaSetting() : null;
  const macmini = process.env.PHD_PLATFORM?.trim() === "macmini";
  // The file's name only: where the data folder is on the server is not the browser's business.
  const sqliteName = sqlite ? (cfg.db.file === ":memory:" ? ":memory:" : path.basename(cfg.db.file || DEFAULT_SQLITE_FILE)) : null;
  const durable = diskIsDurable();
  const REDEPLOY = redeployHint();
  const LOCAL_DISK_FIX = "Check that the data folder (PHD_DATA_DIR) exists, that the user the dashboard runs as may write to it, and that the disk is not full.";
  // >>> No Google deploy hint for PostgreSQL: the server is the owner's, wherever it runs.
  const PG_FIX = "Check that the PostgreSQL server is running and that PHD_DATABASE_URL points at it." + (macmini ? " On the Mac mini: sudo /opt/phd/bin/phdctl status, then sudo /opt/phd/bin/phdctl logs postgres." : "");
  const checks: CloudCheck[] = [];
  const add = (c: CloudCheck) => { checks.push(c); };

  /* ── database ─────────────────────────────────────────────────────────────────────── */
  const ping = await timed(async () => (await getStore()).ping());
  add(ping.error
    ? { id: "db", label: "Database", state: "fail", detail: `Could not reach ${firestore ? "Firestore" : sqlite ? `the SQLite file ${sqliteName}` : postgres ? "PostgreSQL" : "the database"}: ${ping.error}`, fix: firestore ? "Check that the Firestore database exists and the service account has the Cloud Datastore User role. " + REDEPLOY : sqlite ? LOCAL_DISK_FIX : postgres ? PG_FIX : undefined }
    : postgres
      ? { id: "db", label: "Database", state: "ok", detail: `PostgreSQL answered in ${ping.ms} ms (schema ${pgSchema}).` }
    : firestore
      ? { id: "db", label: "Database", state: "ok", detail: `Firestore answered in ${ping.ms} ms (project ${cfg.db.projectId ?? "from credentials"}, database ${cfg.db.databaseId || "(default)"}).` }
      : sqlite
        // An in-memory SQLite file keeps nothing either, and is judged exactly as `memory` is.
        ? sqliteName === ":memory:"
          ? { id: "db", label: "Database", state: hosted ? "fail" : "warn", detail: "Running on an in-memory SQLite database: nothing is saved when the process stops.", fix: "Leave PHD_SQLITE_FILE unset to keep the database in a file under PHD_DATA_DIR." }
          : { id: "db", label: "Database", state: "ok", detail: `SQLite answered in ${ping.ms} ms (the file ${sqliteName}, on this machine's disk).` }
        : { id: "db", label: "Database", state: hosted ? "fail" : "warn", detail: "Running on the in-memory database: nothing is saved when the process stops.", fix: "Set PHD_DB_BACKEND=firestore (Google Cloud), or PHD_DB_BACKEND=sqlite or postgres (a machine of your own)." });

  if (!ping.error) {
    const stamp = new Date().toISOString();
    const rt = await timed(async () => {
      const docs = await getDocStore();
      await docs.set(SETTINGS, "selfcheck", { at: stamp });
      return (await docs.get<{ at: string }>(SETTINGS, "selfcheck"))?.at === stamp;
    });
    add(rt.error || !rt.value
      ? { id: "db-write", label: "Database write", state: "fail", detail: rt.error ? `A write was refused: ${rt.error}` : "A document was written but did not read back.", fix: sqlite ? LOCAL_DISK_FIX : postgres ? "The database user needs to own the schema, or at least to write to its tables. " + PG_FIX : "The service account needs the Cloud Datastore User role on this project." }
      : { id: "db-write", label: "Database write", state: "ok", detail: `Wrote and read back a document in ${rt.ms} ms.` });
    // On the Mac mini the server runs on this Mac: a commit must reach the disk, not its cache.
    if (postgres && macmini) add(await pgDurableCheck());
  }

  /* ── indexes ──────────────────────────────────────────────────────────────────────── */
  // Composite indexes are a Firestore matter: a SQL database declares none and misses none.
  const declared = sqlite || postgres ? { indexes: [] as ReturnType<typeof firestoreIndexes>["indexes"] } : firestoreIndexes(collectionPrefix());
  let missing: string[] = [];
  if (firestore && !ping.error) {
    // Run each query that needs a composite index once; the adapters record the ones Firestore refuses.
    clearMissingRowIndexes();
    clearMissingFirestoreIndexes();
    const probe = await timed(async () => {
      const store = await getStore();
      await store.listLog("selfcheck-no-such-project", 1);
      await listSessions({ projectId: "selfcheck", limit: 1 });
      await listSessions({ deviceId: "selfcheck", limit: 1 });
      await listSessions({ projectId: "selfcheck", deviceId: "selfcheck", limit: 1 });
      // Access → Browser sessions: a person's live sign-in sessions, latest expiry first
      await listSignInSessions("selfcheck", 1);
    });
    missing = [
      ...missingRowIndexes().map((m) => `${collectionPrefix()}_${m.table} (${m.fields.join(", ")})`),
      ...missingFirestoreIndexes().map((m) => `${m.collectionGroup} (${m.fields.map(([f, d]) => `${f} ${d}`).join(", ")})`),
    ];
    add(probe.error
      ? { id: "indexes", label: "Indexes", state: "warn", detail: `Could not check the indexes: ${probe.error}` }
      : missing.length
        ? { id: "indexes", label: "Indexes", state: "warn", detail: `${missing.length} of ${declared.indexes.length} composite indexes are missing or still building. The app works without them, but those lists are slower and read more documents.`, fix: "A new index takes a few minutes to build. If this persists: " + REDEPLOY }
        : { id: "indexes", label: "Indexes", state: "ok", detail: `All ${declared.indexes.length} composite indexes answer.` });
  }

  /* ── bucket ───────────────────────────────────────────────────────────────────────── */
  const objects = getObjectStore();
  const gcs = objects.backend === "gcs";
  // Google Cloud Storage or an S3 bucket: anything but the folder on this machine's own disk.
  const bucketed = objects.backend !== "fs";
  const S3_FIX = "Check the bucket's name and region (PHD_S3_BUCKET, PHD_S3_REGION, and PHD_S3_ENDPOINT for a service other than Amazon), and that the access key may read, write, delete and list in it. deploy/CLOUDS.md lists the permissions.";
  const STORAGE_FIX = gcs ? "Check that the bucket exists and the service account has the Storage Object Admin role on it. " + REDEPLOY : bucketed ? S3_FIX : LOCAL_DISK_FIX;
  // At the root, outside every folder in BUCKET_LAYOUT: a probe left behind by a crash must not
  // show up as a stray file in a feature's folder (the Files view lists `rich/`, for one).
  const probeKey = `.selfcheck-${Date.now().toString(36)}`;
  const obj = await timed(async () => {
    await objects.put(probeKey, "ok", "text/plain");
    const back = (await objects.get(probeKey))?.toString("utf8");
    await objects.delete(probeKey);
    return back === "ok";
  });
  add(obj.error || !obj.value
    ? { id: "bucket", label: "File storage", state: "fail", detail: obj.error ? `Could not write to ${bucketed ? `the bucket ${cfg.objects.bucket ?? ""}` : "the files folder"}: ${obj.error}` : "A file was written but did not read back.", fix: STORAGE_FIX }
    : gcs
      ? { id: "bucket", label: "File storage", state: "ok", detail: `Wrote, read and deleted a file in gs://${cfg.objects.bucket} in ${obj.ms} ms.` }
      : bucketed
      ? { id: "bucket", label: "File storage", state: "ok", detail: `Wrote, read and deleted a file in the S3 bucket ${cfg.objects.bucket}${cfg.objects.endpoint ? ` at ${cfg.objects.endpoint}` : ` in ${cfg.objects.region}`} in ${obj.ms} ms.` }
      // A folder on this machine: a failure only where the disk is gone with the instance.
      : hosted && !durable
        ? { id: "bucket", label: "File storage", state: "fail", detail: "Files are stored on the container's own disk, which is erased whenever an instance stops.", fix: "Set PHD_GCS_BUCKET (Google Cloud Storage) or PHD_S3_BUCKET (Amazon S3, Utho and other services that speak its protocol). On a machine of your own whose disk outlives the dashboard, set PHD_DISK_DURABLE=1 instead." }
        : { id: "bucket", label: "File storage", state: "ok", detail: hosted ? "Files are stored in a folder on this machine's disk (PHD_DISK_DURABLE=1 says the disk outlives the dashboard)." : "Files are stored in a folder on this machine." });

  let folders: CloudStatus["bucket"]["folders"] = BUCKET_LAYOUT.map((f) => ({ ...f, present: bucketed ? null : true }));
  if (bucketed && !obj.error) {
    const layout = await timed(async () => opts.repair ? ensureBucketLayout(objects) : { created: [], present: await foldersThere(objects) });
    if (layout.value) {
      const { created, present } = layout.value, there = new Set([...present, ...created]);
      folders = BUCKET_LAYOUT.map((f) => ({ ...f, present: there.has(f.prefix) }));
      const all = folders.filter((f) => f.present || !f.emptied).length;
      // >>> RULE: a folder that is not there yet is no warning. It comes with its first file, so nobody has anything to do (#card1917).
      add({
        id: "folders", label: "Bucket folders", state: "ok",
        detail: there.size < all ? `${there.size} of ${all} folders are in place. A folder appears by itself with its first file.`
          : created.length ? `Created ${plural(created.length, "folder")}; all ${all} are in place.` : `All ${all} folders are in place.`,
      });
    } else {
      add({ id: "folders", label: "Bucket folders", state: "warn", detail: `Could not check the folders: ${layout.error}`, fix: STORAGE_FIX });
    }
  }
  if (!obj.error) {
    const signing = await signingCheck(objects);
    if (signing) add(signing);
    // Only where no setting guarantees it (see privacyCheck): one more small file, asked for with no key.
    if (objects.backend === "s3" && obj.value) {
      const privacy = await privacyCheck(objects, cfg.objects.bucket ?? "");
      if (privacy) add(privacy);
    }
  }

  /* ── configuration that only matters once other people can reach the app ──────────── */
  if (hosted) {
    add(process.env.PHD_SECRET?.trim()
      ? { id: "secret", label: "Encryption secret", state: "ok", detail: "PHD_SECRET is set." }
      : { id: "secret", label: "Encryption secret", state: "fail", detail: "Sign-ins and saved Git accounts cannot be protected, because the setting PHD_SECRET is empty.", fix: REDEPLOY });
    const fixed = (process.env.PHD_PUBLIC_URL || "").trim().replace(/\/+$/, "");
    const seen = opts.req ? publicOrigin(opts.req) : fixed;
    add(!fixed
      ? { id: "url", label: "Public address", state: "warn", detail: "Links for sign-in and invitations use the address at which somebody opened the page, which can be the wrong one. The setting PHD_PUBLIC_URL is empty.", fix: "Set PHD_PUBLIC_URL to the address people use. " + REDEPLOY }
      : { id: "url", label: "Public address", state: "ok", detail: `${fixed}${seen && seen !== fixed ? " (this request arrived on another address, which is fine for a custom domain you have not switched to yet)" : ""}` });
    add(process.env.PHD_CRON_SECRET?.trim()
      ? { id: "cron", label: "Daily clean-up", state: "ok", detail: "The scheduler's secret is set. Old unused files and expired bin entries are removed once a day." }
      : { id: "cron", label: "Daily clean-up", state: "warn", detail: "Old files and expired Bin entries are cleaned up only on days when someone uses the app. The scheduler cannot call it, because the setting PHD_CRON_SECRET is empty.", fix: REDEPLOY });
    if (opts.req) add(clientIpCheck(opts.req));
  }
  const backupDir = process.env.PHD_BACKUP_DIR?.trim();
  if (backupDir) add(await backupCheck(backupDir));
  if (authRequired()) {
    const claimed = await isClaimed().catch(() => false);
    add(claimed
      ? { id: "owner", label: "Owner", state: "ok", detail: "The workspace has an owner." }
      : { id: "owner", label: "Owner", state: "warn", detail: "Nobody has claimed this workspace yet.", fix: `Open ${publicOrigin(opts.req)}/setup and enter the setup code ${process.env.K_SERVICE ? "the deploy script printed" : "you set as PHD_SETUP_CODE"}.` });
    add(await signInCheck().catch((e: unknown) => ({ id: "providers", label: "Sign-in", state: "warn" as const, detail: `The sign-in settings could not be read: ${e instanceof Error ? e.message.split("\n")[0].slice(0, 200) : String(e)}` })));
    // Firebase keeps the passwords (PHD_IDENTITY=firebase): does it answer, and may this address receive Google sign-ins?
    let host: string | null = null;
    try { host = new URL(publicOrigin(opts.req)).hostname; } catch { host = null; }
    const fb = await firebaseCheck(host).catch((e: unknown) => ({ id: "firebase", label: "Passwords (Firebase)", state: "fail" as const, detail: `The Firebase settings could not be read: ${e instanceof Error ? e.message.split("\n")[0].slice(0, 200) : String(e)}` }));
    if (fb) add(fb);
  }

  return {
    ok: !checks.some((c) => c.state === "fail"),
    at: new Date().toISOString(),
    mode: hosted ? "hosted" : "local",
    database: sqlite || postgres
      ? { backend: cfg.db.backend, project: null, databaseId: "", prefix: "", emulator: false, file: sqliteName, schema: pgSchema }
      : { backend: cfg.db.backend, project: cfg.db.projectId ?? null, databaseId: cfg.db.databaseId || "(default)", prefix: collectionPrefix(), emulator: Boolean(process.env.FIRESTORE_EMULATOR_HOST), file: null, schema: null },
    bucket: { backend: objects.backend, name: cfg.objects.bucket ?? null, prefix: cfg.objects.prefix ?? null, folders },
    indexes: { declared: declared.indexes.map(describeIndex), missing },
    checks,
  };
}
