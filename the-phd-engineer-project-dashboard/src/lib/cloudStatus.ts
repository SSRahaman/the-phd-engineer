import "server-only";
import { loadConfig, pgSchemaSetting } from "./config";
import path from "node:path";
import fs from "node:fs/promises";
import { authRequired, deployCommand, diskIsDurable, isHosted, publicOrigin, redeployHint } from "./runtime";
import { getDocStore, getObjectStore, getStore, postgresFacts } from "./store";
import { SETTINGS } from "./store/collections";
import { BUCKET_LAYOUT, ensureBucketLayout, foldersThere, openOneOfEach, type BucketFolder } from "./store/bucketLayout";
import { SIGNED_PUT_PREFIX } from "./store/objectKey";
import { DEFAULT_SQLITE_FILE } from "./store/sqlite/db";
import type { ObjectStore } from "./store/types";
import { describeIndex, firestoreIndexes } from "./store/firestore/indexes";
import { collectionPrefix } from "./store/firestore/client";
import { missingRowIndexes } from "./store/firestore/rows";
import { missingFirestoreIndexes } from "./store/firestore/docs";
import { listSessions } from "./claude/sessions";
import { listSessions as listSignInSessions } from "./auth/sessions";
import { isClaimed, listUsers } from "./auth/users";
import { firebaseKeepsPasswords } from "./auth/firebase";
import { firebaseCheck, identityCheck, signInCheck } from "./auth/signInCheck";
import { clientAddress, clientIpHeaderSetting, CLIENT_IP_HEADERS, isLoopback } from "./auth/clientAddress";
import { hostnameOf } from "./auth/policy";
import { housekeepingFault, lastHousekeeping } from "./files";
import { faultLine, fmtRelative, listed, plural } from "./fmt";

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

interface CheckLine {
  id: string;
  label: string;
  /** what was found, in a sentence */
  detail: string;
}
/**
 * One line of the page.
 *
 * >>> RULE: a warning or a failure says what to do, and the compiler asks for it (`fix`). What leaves nobody anything to do is
 * "ok", also when it is not the best there is. The owner asked twice about a warning that meant nothing (#card1917, #card1918).
 * >>> And it says what to do where THIS dashboard runs: a script for Cloud Run never stands on a Mac or a rented server.
 */
export type CloudCheck = CheckLine & ({ state: "ok"; fix?: undefined } | { state: "warn" | "fail"; fix: string });

/** What to do when the question itself failed: most faults of a connection are over in a few minutes. */
export const ASK_AGAIN = "Open this page again in a few minutes.";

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
  /** `missing` is null when the database could not be asked: nobody knows then whether one is. */
  indexes: { declared: string[]; missing: string[] | null };
  checks: CloudCheck[];
}

/**
 * How long one question may take.
 * >>> WHY, beside the limits of the stores: a storage that takes what is sent and never answers held the first write for nine
 * minutes, so the page showed no line, also not the one that names the storage (#card1920). After a question without an answer the
 * others about the same part are not asked, so a part that is silent costs this once.
 */
const LINE_MS = 15_000;

/**
 * How long all questions of a check for the page may take together.
 * >>> RULE: some seconds less than `LIMIT_MS` of components/board/api.ts, or the page shows no line at all. A limit for each question does
 * not see to that: a database that took 2.4 seconds for each call, with nothing broken, needed 31 for the whole list (#card2011). The
 * seconds between are for the way there and back, and for the sign-in of the request, which reads the database twice before the check begins.
 * >>> A check with repair has no such end. Whoever starts one waits for longer: LONG_MS there, the deploy script, `phdctl check`.
 */
export const CHECK_MS = 22_000;
/** With less than this left no question is put: a part that is well may take as long. */
const LEAST_MS = 1_000;

interface Timed<T> { ms: number; value?: T; error?: string; /** There was no answer in time. */ late?: true }
const timed = async <T>(fn: () => Promise<T>, limit = LINE_MS): Promise<Timed<T>> => {
  const t0 = Date.now();
  let clock: ReturnType<typeof setTimeout> | undefined, late: true | undefined;
  const silence = new Promise<never>((_, no) => { clock = setTimeout(() => { late = true; no(new Error(`no answer within ${limit / 1000} seconds.`)); }, limit); });
  // The value is awaited FIRST: inside one object literal `ms` would be computed before the call ran.
  try { const value = await Promise.race([fn(), silence]); return { ms: Date.now() - t0, value }; }
  catch (e) { return { ms: Date.now() - t0, error: faultLine(e), late }; }
  finally { clearTimeout(clock); }
};

