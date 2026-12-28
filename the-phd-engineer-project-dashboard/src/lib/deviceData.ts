import "server-only";
import { getDocStore } from "./store";
import { gitSnapshots, projectFacets, documentationReports } from "./store/collections";
import { isSafeDocKey } from "./store/docs";
import { normalizeRepoUrl, repoSlug, type RepoHost } from "./repoUrl";
import { getDevice, MAX_FOLDER, touchDevice } from "./devices";
import { notYourDevice, speaksFor } from "./claude/sync";
import { versionOnly } from "./projectIndex";
import { appFolder } from "./projectPaths";
import { storable } from "./search/text";
import type { Principal } from "./auth/principal";
import type { Project } from "./store/types";

/**
 * Facts about a project that only the machine holding its code can know.
 *
 * >>> RULE: THE SERVER NEVER READS A PROJECT FOLDER. It runs on Cloud Run; the code is on the
 * user's laptop. Everything here was computed on a device by the `phd` agent (or a Claude Code
 * hook) and PUSHED: the git state of the repo, the Frappe apps of a bench, the Rust workspace.
 * The dashboard only stores and shows it, always with which device said so and when — a number
 * with no source and no age reads as live truth, and this one is a snapshot.
 *
 * >>> WHY per device: the same project is checked out on several machines that genuinely differ
 * (branch, uncommitted work, even the folder path). One shared record would make the last device
 * to push overwrite the others; a document per device keeps each one's truth and lets the UI
 * show "laptop: 2 to push · desktop: clean".
 *
 * >>> RESTRICTION: everything in here comes from a client, so it is clamped (`clip`, list caps)
 * before it is stored. A device token is `write` scope — it must not be able to grow a document
 * past Firestore's 1 MiB limit or plant a 5 MB "branch name".
 */

export interface GitCommit { hash: string; short: string; subject: string; author: string; date: string }

/** One repository as a device saw it. `app` is set when it is an app of a Frappe bench. */
export interface GitRepoState {
  app: string | null;
  /** Where it is ON THAT DEVICE — informational; another device has another path. */
  root: string | null;
  isRepo: boolean;
  /** An app of a bench that is linked to another dashboard. Its commits and changed files are not sent here (#card1715). */
  elsewhere?: true;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  trackedBranch?: string | null;
  upstreamHash?: string | null;
  statusKnown?: boolean;
  fetchFailed?: boolean;
  comparisonKnown?: boolean;
  committedDiff?: { count: number; files: { code: string; path: string }[] } | null;
  host: RepoHost | null;
  /** Browsable URL, rebuilt from host + path so a credential in the remote can never be stored. */
  webUrl: string | null;
  /** The login name this folder asks its Git provider for, or null when it names none. Missing in the report of an older agent. */
  account?: string | null;
  /** Commits not on the remote yet. */
  ahead: number;
  /** Commits to pull — as of the device's last `git fetch`, which `fetchedAt` dates. */
  behind: number;
  fetchedAt: string | null;
  dirty: boolean;
  changed: { code: string; path: string }[];
  /** How many files changed in total — `changed` is capped. */
  changedCount: number;
  lastCommit: GitCommit | null;
  log: GitCommit[];
}

export interface GitSnapshot {
  deviceId: string;
  deviceName: string | null;
  /** ISO time the device took it. */
  at: string;
  repos: GitRepoState[];
}

const MAX_CHANGED = 200;
const MAX_LOG = 60;
const MAX_REPOS = 40;

const clip = (v: unknown, n: number): string | null => (typeof v === "string" && v.trim() ? storable(v.trim(), n) : null);
/** The folder that a report speaks of. >>> RULE: none when it is too long, and never its beginning: that is another folder (#card1797). */
const folder = (v: unknown): string | null => { const path = clip(v, Infinity); return path && path.length <= MAX_FOLDER ? path : null; };
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), 1_000_000) : 0);
/*
  >>> RULE (security review, round three: `+275760-09-13T…` passed every check below as a string): a
  time outside the years 0000-9999 is no time. Its ISO form starts with a sign, so it neither
  compares nor sorts like a date.
*/
export const isoOrNull = (v: unknown): string | null => {
  const s = clip(v, 40);
  if (!s || Number.isNaN(Date.parse(s))) return null;
  const iso = new Date(s).toISOString();
  return /^\d{4}-/.test(iso) ? iso : null;
};
/*
  >>> RULE (security review, round two: a report dated 2099 stayed the "latest" for ever, so no real
  device's report ever took over): a time a device reports is never later than the server's now.
  A device whose clock runs ahead is simply stamped "now". Compared as instants, not as strings.
*/
export const notAfterNow = (iso: string | null): string | null => {
  if (!iso) return null;
  const now = Date.now();
  return Date.parse(iso) > now ? new Date(now).toISOString() : iso;
};
/** A stored report dated later than this is from before the rule above, and is not the latest. */
const FUTURE_SLACK_MS = 5 * 60_000;
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function cleanCommit(v: unknown): GitCommit | null {
  const c = rec(v);
  const hash = clip(c.hash, 64);
  if (!hash) return null;
  return {
    hash,
    short: clip(c.short, 16) ?? hash.slice(0, 7),
    subject: clip(c.subject, 300) ?? "",
    author: clip(c.author, 120) ?? "",
    date: isoOrNull(c.date) ?? "",
  };
}

/*
  >>> RESTRICTION: a login name, and nothing that can be a key. In an address the key can stand where the name belongs
  (`https://ghp_…@github.com`), and everybody who can open the project reads this. So a text that begins like a key, forty
  hexadecimal digits (an old GitHub key), the names that go with a key, and anything a login name cannot hold are dropped whole.
  >>> The beginnings are listed one by one, because `glenn-smith` is a login name. The agent has the same list (`KEY` in its
  lib/remoteUrl.mjs, and `NOBODY` in lib/gitAccount.mjs): change both together.
*/
const KEY_LIKE = /^(?:gh[opsur]_|github_pat_|gl(?:pat|oas|dt|rt|cbt|ptt|ft|imt|agent|wt|soat|ffct)-|ATBB|ATATT|(?:x-access-token|x-token-auth|x-oauth-basic|oauth2|private-token|token)$|[0-9a-f]{40}$)/i;
const loginName = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return /^\w[\w.-]{0,99}$/.test(s) && !KEY_LIKE.test(s) ? s : null;
};

function cleanRepo(v: unknown): GitRepoState {
  const r = rec(v);
  const remote = normalizeRepoUrl(clip(r.remoteUrl, 600) ?? clip(r.webUrl, 600));
  const paths = (input: unknown) => arr(input).slice(0, MAX_CHANGED).map((x) => {
    const f = rec(x);
    return { code: clip(f.code, 4) ?? "?", path: clip(f.path, 500) ?? "" };
  }).filter((f) => f.path);
  const changed = paths(r.changed);
  const diff = rec(r.committedDiff);
  const diffFiles = paths(diff.files);
  const upstreamHash = typeof r.upstreamHash === "string" && /^[a-f0-9]{40}$/.test(r.upstreamHash) ? r.upstreamHash : null;
  return {
    app: clip(r.app, 120),
    statusKnown: r.statusKnown === true, fetchFailed: r.fetchFailed === true,
    trackedBranch: typeof r.trackedBranch === "string" && r.trackedBranch.length <= 250 ? r.trackedBranch : null,
    upstreamHash, comparisonKnown: !!upstreamHash && r.comparisonKnown === true,
    committedDiff: r.committedDiff ? { count: Math.max(num(diff.count), diffFiles.length), files: diffFiles } : null,
    root: folder(r.root),
    isRepo: r.isRepo !== false, ...(r.elsewhere === true && { elsewhere: true as const }),
    branch: clip(r.branch, 250),
    detached: r.detached === true,
    upstream: clip(r.upstream, 250),
    host: remote.host,
    webUrl: remote.webUrl,
    account: loginName(r.account),
    ahead: num(r.ahead),
    behind: num(r.behind),
    fetchedAt: notAfterNow(isoOrNull(r.fetchedAt)),
    dirty: r.dirty === true || changed.length > 0,
    changed,
    changedCount: Math.max(num(r.changedCount), changed.length),
    lastCommit: cleanCommit(r.lastCommit),
    log: arr(r.log).slice(0, MAX_LOG).map(cleanCommit).filter((c): c is GitCommit => c !== null),
  };
}