/** Puts a question for the line with this label. Null: the time of the whole check was over before the answer came, so nobody knows. */
type Ask = <T>(label: string, fn: () => Promise<T>, limit?: number) => Promise<Timed<T> | null>;
/** For a question that is put by itself. */
const alone: Ask = (_label, fn, limit) => timed(fn, limit);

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
 * by the owner (deploy/CLOUDS.md). So the line promises the direct way only where the deploy script made the rule.
 * >>> A Google bucket used from a Mac or a rented server: only a service account's key file can sign there. Without one the
 * slow way is the normal one and nobody has anything to do, so it is no warning. It named the deploy script, which would have
 * made a second dashboard on Cloud Run (#card1918).
 */
export async function signingCheck(
  objects: Pick<ObjectStore, "backend" | "signedPutUrl">,
  emulator = Boolean(process.env.STORAGE_EMULATOR_HOST),
  ask: Ask = alone,
): Promise<CloudCheck | null> {
  const s3 = objects.backend === "s3", id = "signing", label = "Big files";
  if (objects.backend === "fs" || (!s3 && emulator)) return null;
  const deployed = !s3 && Boolean(process.env.K_SERVICE);
  const signed = await ask(label, async () =>
    (await objects.signedPutUrl(`${SIGNED_PUT_PREFIX}selfcheck/probe`, { size: 1, contentType: "application/octet-stream", expiresSec: 60 })) !== null);
  if (!signed) return null;
  if (signed.value) {
    return { id, label, state: "ok", detail: deployed
      ? "The app can sign an upload address, so a big skill file goes straight to the bucket instead of through the app."
      : "The app can sign an upload address. A big skill file goes straight to the bucket when the bucket lets this dashboard's address send to it (its CORS rule), and through the app in parts when it does not." };
  }
  const detail = `The app cannot sign an upload address${signed.error ? ` (${signed.error})` : ""}, so big skill files pass through the app in parts. Everything works; large uploads are slower.`;
  if (!s3 && !deployed) return { id, label, state: "ok", detail };
  return {
    id, label, state: "warn", detail,
    fix: s3
      ? "Give the app the access key of the bucket (AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY): it signs upload addresses with the same key it reads and writes with."
      // One fault at Google is remembered for ten minutes (`signedPutUrl` in store/gcsObjects.ts), and the reason does not tell the two apart.
      : `A short fault at Google looks the same, so open this page again in ten minutes first. If this line is still here: ${redeployHint()} It turns on the IAM Credentials API and lets the service account sign as itself.`,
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
 * >>> "Could not tell" is a warning that says so. It is never shown as "private". The sentence promises only what was asked:
 * the file lies at the top of the bucket, so a rule that opens one folder is not seen.
 */
export async function privacyCheck(objects: Pick<ObjectStore, "put" | "delete" | "publicAccess">, bucket: string, ask: Ask = alone, repair = false): Promise<CloudCheck | null> {
  const label = "File privacy";
  // At the root, like the other probe, and named apart from it: the two must not meet.
  const key = `.selfcheck-open-${crypto.randomUUID().slice(0, 8)}`;
  const asked = await ask(label, async () => {
    await objects.put(key, "ok", "text/plain");
    try { return await objects.publicAccess(key, repair ? LINE_MS : undefined); } finally { await objects.delete(key).catch(() => {}); }
    // More than usual, for the questions of a stranger (`strangerMs`, 5 seconds on the page): what they found open has to come through,
    // also when one of them gets no answer.
    // >>> WHY a check with repair gives them the time of a whole line: it decides whether a deploy ends well, and "could not check" is
    // a warning. A storage that was slow and said twice that it is busy needed 5.3 seconds, and the deploy onto an open bucket went on.
  }, repair ? 2 * LINE_MS : LINE_MS + 5_000);
  if (!asked) return null;
  if (asked.error) {
    return { id: "privacy", label, state: "warn", detail: `Could not check whether the bucket ${bucket} is private: ${asked.error}`, fix: "Check in the storage provider's panel that the bucket's access is Private, then open this page again." };
  }
  const open = asked.value;
  if (!open) return null;
  const can = [open.read && "read a file", open.list && "list the files", open.write && "store files"].filter((x): x is string => Boolean(x));
  return can.length === 0
    ? { id: "privacy", label, state: "ok", detail: `Without the access key nobody can list the bucket ${bucket}, or read or store a file at its top level (asked with no key, as a stranger would). A rule of the storage that opens only one folder is not seen here.` }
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
export async function pgDurableCheck(read: () => Promise<{ walSyncMethod: string }> = postgresFacts, ask: Ask = alone): Promise<CloudCheck | null> {
  const label = "Database durability";
  const facts = await ask(label, read);
  if (!facts) return null;
  if (facts.error) return { id: "db-durable", label, state: "warn", detail: `Could not read the server's settings: ${facts.error}`, fix: ASK_AGAIN };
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
 * On a Mac the data can lie on an external disk (setup.sh --db-disk, --files-disk, --backups-disk), and one that is away is the likely
 * reason. The status names it, and the setup makes the folders and says what belongs to somebody else (#card2005).
 */
const MAC_DISK_FIX = "If it is on an external disk, connect the disk: sudo /opt/phd/bin/phdctl status names one that is missing. If none is missing, run bash deploy/macmini/setup.sh again. It puts the folders right, or says what is wrong with them.";
const onMacKit = () => process.env.PHD_PLATFORM?.trim() === "macmini";
const backupFolderFix = () => onMacKit() ? MAC_DISK_FIX : "Check that PHD_BACKUP_DIR names a folder the dashboard's user can read.";
/** The Mac kit brings the job and its commands. Elsewhere the owner made a job of their own (docs/cloud-contract.md). */
const backupFix = () => onMacKit()
  ? "Read the backup log (sudo /opt/phd/bin/phdctl logs backup) and make one now (sudo /opt/phd/bin/phdctl backup-now)."
  : "Look at the job on this server that makes the copies in the folder of PHD_BACKUP_DIR, and start it once by hand.";

/**
 * "Is the nightly copy of the data being made?" — only where the owner keeps backups on this
 * machine (`PHD_BACKUP_DIR`, set by the Mac mini kit). A database in a file has no cloud provider
 * keeping copies of it, so a backup job that stopped quietly is the one failure that loses data.
 * >>> It reads NAMES only, of the folders and of what lies in the newest one, and counts only finished copies: the job
 * builds each one in `<stamp>.partial` and renames it when every check passed.
 * >>> The setup makes the folder and no copy. Until its first night is over nobody has anything to do, so a new Mac is told so
 * and gets no warning. The same sentence stood there after a month of failed nights (#card1918).
 */
export async function backupCheck(dir: string, now = Date.now(), filesHere = true): Promise<CloudCheck> {
  // >>> WHY the label says it, and no warning does: whether the other server makes backups cannot be seen from here, so a
  //     warning would stand for ever, also for somebody who took care of it. "Nightly backup" alone would promise the database (#card1919).
  const elsewhere = databaseElsewhere();
  if (elsewhere && !filesHere) {
    return { id: "backup", label: "Nightly backup", state: "ok", detail: "There is nothing to copy on this Mac: the database and the files are kept elsewhere. Only backups made there hold them." };
  }
  const label = elsewhere ? "Nightly backup of the files" : "Nightly backup";
  const check = await copiesCheck(dir, now, label);
  return elsewhere ? { ...check, detail: `${check.detail} The database is not in it, because this dashboard uses another one than the Mac's own. Only backups made where that database runs hold it.` } : check;
}

/** Does the app use another PostgreSQL than the Mac's own? deploy/macmini/bin/phd-start.sh says so: it knows the address and compares it. */
const databaseElsewhere = (): boolean => process.env.PHD_DATABASE_ELSEWHERE === "1";

async function copiesCheck(dir: string, now: number, label: string): Promise<CloudCheck> {
  let names: string[];
  try {
    names = (await fs.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "error";
    return { id: "backup", label, state: "warn", detail: code === "ENOENT" ? "The folder with the backups is not there." : `Could not read the backup folder: ${code}.`, fix: backupFolderFix() };
  }
  const copies = names.map((n) => BACKUP_NAME.exec(n)).filter((m): m is RegExpExecArray => Boolean(m));
  const times = copies.map((m) => Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).filter((t) => Number.isFinite(t));
  if (!times.length) {
    return now - (await fs.stat(dir)).birthtimeMs <= BACKUP_STALE_MS
      ? { id: "backup", label, state: "ok", detail: "The first backup is made in the coming night." }
      : { id: "backup", label, state: "warn", detail: "No backup has ever been finished, although the first night is over.", fix: backupFix() };
  }
  const newest = Math.max(...times);
  const hours = Math.max(0, Math.round((now - newest) / 3600_000));
  if (now - newest > BACKUP_STALE_MS) {
    return { id: "backup", label, state: "warn", detail: `The newest backup is ${hours} hours old: the nightly copy has stopped being made.`, fix: backupFix() };
  }
  const age = `The newest backup is ${hours === 0 ? "less than an hour" : hours === 1 ? "1 hour" : `${hours} hours`} old`;
  // A copy from the time of a database elsewhere, on a Mac that uses its own again. The night mends it, so it is said and no warning.
  const holds = await fs.readdir(path.join(dir, copies.map((m) => m[0]).sort().at(-1)!)).catch(() => [] as string[]);
  if (!databaseElsewhere() && holds.includes("SHA256SUMS") && !holds.includes("phd.dump") && !holds.includes("phd-store.sqlite")) {
    return { id: "backup", label, state: "ok", detail: `${age} and holds the files only, because the dashboard used a database elsewhere then. The first one with the database is made in the coming night.` };
  }
  return { id: "backup", label, state: "ok", detail: `${age} (${times.length} kept).` };
}

/** Two nights and two hours: one night may fail, and the next one tries again. */
export const CLEANUP_STALE_MS = 50 * 3600_000;
const RESTORED = "restored";   // of backup/target.ts, which brings every database driver along
const SCHEDULED = "housekeeping-scheduled";
/** Of two stored times the later one. "" is no time. */
const later = (a: string, b: string) => (a > b ? a : b);

/**
 * The daily call was set up a moment ago (the last step of deploy.sh), so the next run is in the coming night.
 * >>> WHY a note, and no first run at once: a deploy can point at the wrong database, or at files that were just moved. What the
 * clean-up finds unused there it deletes for good, and until the night somebody can still see it (#card1921).
 * >>> RULE: a note without a run after it stays as it is. A new time with each deploy would say "in the coming night" for ever
 * where somebody deploys every day and the job never gets through.
 */
export async function noteScheduled(now = Date.now()): Promise<void> {
  const docs = await getDocStore(), at = async (name: string) => (await docs.get<{ at?: string }>(SETTINGS, name))?.at ?? "";
  const [noted, restored, last] = await Promise.all([at(SCHEDULED), at(RESTORED), lastHousekeeping()]);
  if (noted > later(restored, last?.at ?? "")) return;
  await docs.set(SETTINGS, SCHEDULED, { at: new Date(now).toISOString() });
}

/**
 * "Does the daily clean-up still run?" — from what its last run wrote down (`runHousekeeping` in lib/files.ts).
 *
 * >>> WHY: the line looked only whether the scheduler's secret is set. It said "removed once a day" also when no clean-up had run
 * for weeks, for example because the scheduler's job was never made, and what somebody deleted stayed longer than the owner chose (#card1921).
 * >>> Three different things, each with its own way out: nobody starts it, it starts and a part of it fails, and one bad night,
 * which is no warning because the next night mends it.
 * It throws when the database does not answer.
 */
export async function cleanupCheck(now = Date.now()): Promise<CloudCheck> {
  const id = "cron", label = "Daily clean-up";
  if (!process.env.PHD_CRON_SECRET?.trim()) {
    return { id, label, state: "warn", detail: "Old files and expired Bin entries are cleaned up only on days when someone opens Files. The scheduler cannot call it, because the setting PHD_CRON_SECRET is empty.", fix: redeployHint() };
  }
  const docs = await getDocStore(), at = async (name: string) => (await docs.get<{ at?: string }>(SETTINGS, name))?.at ?? "";
  const [last, restored, scheduled] = await Promise.all([lastHousekeeping(), at(RESTORED), at(SCHEDULED)]);
  // A backup brings the last run of the old server along. Here the counting starts with the restore.
  const run = last && last.at > restored ? last : null;
  // Since when should it have run? Without a restore or a deploy: since the workspace is there. The oldest ones have an owner and no claim.
  const since = later(restored, scheduled) || (run ? run.at : (await at("claim")) || (await listUsers())[0]?.createdAt);
  // Set up, and nothing came of it. To set it up once more is no way out then.
  const inVain = scheduled > later(restored, run?.at ?? "") ? scheduled : "";
  const recent = (at: string) => now - Date.parse(at) <= CLEANUP_STALE_MS;
  const what = "Old unused files and expired Bin entries are removed once a day.", ran = run && `Last run: ${fmtRelative(run.at, now)}.`;
  const service = process.env.K_SERVICE, macmini = process.env.PHD_PLATFORM?.trim() === "macmini";
  if (run && recent(run.at)) {
    const fault = housekeepingFault(run), from = fault && later(fault.since, restored);
    if (!from || recent(from)) return { id, label, state: "ok", detail: `${what} ${ran}${fault ? " A part of it failed and is tried again in the next one." : ""}` };
    return {
      id, label, state: "warn", detail: `It runs, but a part of it has not worked for ${plural(Math.floor((now - Date.parse(from)) / 86_400_000), "day")}: ${fault!.error}`,
      fix: `Start with any other line here that is not Working. If there is none, the log has the whole error${service ? `: Cloud Run in the Google Cloud console, service ${service}, Logs` : macmini ? ": sudo /opt/phd/bin/phdctl logs app" : " (the dashboard's own log on the server)"}.`,
    };
  }
  if (!since || recent(since)) return { id, label, state: "ok", detail: run ? `${what} ${ran} The next one is in the coming night.` : `${what} The first run is in the coming night.` };
  const byAnother = `another computer can start it: deploy/README.md, "The daily clean-up without Cloud Scheduler".`;
  return {
    id, label, state: "warn", detail: `${run ? `It has stopped. ${ran}` : "It has never run, although the first nights are over."}${inVain && ` Its daily start was set up ${fmtRelative(inVain, now)}, and no run followed.`} Old unused files and expired Bin entries stay until it runs${run ? " again" : ""}.`,
    fix: service && inVain ? `Open Cloud Scheduler in the Google Cloud console and look at the job ${service}-housekeeping: it says what came of its last call. If it is not there or cannot reach this address, ${byAnother}`
      : service ? `${redeployHint()} It sets up the job ${service}-housekeeping in Cloud Scheduler, which starts it every night. If it says that it could not, ${byAnother}`
      : macmini ? "Start it by hand on the Mac: sudo /opt/phd/bin/phd-cron.sh housekeeping. It says what is wrong. When it works, only its nightly start is missing: run bash deploy/macmini/setup.sh again from your clone."
      : "Start it by hand on the server, with the line that deploy/CLOUDS.md gives for the daily clean-up, then open this page again: this line says what failed. When nothing did, only its daily start is missing: add the line to the server's timetable (sudo crontab -e).",
  };
}

/**
 * Did the request come through a proxy? By its own marks, or because somebody asked for a name that is not this machine.
 *
 * >>> WHY not by `x-forwarded-host` alone: Next adds it, and `x-forwarded-for`, to every request that has none
 * (next/dist/server/base-server.js). `phdctl check` asks on the Mac itself, and a healthy Mac was told each time that its
 * visitors share one address (#card1918).
 * >>> WHY the page that asked counts too: a proxy may pass its own name on (nginx sends `Host: 127.0.0.1` unless it is told
 * otherwise). The browser still says in `Referer` which address it has open.
 */
function throughProxy(h: Headers): boolean {
  const elsewhere = (host: string | null | undefined): boolean => {
    const name = host ? hostnameOf(host.split(",")[0]) : null;
    return name !== null && !/(^|\.)localhost$/.test(name) && !isLoopback(name);
  };
  return Boolean(h.get("cf-ray") || h.get("via")) || elsewhere(h.get("x-forwarded-host") ?? h.get("host")) || elsewhere(h.get("referer")?.split("/")[2]);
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
  if ((!ip || isLoopback(ip)) && throughProxy(req.headers)) {
    return {
      id: "client-ip", label, state: "warn",
      detail: "This request came through a proxy, but it counted as this machine's own address. Every visitor would share one address, so the sign-in limits would lock everyone out together.",
      fix: "Set PHD_CLIENT_IP_HEADER to the header your proxy sets with the visitor's address: cf-connecting-ip for Cloudflare Tunnel, x-real-ip for Caddy with header_up X-Real-IP {remote_host}.",
    };
  }
  const from = via === "header" ? `from the ${setting.header} header, set by the proxy on this machine` : via === "forwarded-for" ? "from the last X-Forwarded-For entry" : "no address was given";
  return { id: "client-ip", label, state: "ok", detail: ip ? `This request counted as ${ip} (${from}).` : `This request carried no address (${from}).` };
}

/**
 * What the file storage is asked, for the lines about it.
 * >>> WHY all that follows the first question is asked at once: a list that never comes held up the question whether everybody on the
 * internet can read the files, and nothing else on the page would say so (#card2011).
 */
async function askStorage(objects: ObjectStore, bucket: string, ask: Ask, repair = false) {
  // At the root, outside every folder in BUCKET_LAYOUT: a probe left behind by a crash must not
  // show up as a stray file in a feature's folder (the Files view lists `rich/`, for one).
  // >>> WHY no two checks share a name, here and in `privacyCheck`: when the page opens in two windows, both ask at the same moment. Named
  // by the time, one deleted the file that the other was about to read: "did not read back", or an open bucket that read as private.
  // The name is short, because a storage that refuses repeats it in its sentence.
  const probeKey = `.selfcheck-${crypto.randomUUID().slice(0, 8)}`;
  const obj = await timed(async () => {
    await objects.put(probeKey, "ok", "text/plain");
    const back = (await objects.get(probeKey))?.toString("utf8");
    await objects.delete(probeKey);
    return back === "ok";
  });
  if (obj.error) return { obj };
  const old = objects.backend === "fs" ? await ask("File storage (older files)", () => openOneOfEach(objects)) : null;
  const [layout, signing, privacy] = await Promise.all([
    // Making the folders is work, and whoever asks for it waits for longer (LONG_MS, the deploy script).
    objects.backend === "fs" ? null : ask("Bucket folders", async () => repair ? ensureBucketLayout(objects) : { created: [], present: await foldersThere(objects) }, repair ? 4 * LINE_MS : LINE_MS),
    signingCheck(objects, undefined, ask),
    // Only where no setting guarantees it (see privacyCheck): one more small file, asked for with no key.
    objects.backend === "s3" && obj.value ? privacyCheck(objects, bucket, ask, repair) : null,
  ]);
  return { obj, old, layout, signing, privacy };
}

/** `scheduled`: a deploy has just set up the daily call of the clean-up (`noteScheduled`). */
export async function cloudStatus(opts: { repair?: boolean; req?: Request; scheduled?: boolean } = {}): Promise<CloudStatus> {
  const cfg = loadConfig();
  const hosted = isHosted();
  const firestore = cfg.db.backend === "firestore";
  const sqlite = cfg.db.backend === "sqlite";
  const postgres = cfg.db.backend === "postgres";
  const pgSchema = postgres ? pgSchemaSetting() : null;
  const macmini = onMacKit();
  // The file's name only: where the data folder is on the server is not the browser's business.
  const sqliteName = sqlite ? (cfg.db.file === ":memory:" ? ":memory:" : path.basename(cfg.db.file || DEFAULT_SQLITE_FILE)) : null;
  const durable = diskIsDurable();
  const REDEPLOY = redeployHint();
  const LOCAL_DISK_FIX = macmini ? `${MAC_DISK_FIX} Look also whether the disk is full.`
    : "Check that the data folder (PHD_DATA_DIR) exists, that the user the dashboard runs as may read and write everything in it, and that the disk is not full.";
  // >>> No Google deploy hint for PostgreSQL: the server is the owner's, wherever it runs.
  const PG_FIX = "Check that the PostgreSQL server is running and that PHD_DATABASE_URL points at it."
    + (databaseElsewhere() ? " It is not on this Mac: look where it runs, and whether it lets this Mac in." : macmini ? " On the Mac mini: sudo /opt/phd/bin/phdctl status, then sudo /opt/phd/bin/phdctl logs postgres." : "");
  // Only the deploy script makes an index. Away from Cloud Run its step `provision` does, and starts no service (deploy/CLOUDS.md, 2).
  // Database and prefix always stand in it: what is left out is taken from the Cloud Run service of this project, when there is one too.
  const provision = `PHD_FIRESTORE_PREFIX=${collectionPrefix()} ./deploy/deploy.sh provision --project ${cfg.db.projectId ?? "YOUR_PROJECT"} --region YOUR_REGION --database "${cfg.db.databaseId || "(default)"}"`;
  const INDEX_FIX = process.env.K_SERVICE ? REDEPLOY : `On a computer with the gcloud command, run ${provision}. It is safe to repeat and creates only what is missing.`;
  const checks: CloudCheck[] = [];
  const add = (c: CloudCheck) => { checks.push(c); };
  const end = opts.repair ? Infinity : Date.now() + CHECK_MS;
  const unasked: string[] = [];
  const ask: Ask = async (label, fn, limit = LINE_MS) => {
    const left = end - Date.now();
    const r = left < LEAST_MS ? null : await timed(fn, Math.min(limit, left));
    // >>> RULE: silence says that a part is broken only after its usual time. Cut short by the end of the check, it can be one that is slow and well.
    if (r && !(r.late && left < limit)) return r;
    unasked.push(label);
    return null;
  };

  // >>> WHY the storage is asked while the database is: with the server's way out cut, both are silent, and one wait after the other
  // is as long as the page waits (#card2011). Its lines have their place further down.
  const objects = getObjectStore();
  const storage = askStorage(objects, cfg.objects.bucket ?? "", ask, opts.repair);

  /* ── database ─────────────────────────────────────────────────────────────────────── */
  const ping = await timed(async () => (await getStore()).ping());
  // >>> RULE: a line that reads the database is asked only while the database answers. Each would wait as long again, and the page would
  // get none of them (#card1920). The first line says what to do.
  let answers = !ping.error;
  const fromDatabase: Ask = async (label, fn, limit) => { const r = await ask(label, fn, limit); if (r?.late) answers = false; return r; };
  add(ping.error
    ? { id: "db", label: "Database", state: "fail", detail: `Could not reach ${firestore ? "Firestore" : sqlite ? `the SQLite file ${sqliteName}` : postgres ? "PostgreSQL" : "the database"}: ${ping.error}`, fix: firestore ? "Check that the Firestore database exists and the service account has the Cloud Datastore User role. " + REDEPLOY : sqlite ? LOCAL_DISK_FIX : postgres ? PG_FIX : ASK_AGAIN }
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

  if (answers) {
    // >>> WHY what was there before is read first: every check writes this one document. When two run at the same moment (the page
    // in two windows, or while a deploy ends) one reads back what the other wrote, and that proves a write as well as its own
    // does. Only the old mark means that nothing was written. It said "Failing" (#card1918).
    const mark = async () => (await (await getDocStore()).get<{ by?: string }>(SETTINGS, "selfcheck"))?.by;
    const rt = await fromDatabase("Database write", async () => {
      const before = await mark().catch(() => undefined);
      await (await getDocStore()).set(SETTINGS, "selfcheck", { at: new Date().toISOString(), by: crypto.randomUUID() });
      return (await mark()) !== before;
    });
    if (rt) add(rt.error || !rt.value
      ? { id: "db-write", label: "Database write", state: "fail", detail: rt.error ? `Could not write a document: ${rt.error}` : "A document was written but did not read back.", fix: sqlite ? LOCAL_DISK_FIX : postgres ? "The database user needs to own the schema, or at least to write to its tables. " + PG_FIX : "The service account needs the Cloud Datastore User role on this project." }
      : { id: "db-write", label: "Database write", state: "ok", detail: `Wrote and read back a document in ${rt.ms} ms.` });
    // On the Mac mini the server runs on this Mac: a commit must reach the disk, not its cache. A database elsewhere has a disk of its own.
    if (answers && postgres && macmini && !databaseElsewhere()) {
      const durability = await pgDurableCheck(postgresFacts, fromDatabase);
      if (durability) add(durability);
    }
  }

  /* ── indexes ──────────────────────────────────────────────────────────────────────── */
  // Composite indexes are a Firestore matter: a SQL database declares none and misses none.
  const declared = sqlite || postgres ? { indexes: [] as ReturnType<typeof firestoreIndexes>["indexes"] } : firestoreIndexes(collectionPrefix());
  let missing: string[] | null = declared.indexes.length ? null : [];
  if (firestore && answers) {
    // Run each query that needs a composite index once; the adapters record the ones Firestore refuses, and those since now count.
    // All at once: one after the other they took a slow database half of the time that the page waits.
    const began = performance.now();
    const probe = await fromDatabase("Indexes", async () => {
      const store = await getStore();
      await Promise.all([
        store.listLog("selfcheck-no-such-project", 1),
        listSessions({ projectId: "selfcheck", limit: 1 }),
        listSessions({ deviceId: "selfcheck", limit: 1 }),
        listSessions({ projectId: "selfcheck", deviceId: "selfcheck", limit: 1 }),
        // Access → Browser sessions: a person's live sign-in sessions, latest expiry first
        listSignInSessions("selfcheck", 1),
      ]);
    });
    const refused = [
      ...missingRowIndexes(began).map((m) => `${collectionPrefix()}_${m.table} (${m.fields.join(", ")})`),
      ...missingFirestoreIndexes(began).map((m) => `${m.collectionGroup} (${m.fields.map(([f, d]) => `${f} ${d}`).join(", ")})`),
    ];
    // What was refused before the questions broke off is known. That nothing was refused is known only when all were answered.
    if (refused.length || (probe && !probe.error)) missing = refused;
    if (probe) add(probe.error
      ? { id: "indexes", label: "Indexes", state: "warn", detail: `Could not check the indexes: ${probe.error}`, fix: ASK_AGAIN }
      : refused.length
        ? { id: "indexes", label: "Indexes", state: "warn", detail: `${refused.length} of ${declared.indexes.length} composite indexes are missing or still building. The app works without them, but those lists are slower and read more documents.`, fix: "A new index takes a few minutes to build. If this persists: " + INDEX_FIX }
        : { id: "indexes", label: "Indexes", state: "ok", detail: `All ${declared.indexes.length} composite indexes answer.` });
  }

  /* ── bucket ───────────────────────────────────────────────────────────────────────── */
  const { obj, old, layout, signing, privacy } = await storage;
  const gcs = objects.backend === "gcs";
  // Google Cloud Storage or an S3 bucket: anything but the folder on this machine's own disk.
  const bucketed = objects.backend !== "fs";
  const S3_FIX = "Check the bucket's name and region (PHD_S3_BUCKET, PHD_S3_REGION, and PHD_S3_ENDPOINT for a service other than Amazon), and that the access key may read, write, delete and list in it. deploy/CLOUDS.md lists the permissions.";
  const STORAGE_FIX = gcs ? "Check that the bucket exists and the service account has the Storage Object Admin role on it. " + REDEPLOY : bucketed ? S3_FIX : LOCAL_DISK_FIX;
  add(obj.error || !obj.value
    ? { id: "bucket", label: "File storage", state: "fail", detail: obj.error ? `Could not write to ${bucketed ? `the bucket ${cfg.objects.bucket ?? ""}` : "the files folder"}: ${obj.error}` : "A file was written but did not read back.", fix: STORAGE_FIX }
    : old?.error
      ? { id: "bucket", label: "File storage", state: "fail", detail: `A new file was stored, but one that was there before could not be opened: ${old.error}`, fix: LOCAL_DISK_FIX }
    : gcs
      ? { id: "bucket", label: "File storage", state: "ok", detail: `Wrote, read and deleted a file in gs://${cfg.objects.bucket} in ${obj.ms} ms.` }
      : bucketed
      ? { id: "bucket", label: "File storage", state: "ok", detail: `Wrote, read and deleted a file in the S3 bucket ${cfg.objects.bucket}${cfg.objects.endpoint ? ` at ${cfg.objects.endpoint}` : ` in ${cfg.objects.region}`} in ${obj.ms} ms.` }
      // A folder on this machine: a failure only where the disk is gone with the instance.
      : hosted && !durable
        ? { id: "bucket", label: "File storage", state: "fail", detail: "Files are stored on the container's own disk, which is erased whenever an instance stops.", fix: "Set PHD_GCS_BUCKET (Google Cloud Storage) or PHD_S3_BUCKET (Amazon S3, Utho and other services that speak its protocol). On a machine of your own whose disk outlives the dashboard, set PHD_DISK_DURABLE=1 instead." }
        : { id: "bucket", label: "File storage", state: "ok", detail: hosted ? "Files are stored in a folder on this machine's disk (PHD_DISK_DURABLE=1 says the disk outlives the dashboard)." : "Files are stored in a folder on this machine." });

  let folders: CloudStatus["bucket"]["folders"] = BUCKET_LAYOUT.map((f) => ({ ...f, present: bucketed ? null : true }));
  if (layout?.value) {
    const { created, present } = layout.value, there = new Set([...present, ...created]);
    folders = BUCKET_LAYOUT.map((f) => ({ ...f, present: there.has(f.prefix) }));
    const all = folders.filter((f) => f.present || !f.emptied).length;
    // >>> RULE: a folder that is not there yet is no warning. It comes with its first file, so nobody has anything to do (#card1917).
    add({
      id: "folders", label: "Bucket folders", state: "ok",
      detail: there.size < all ? `${there.size} of ${all} folders are in place. A folder appears by itself with its first file.`
        : created.length ? `Created ${plural(created.length, "folder")}; all ${all} are in place.` : `All ${all} folders are in place.`,
    });
  } else if (layout) {
    add({ id: "folders", label: "Bucket folders", state: "warn", detail: `Could not check the folders: ${layout.error}`, fix: `${ASK_AGAIN} If this persists: ${STORAGE_FIX}` });
  }
  if (signing) add(signing);
  if (privacy) add(privacy);

  /* ── configuration that only matters once other people can reach the app ──────────── */
  if (hosted) {
    add(process.env.PHD_SECRET?.trim()
      ? { id: "secret", label: "Encryption secret", state: "ok", detail: "PHD_SECRET is set." }
      : { id: "secret", label: "Encryption secret", state: "fail", detail: "Sign-ins and saved Git accounts cannot be protected, because the setting PHD_SECRET is empty.", fix: REDEPLOY });
    const fixed = (process.env.PHD_PUBLIC_URL || "").trim().replace(/\/+$/, "");
    // Sign-in, invitations and the way to the sign-in page put their own path behind it. Without `https://`, or with more than the
    // name, nobody who is not signed in gets a page. `deploy.sh --url` takes the same (URL_RE there).
    const usable = URL.canParse(fixed) && /^https?:$/.test(new URL(fixed).protocol) && new URL(fixed).href === `${new URL(fixed).origin}/`;
    const setAddress = process.env.K_SERVICE ? `Run ${deployCommand()} --url https://your.domain with the address that people use. It has https:// in front and nothing after the name.`
      : `Set PHD_PUBLIC_URL to the address people use, with https:// in front and nothing after the name. ${REDEPLOY}`;
    add(!fixed
      ? { id: "url", label: "Public address", state: "warn", detail: "Links for sign-in and invitations use the address at which somebody opened the page, which can be the wrong one. The setting PHD_PUBLIC_URL is empty.", fix: setAddress }
      : usable
        ? { id: "url", label: "Public address", state: "ok", detail: fixed }
        : { id: "url", label: "Public address", state: "fail", detail: `People who are not signed in get an error page. The setting PHD_PUBLIC_URL is "${fixed}", which is not the address alone.`, fix: setAddress });
    if (answers) {
      // The deploy's note belongs to this line: when the database does not take it, the line is there all the same.
      const c = await fromDatabase("Daily clean-up", async () => { if (opts.scheduled) await noteScheduled().catch(() => {}); return cleanupCheck(); });
      if (c) add(c.value ?? { id: "cron", label: "Daily clean-up", state: "warn", detail: `Could not read when it last ran: ${c.error}`, fix: ASK_AGAIN });
    }
    if (opts.req) add(clientIpCheck(opts.req));
  }
  const backupDir = process.env.PHD_BACKUP_DIR?.trim();
  if (backupDir) {
    // The folder can be on a disk of the network, which hangs when the other computer is gone.
    const copies = await ask("Nightly backup", () => backupCheck(backupDir, Date.now(), cfg.objects.backend === "fs"));
    if (copies) add(copies.value ?? { id: "backup", label: "Nightly backup", state: "warn", detail: `Could not read the backup folder: ${copies.error}`, fix: backupFolderFix() });
  }
  const signIn = authRequired(), noWayIn = signIn && identityCheck();
  if (signIn && answers) {
    // >>> "Could not ask" is never "nobody": while the database was away, the owner of a running workspace read that it has none (#card1918).
    const owner = await fromDatabase("Owner", isClaimed), claimed = owner?.value;
    const code = process.env.K_SERVICE ? "the setup code the deploy script printed" : macmini ? "the setup code that this shows on the Mac: sudo /opt/phd/bin/phdctl setup-code" : "the setup code you set as PHD_SETUP_CODE";
    if (owner) add(claimed
      ? { id: "owner", label: "Owner", state: "ok", detail: "The workspace has an owner." }
      : claimed === undefined
        ? { id: "owner", label: "Owner", state: "warn", detail: "Could not read whether the workspace has an owner.", fix: ASK_AGAIN }
        : { id: "owner", label: "Owner", state: "warn", detail: "Nobody has claimed this workspace yet.", fix: `Open ${publicOrigin(opts.req)}/setup and enter ${code}.` });
  }
  if (noWayIn) add(noWayIn);
  else if (signIn && answers) {
    const ways = await fromDatabase("Sign-in", signInCheck);
    if (ways) add(ways.value ?? { id: "providers", label: "Sign-in", state: "warn", detail: `The sign-in settings could not be read: ${ways.error}`, fix: ASK_AGAIN });
  }
  if (signIn && !noWayIn && firebaseKeepsPasswords()) {
    // Firebase keeps the passwords (PHD_IDENTITY=firebase): does it answer, and may this address receive Google sign-ins?
    let host: string | null = null;
    try { host = new URL(publicOrigin(opts.req)).hostname; } catch { host = null; }
    const fb = await ask("Passwords (Firebase)", () => firebaseCheck(host));
    if (fb?.error) add({ id: "firebase", label: "Passwords (Firebase)", state: "fail", detail: `The Firebase settings could not be read: ${fb.error}`, fix: ASK_AGAIN });
    else if (fb?.value) add(fb.value);
  }

  // >>> RULE: what the end of the check left out is named. Without this line the list looks complete, with nothing wrong in it
  // (#card2011). What is not asked because a part is silent is not named: the line of that part says what to do.
  // The button is on the page for every kind of server, and its check has no end (CHECK_MS).
  if (unasked.length) {
    add({
      id: "unasked", label: "Not checked", state: "warn",
      detail: `This list is not complete. The answers took so long that there was no time left for ${listed(unasked)}.`,
      fix: "Start with any other line here that is not Working. If there is none, press Create folders further down. It waits longer for the answers. It also makes the folders that the storage does not have yet.",
    });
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