/**
 * Which device a report speaks for — checked against who sent it. → the id, the REGISTERED name and the
 * folders of its projects, or the refusal to send back.
 *
 * >>> RULE (security review, round two: any write caller filed git state, facets and indexes under
 * any device id and name it liked): a report names a device the caller speaks for (`speaksFor` — a
 * device's own token, or the person it is registered to), and the name shown with it is the one
 * that device is registered under, never one the request carries. `required: false` (index,
 * facets) also accepts a report that names no device; it is then shown with no device at all.
 */
export async function reportingDevice(who: Principal, deviceId: unknown, required: boolean): Promise<{ deviceId: string | null; deviceName: string | null; paths: Record<string, string> } | { status: number; error: string }> {
  const id = typeof deviceId === "string" ? deviceId.trim() : "";
  if (!id) return required ? { status: 400, error: "deviceId is required — run `phd login` on this machine" } : { deviceId: null, deviceName: null, paths: {} };
  const device = await getDevice(id);
  if (!device) return { status: 404, error: "unknown device — run `phd login` on this machine" };
  if (!speaksFor(who, device)) return { status: 403, error: notYourDevice(who, device) };
  if (device.offline) return { status: 403, error: "Device is offline. Resume it in Devices." };
  touchDevice(device.id);
  return { deviceId: device.id, deviceName: device.name, paths: device.paths };
}

/** Store what one device reports for a project's repositories (replaces that device's last report). */
export async function saveGitSnapshot(projectId: string, input: { deviceId: string; deviceName?: string | null; at?: string | null; repos: unknown }): Promise<GitSnapshot> {
  const snap: GitSnapshot = {
    deviceId: input.deviceId,
    deviceName: clip(input.deviceName, 120),
    at: notAfterNow(isoOrNull(input.at)) ?? new Date().toISOString(),
    repos: arr(input.repos).slice(0, MAX_REPOS).map(cleanRepo),
  };
  await (await getDocStore()).set(gitSnapshots(projectId), input.deviceId, { ...snap });
  return snap;
}

/** The last report of one computer, as it was stored. */
export async function getGitSnapshot(projectId: string, deviceId: string): Promise<GitSnapshot | null> {
  return (await getDocStore()).get<GitSnapshot>(gitSnapshots(projectId), deviceId);
}

/**
 * Every device's last report for a project, newest first.
 * >>> A report stored before `notAfterNow` with a time in the future goes LAST, not first: it
 * cannot be told apart from one planted to stay "latest", and a real device's report must win.
 */
export async function listGitSnapshots(projectId: string): Promise<GitSnapshot[]> {
  const rows = await (await getDocStore()).query<GitSnapshot>(gitSnapshots(projectId));
  const later = Date.now() + FUTURE_SLACK_MS;
  const rank = (s: GitSnapshot) => { const t = Date.parse(s.at); return Number.isNaN(t) || t > later ? -Infinity : t; };
  return withAppNames(rows.map(({ id, ...s }) => ({ ...s, deviceId: s.deviceId ?? id })).sort((a, b) => rank(b) - rank(a)));
}

/**
 * A computer that linked one app reports that repository without a name. It is the app that the bench on another computer has
 * from the same address, or else in the same folder, `apps/hr_tools` (#card1657).
 * >>> RULE: the folder alone never names it. The project app can be cloned in a folder called `apps` too, under any name.
 */
function withAppNames(snaps: GitSnapshot[]): GitSnapshot[] {
  const apps = new Map<string, string>(), from = new Map<string, Set<string>>();
  for (const r of snaps.flatMap((s) => s.repos ?? [])) {
    if (!r.app) continue;
    apps.set(r.app.toLowerCase(), r.app);
    const address = repoSlug(r.webUrl);
    if (address) from.set(address, (from.get(address) ?? new Set()).add(r.app));
  }
  if (!apps.size) return snaps;
  // two apps from one address: then it does not say which of them this is
  const fromAddress = (r: GitRepoState) => { const own = from.get(repoSlug(r.webUrl) ?? ""); return own?.size === 1 ? [...own][0] : undefined; };
  const nameOf = (r: GitRepoState) => r.app ?? fromAddress(r) ?? apps.get(appFolder(r.root)?.app.toLowerCase() ?? "") ?? null;
  return snaps.map((s) => ({ ...s, repos: s.repos?.map((r) => ({ ...r, app: nameOf(r) })) }));
}

/**
 * The repository of `app` inside a snapshot; without `app` the project's own. `own` is the project's app on a bench (`frappeApp`).
 *
 * >>> WHY the project's own is looked for in two ways (#card1579): a bench reports each app with its name. A computer that
 * linked only the app reports that one repository, without a name. It is the project's app, and no other one (`withAppNames`).
 * >>> RULE: never "the first one". On a bench whose project app nobody had chosen that was Frappe's repository, with its pull requests.
 */
export function repoIn(snap: GitSnapshot | null | undefined, app: string | null | undefined, own: string | null | undefined): GitRepoState | null {
  const mine = own?.trim() || null, want = app?.trim() || mine, repos = snap?.repos ?? [];
  return repos.find((r) => (r.app ?? null) === want) ?? (want === mine ? repos.find((r) => !r.app) : null) ?? null;
}

export async function forgetDeviceData(projectId: string, deviceId: string): Promise<void> {
  await (await getDocStore()).delete(gitSnapshots(projectId), deviceId);
  await (await getDocStore()).delete(documentationReports(projectId), deviceId);
}

/* ── facets — device-computed facts with no column of their own ─────────────────────────────── */

export interface FacetStamp { deviceId: string | null; deviceName: string | null; at: string }

export interface FrappeAppInfo {
  name: string;
  version: string | null;
  branch: string | null;
  /** A stock Frappe app (frappe, erpnext, hrms…) — read-only for the project. */
  core: boolean;
  webUrl: string | null;
  /** Top-level source folders (api, doctype, report…) — what the Features tab lists for this app. */
  modules: string[];
}
export interface FrappeFacet extends FacetStamp { bench: string | null; apps: FrappeAppInfo[]; sites: string[] }

export interface RustCrate {
  name: string;
  version: string | null;
  /** Path of the crate inside the workspace. */
  path: string;
  kinds: string[];              // "bin" | "lib" | "proc-macro" | "cdylib" | …
  edition: string | null;
  features: string[];
  /** Direct dependencies that are OTHER workspace crates — the internal graph. */
  uses: string[];
  binaries: string[];
}
export interface RustFacet extends FacetStamp {
  workspaceRoot: string | null;
  /** Rust toolchain channel from rust-toolchain(.toml), e.g. "stable" / "1.83". */
  toolchain: string | null;
  edition: string | null;
  msrv: string | null;
  crates: RustCrate[];
  /** Third-party crates the workspace depends on directly. */
  dependencies: { name: string; version: string | null }[];
  profiles: string[];
}

export type FacetName = "frappe" | "rust";
export const FACETS: readonly FacetName[] = ["frappe", "rust"];

const names = (v: unknown, cap: number, len = 160): string[] =>
  arr(v).map((x) => clip(x, len)).filter((x): x is string => x !== null).slice(0, cap);

function cleanFrappe(d: Record<string, unknown>, stamp: FacetStamp): FrappeFacet {
  return {
    ...stamp,
    bench: folder(d.bench),
    sites: names(d.sites, 100),
    apps: arr(d.apps).slice(0, 80).map((x) => {
      const a = rec(x);
      return {
        name: clip(a.name, 120) ?? "",
        version: clip(a.version, 60),
        branch: clip(a.branch, 250),
        core: a.core === true,
        webUrl: normalizeRepoUrl(clip(a.remoteUrl, 600) ?? clip(a.webUrl, 600)).webUrl,
        modules: names(a.modules, 80, 120),
      };
    }).filter((a) => /^[a-z][a-z0-9_]*$/i.test(a.name)),
  };
}

function cleanRust(d: Record<string, unknown>, stamp: FacetStamp): RustFacet {
  return {
    ...stamp,
    workspaceRoot: folder(d.workspaceRoot),
    toolchain: clip(d.toolchain, 60),
    edition: clip(d.edition, 12),
    msrv: clip(d.msrv, 20),
    profiles: names(d.profiles, 20, 40),
    crates: arr(d.crates).slice(0, 300).map((x) => {
      const c = rec(x);
      return {
        name: clip(c.name, 120) ?? "",
        version: clip(c.version, 60),
        path: clip(c.path, 500) ?? "",
        kinds: names(c.kinds, 8, 20),
        edition: clip(c.edition, 12),
        features: names(c.features, 60, 80),
        uses: names(c.uses, 200, 120),
        binaries: names(c.binaries, 40, 120),
      };
    }).filter((c) => c.name),
    dependencies: arr(d.dependencies).slice(0, 400).map((x) => {
      const t = rec(x);
      return { name: clip(t.name, 120) ?? "", version: versionOnly(clip(t.version, 60)) };
    }).filter((t) => t.name),
  };
}

export async function saveFacet(projectId: string, name: FacetName, input: { deviceId?: string | null; deviceName?: string | null; data: unknown }): Promise<FrappeFacet | RustFacet> {
  const stamp: FacetStamp = { deviceId: clip(input.deviceId, 80), deviceName: clip(input.deviceName, 120), at: new Date().toISOString() };
  const clean = name === "frappe" ? cleanFrappe(rec(input.data), stamp) : cleanRust(rec(input.data), stamp);
  await (await getDocStore()).set(projectFacets(projectId), name, { ...clean });
  return clean;
}

/** What was reported under `name`. The page of a project asks for whatever id its address has, and the store refuses one that cannot be a key (#card1720). */
const reported = async <T>(projectId: string, name: string) => (isSafeDocKey(projectId) ? (await getDocStore()).get<T>(projectFacets(projectId), name) : null);

export async function getFrappeFacet(projectId: string): Promise<FrappeFacet | null> {
  const row = await reported<FrappeFacet>(projectId, "frappe");
  if (!row) return null;
  const { id: _id, ...facet } = row;
  return facet;
}

export async function getRustFacet(projectId: string): Promise<RustFacet | null> {
  const row = await reported<RustFacet>(projectId, "rust");
  if (!row) return null;
  const { id: _id, ...facet } = row;
  // A facet stored before `versionOnly` existed is cleaned on the way out.
  return { ...facet, dependencies: (facet.dependencies ?? []).map((d) => ({ ...d, version: versionOnly(d.version ?? null) })) };
}

/** The app names in the list of the bench that a computer sent last. Empty when none has. Another computer can have others: `everyApp`. */
export async function knownApps(projectId: string): Promise<string[]> {
  return (await getFrappeFacet(projectId))?.apps.map((a) => a.name) ?? [];
}

/**
 * Every app that a project has on any of its computers, and the ones that somebody chose something for. The own apps of `facet`
 * come first, Frappe's own after them.
 * >>> WHY not the list of the bench alone: it is the one of the computer that sent it last. Two people can have different apps in
 * their benches of one project, and each of them would hear that the other one's app does not exist (#card1797).
 */
export async function everyApp(p: Pick<Project, "id" | "frappeApp" | "appAccounts">, facet: FrappeFacet | null): Promise<string[]> {
  const listed = [...(facet?.apps ?? [])].sort((a, b) => Number(a.core) - Number(b.core)).map((a) => a.name);
  const sent = (await listGitSnapshots(p.id)).flatMap((s) => (s.repos ?? []).flatMap((r) => r.app ?? []));
  return [...new Set([...(p.frappeApp ? [p.frappeApp] : []), ...listed, ...sent, ...Object.keys(p.appAccounts)])];
}

/* ── who indexed the project, and when ──────────────────────────────────────────────────────── */

/** `leftOut`: what the limits of `phd` took away from the index, a sentence each without its full stop. Not there: nothing, or `phd` before 0.3.9. */
export interface IndexStamp extends FacetStamp { fileCount: number; root: string | null; leftOut?: string[] }

export async function saveIndexStamp(projectId: string, input: { deviceId?: string | null; deviceName?: string | null; fileCount: number; root?: string | null; leftOut?: unknown }): Promise<IndexStamp> {
  const leftOut = (Array.isArray(input.leftOut) ? input.leftOut.slice(0, 5) : []).flatMap((line) => clip(line, 2000) ?? []);
  const stamp: IndexStamp = {
    deviceId: clip(input.deviceId, 80), deviceName: clip(input.deviceName, 120), at: new Date().toISOString(),
    fileCount: num(input.fileCount), root: folder(input.root), ...(leftOut.length && { leftOut }),
  };
  await (await getDocStore()).set(projectFacets(projectId), "index", { ...stamp });
  return stamp;
}

export async function getIndexStamp(projectId: string): Promise<IndexStamp | null> {
  const row = await reported<IndexStamp>(projectId, "index");
  if (!row) return null;
  const { id: _id, ...stamp } = row;
  return stamp;
}
