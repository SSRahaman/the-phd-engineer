import "server-only";
import { fail, tooLong, tooMany } from "./api";
import { getDocStore, getStore } from "./store";
import { forgetDeviceInstalls } from "./skills/sync";
import { changeDoc, isSafeDocKey, type DocRow } from "./store/docs";
import { DEVICES, TOKENS, DEVICE_PAUSES } from "./store/collections";
import { evictCredential } from "./auth/credentialCache";
import { DEVICE_ID } from "./auth/policy";
import { hasScope, type Principal } from "./auth/principal";
import { findTokenByTid, liveTokens, revokeTokensWhere, tokenUsable } from "./auth/tokens";
import { authRequired } from "./runtime";
import { repoSlug } from "./repoUrl";
import { withoutEndSlashes } from "./longText";
import { storable } from "./search/text";
import type { Project } from "./store/types";

/**
 * Devices — the machines that run the `phd` agent (a laptop, a second workstation, a server
 * where Claude Code runs).
 *
 * >>> WHY they are first-class: the dashboard is hosted and the code is not. Everything it knows
 * about a working tree — the index, git state, Claude Code sessions — arrives FROM a device, and
 * is shown with that device's name and the time it was sent. Two machines working on the same
 * project is the normal case, not a conflict.
 *
 * >>> A device's id is minted once BY the agent and kept in its config file; the name is for
 * people. `paths[projectId]` is where that project is checked out ON THAT MACHINE — each device
 * has its own, which is why the project itself no longer owns "the" path.
 *
 * >>> RULE: a device token is bound to its device on registration. Revoking the device revokes
 * its tokens, so "remove this laptop" cuts its access in the same click.
 */

export interface DeviceDoc {
  name: string;
  hostname: string | null;
  platform: string | null;
  userId: string | null;
  /** public id of the token it registered with */
  tokenId: string | null;
  agentVersion: string | null;
  /** Does it look for changes while nobody works? null: `phd` before 0.3.6 does not say. */
  backgroundSync: boolean | null;
  createdAt: string;
  lastSeenAt: string;
  /** projectId → absolute path of the checkout on this machine */
  paths: Record<string, string>;
}
export type Device = DocRow<DeviceDoc> & { offline?: boolean };

export { DEVICE_ID };

const clean = (v: unknown, max: number): string | null => {
  const s = (typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return storable(s, max) || null;
};

export const MAX_FOLDER = 4_096;      // as for the folder of a project (projectTexts.ts)
const longFolder = (path: unknown) => tooLong("The folder", typeof path === "string" ? path.trim() : null, MAX_FOLDER);
/** What `phd link` prints of a folder that `cleanPath` does not take because of its length. Null for any other. */
export const folderLeftOut = (path: unknown): string | null => longFolder(path)
  && "The path of this folder has more than 4,096 characters. So it is not in Devices, and its pages do not sync. Move the folder to a shorter path, then run phd link again.";

/**
 * A filesystem path as a device reported it: trimmed, no control characters. Never opened by the server.
 * >>> RULE: null when it is too long, and never its beginning: that is another folder (#card1797).
 */
export function cleanPath(v: unknown): string | null {
  const s = clean(v, Infinity);
  return s && !longFolder(s) && (s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith("\\\\")) ? withoutEndSlashes(s) || "/" : null;
}

export async function getDevice(id: string): Promise<Device | null> {
  if (!DEVICE_ID.test(id)) return null;
  const d = await (await getDocStore()).get<DeviceDoc>(DEVICES, id);
  return d ? { ...d, offline: !!await (await getDocStore()).get(DEVICE_PAUSES, id), paths: d.paths && typeof d.paths === "object" ? d.paths : {} } : null;
}

export async function listDevices(): Promise<Device[]> {
  const rows = await (await getDocStore()).query<DeviceDoc>(DEVICES, { limit: 500 });
  const pauses = new Set((await (await getDocStore()).query(DEVICE_PAUSES)).map(p => p.id));
  return rows.map((d) => ({ ...d, offline: pauses.has(d.id), paths: d.paths && typeof d.paths === "object" ? d.paths : {} })).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

/**
 * Is `who` a workspace owner? The admin permission, or — for a device token, which `phd login`
 * never gives more than read + write — a person whose role is owner.
 */
export function isWorkspaceOwner(who: Principal): boolean {
  return hasScope(who, "admin") || (who.userId !== null && who.role === "owner");
}

/**
 * Register (or refresh) the calling machine.
 * >>> A device belongs to whoever registered it: another person's token cannot re-register the
 * same id and take the device (and the paths and sessions shown under its name) over.
 * >>> RULE (sign-in required): a device registered with NO owner — on the open local dashboard,
 * before sign-in was switched on — may be taken on only by a workspace owner (the person who ran
 * that dashboard, now running `phd login` on the same machine). The sessions such a device sent
 * become theirs to continue (lib/claude/sync.ts), so a member's token must not be able to claim
 * it — it stays an admin's to manage, as `deviceRefusal` says. Likewise a token with no person
 * behind it cannot re-register a person's device. The agent answers a 403 here by registering
 * under a fresh id (the-phd-engineer/lib/device.mjs), so a refused login still completes.
 */
export async function registerDevice(input: { id?: unknown; name?: unknown; hostname?: unknown; platform?: unknown; agentVersion?: unknown; backgroundSync?: unknown }, who: Principal): Promise<Device | { error: string; status: number }> {
  const id = typeof input.id === "string" && DEVICE_ID.test(input.id) ? input.id : null;
  if (!id) return { error: "a device id is required (6–80 characters: letters, digits, . _ -)", status: 400 };
  const docs = await getDocStore();
  let refused = null as { error: string; status: number } | null;
  const saved = await changeDoc<DeviceDoc>(docs, DEVICES, id, (existing) => {
    refused = takeoverRefusal(existing, who);
    if (refused) return null;
    const now = new Date().toISOString();
    return {
      name: clean(input.name, 80) || existing?.name || clean(input.hostname, 80) || "Device",
      hostname: clean(input.hostname, 120) ?? existing?.hostname ?? null,
      platform: clean(input.platform, 40) ?? existing?.platform ?? null,
      userId: who.userId ?? existing?.userId ?? null,
      tokenId: who.tokenId ?? existing?.tokenId ?? null,
      agentVersion: clean(input.agentVersion, 40) ?? existing?.agentVersion ?? null,
      backgroundSync: typeof input.backgroundSync === "boolean" ? input.backgroundSync : null,
      lastSeenAt: now,
      ...(!existing && { createdAt: now, paths: {} }),
    };
  });
  if (refused) return refused;
  // Removed in Devices in this moment. The person who did that has the last word.
  if (!saved) return { error: "unknown device — run `phd login` on this machine", status: 404 };

  // Bind the token to the device, so the token list can say "Work laptop" and removing the device
  // can revoke it. (Only a token that is not already bound elsewhere.) For a device token this is
  // also what it speaks for from now on; an API key keeps speaking as its person (auth/authenticate.ts).
  if (who.kind === "token" && who.tokenId && !who.tokenId.startsWith("legacy_") && who.deviceId !== id) {
    const t = await findTokenByTid(who.tokenId);
    if (t && !t.deviceId) {
      await docs.patch(TOKENS, t.id, { deviceId: id });
      evictCredential(`t:${t.id}`);
    }
  }
  return saved;
}

/** Why `who` may not register the device that has this id now. The rules are above, at `registerDevice`. */
function takeoverRefusal(existing: DocRow<DeviceDoc> | null, who: Principal): { error: string; status: number } | null {
  const other = { error: "that device is registered to someone else", status: 403 };
  if (!existing) return null;
  if (existing.userId && who.userId && existing.userId !== who.userId) return other;
  if (who.kind === "local" || !authRequired()) return null;
  if (existing.userId === null && who.userId !== null && !isWorkspaceOwner(who)) {
    return { error: "that device was set up before sign-in was switched on — only a workspace owner can take it over", status: 403 };
  }
  return existing.userId !== null && who.userId === null ? other : null;
}

/**
 * Why `who` may NOT rename, re-path or remove device `d` — null when they may.
 * >>> RULE: a device token acts on its own device only — and any other token (an API key, an MCP
 * connection) on none: it carries no device (auth/authenticate.ts), so devices are managed from
 * the dashboard. A person acts on the devices they registered, or on any with the admin permission. Removing a device revokes its token, so without
 * this any member could sign the owner's laptop out (and re-point where its projects live).
 * A device with no owner (made on an open local dashboard) is an admin's to manage.
 */
export function deviceRefusal(who: Principal, d: Device): string | null {
  if (who.kind === "token") return who.deviceId === d.id ? null : "a token can only change the device it belongs to — manage other devices from the dashboard";
  if (hasScope(who, "admin") || (d.userId !== null && d.userId === who.userId)) return null;
  return "that device belongs to someone else — only its owner or a workspace owner can change or remove it";
}

/*
  "Last seen" is refreshed by every sync and snapshot; one write per request would be wasteful,
  so each instance stamps a device at most every five minutes.
*/
const g = globalThis as unknown as { __phdDeviceSeen?: Map<string, number> };
export function touchDevice(id: string | null | undefined): void {
  if (!id || !DEVICE_ID.test(id)) return;
  const seen = (g.__phdDeviceSeen ??= new Map());
  const now = Date.now();
  if (now - (seen.get(id) ?? 0) < 5 * 60_000) return;
  seen.set(id, now);
  void (async () => {
    try { await (await getDocStore()).patch(DEVICES, id, { lastSeenAt: new Date(now).toISOString() }); } catch { /* cosmetic */ }
  })();
}

/**
 * The answer to folders that somebody sends for a computer and that it cannot keep, or null. `now`: the ones it has.
 * >>> WHY: they take the place of all that are there. One that was left out, like "~/work/shop", unlinked its project without a
 * word, and "proj1" in the place of an id did the same (#card1797). An id that is there passes: its project can be in the Bin.
 */
export async function wrongPaths(paths: unknown, now: Record<string, string>): Promise<Response | null> {
  if (paths === undefined) return null;
  if (!paths || typeof paths !== "object" || Array.isArray(paths)) return fail("paths must be { projectId: folder }. Nothing was saved.");
  const all = Object.entries(paths), many = tooMany("folders", all.length, 500);
  if (many) return many;
  for (const [id, at] of all) {
    if (!isSafeDocKey(id)) return fail("Each folder in paths stands under the id of its project, and one of these is no id. Nothing was saved.");
    const name = `The folder of the project ${id.slice(0, 60)}`, long = longFolder(at) && tooLong(name, String(at).trim(), MAX_FOLDER);
    if (long) return long;
    if (!cleanPath(at)) return fail(`${name} must be its whole path, like /Users/ada/work/shop. Nothing was saved.`);
    if (/[\u0000-\u001f\u007f]/.test(String(at).trim())) return fail(`${name} has a line break or a tab in it. Nothing was saved.`);
    if (!Object.hasOwn(now, id) && !(await (await getStore()).getProjectInfo(id))) return fail(`There is no project with the id ${id.slice(0, 60)}. Nothing was saved.`, 404);
  }
  return null;
}

/** `paths`: see `wrongPaths`. The route has refused a name that is too long, so nothing of it is cut here. */
export async function patchDevice(id: string, patch: { name?: unknown; paths?: unknown }): Promise<Device | null> {
  const d = await getDevice(id);
  if (!d) return null;
  const next: Partial<DeviceDoc> = {};
  const name = clean(patch.name, Infinity);
  if (name) next.name = name;
  if (patch.paths !== undefined) next.paths = Object.fromEntries(Object.entries(patch.paths as Record<string, unknown>).map(([pid, at]) => [pid, cleanPath(at)!]));
  if (!Object.keys(next).length) return d;
  const saved = await changeDoc<DeviceDoc>(await getDocStore(), DEVICES, id, (now) => now && next);
  return saved && { ...d, ...saved };
}

/** Which project a folder of this device is linked to, that folder exactly and no folder in it. One read for all of them. */
export async function linkedProject(deviceId: string): Promise<(path: string) => string | null> {
  const device = DEVICE_ID.test(deviceId) ? await (await getDocStore()).get<DeviceDoc>(DEVICES, deviceId) : null;
  const byFolder = new Map(Object.entries(device?.paths ?? {}).map(([id, path]) => [norm(path), id]));
  return (path) => byFolder.get(norm(path)) ?? null;
}

/**
 * Record where `projectId` is checked out on this device. (`path` null = unlink.)
 * >>> A folder belongs to one project, as its `.phd.json` does. A project that had the same folder loses it, or the
 * folder stood under both on Devices and its sessions could go to the older one (#card1662).
 */
export async function linkDevicePath(deviceId: string, projectId: string, path: string | null): Promise<Device | null> {
  if (!DEVICE_ID.test(deviceId)) return null;
  return changeDoc<DeviceDoc>(await getDocStore(), DEVICES, deviceId, (d) => {
    if (!d) return null;
    const paths = Object.fromEntries(Object.entries(d.paths ?? {}).filter(([id, at]) => id !== projectId && !(path && samePath(at, path))));
    if (path) paths[projectId] = path;
    return { paths, lastSeenAt: new Date().toISOString() };
  });
}

/** A project that was deleted for good has no folder on any computer. `lastSeenAt` stays: nobody was seen. */
export async function forgetProjectPath(projectId: string): Promise<void> {
  const docs = await getDocStore();
  for (const d of await docs.query<DeviceDoc>(DEVICES)) {
    if (!d.paths?.[projectId]) continue;
    await changeDoc<DeviceDoc>(docs, DEVICES, d.id, (now) => {
      const paths = { ...now?.paths };
      if (!paths[projectId]) return null;
      delete paths[projectId];
      return { paths };
    });
  }
}

/**
 * The access key that lets this computer in after it is removed, or null.
 *
 * >>> WHY: a key belongs to the first computer that signed in with it (`registerDevice`) and is revoked with that one. To
 * revoke it for another computer would sign out all that use it, so that is a person's decision. Whoever removes a lost
 * computer has to hear that its way in is open.
 */
export async function keyThatStays(d: Pick<Device, "id" | "tokenId">): Promise<string | null> {
  if (!d.tokenId) return null;
  if (d.tokenId.startsWith("legacy_")) {
    const key = (await (await getStore()).listApiKeys()).find((k) => `legacy_${k.id}` === d.tokenId);
    return key ? key.name || "API token" : null;
  }
  const t = await findTokenByTid(d.tokenId);
  return t && t.deviceId !== d.id && tokenUsable(t) ? t.name : null;
}

/**
 * The names of the other computers that signed in with an access key of this one. The key is revoked with it.
 *
 * >>> WHY somebody has to hear it: in Claude Code `phd` is silent when its sign-in has ended (lib/hooks.mjs there), so on
 * those computers the rules and the sync just stop.
 */
export async function signedOutWith(id: string): Promise<string[]> {
  const { rows } = await liveTokens([["deviceId", "==", id], ["kind", "==", "api"]]);
  const keys = new Set(rows.filter((t) => tokenUsable(t)).map((t) => t.tid));
  return keys.size ? (await listDevices()).filter((d) => d.id !== id && d.tokenId && keys.has(d.tokenId)).map((d) => d.name) : [];
}

/** Remove a device and cut its access. The sessions it synced stay (they are history). What this means for a shared key: the two above. */
export async function removeDevice(id: string): Promise<boolean> {
  const d = await getDevice(id);
  if (!d) return false;
  await revokeTokensWhere("deviceId", id);
  // What it had installed from the skills library goes with it, or the Skills page would count a machine that no longer exists.
  await forgetDeviceInstalls(id).catch(() => 0);
  await (await getDocStore()).delete(DEVICES, id);
  await (await getDocStore()).delete(DEVICE_PAUSES, id);
  return true;
}

/* ── which project is this folder? ────────────────────────────────────────────────────── */

const norm = (p: string) => withoutEndSlashes(p.replace(/\\/g, "/")).toLowerCase();
/** Do two paths of one computer name the same folder? */
export const samePath = (a: string, b: string): boolean => norm(a) === norm(b);
/** Is `inner` the same folder as `outer`, or somewhere inside it? */
function within(inner: string, outer: string): boolean {
  const a = norm(inner), b = norm(outer);
  return a === b || a.startsWith(b + "/");
}

export interface ResolvedProject { project: Project; via: "link" | "remote" | "path" }

/**
 * Work out which project a working directory belongs to.
 *
 * Order: (1) the folders THIS device linked — the deepest match wins, so an app inside a linked
 * bench resolves to the app's own project when it has one; (2) the git remote — the same
 * repository on a machine that never ran `phd link`; (3) the path a project was created with.
 * >>> (2) is what makes a second machine "just work": clone, open Claude Code, and the session
 * lands on the right project because the remote says which one it is.
 */
export async function resolveProject(input: { cwd?: unknown; deviceId?: unknown; remoteUrl?: unknown }): Promise<ResolvedProject | null> {
  const store = await getStore();
  const cwd = cleanPath(input.cwd);
  const projects = await store.listProjects();
  const byId = new Map(projects.map((p) => [p.id, p]));

  if (cwd && typeof input.deviceId === "string") {
    const device = await getDevice(input.deviceId);
    let best: { project: Project; len: number } | null = null;
    for (const [pid, path] of Object.entries(device?.paths ?? {})) {
      const project = byId.get(pid);
      if (project && within(cwd, path) && (!best || path.length > best.len)) best = { project, len: path.length };
    }
    if (best) return { project: best.project, via: "link" };
  }

  const slug = repoSlug(typeof input.remoteUrl === "string" ? input.remoteUrl : null)?.toLowerCase();
  if (slug) {
    const hit = projects.find((p) => [p.repoUrl, p.githubUrl, p.gitlabUrl].some((u) => repoSlug(u)?.toLowerCase() === slug));
    if (hit) return { project: hit, via: "remote" };
  }

  if (cwd) {
    let best: { project: Project; len: number } | null = null;
    for (const p of projects) {
      if (p.rootPath && within(cwd, p.rootPath) && (!best || p.rootPath.length > best.len)) best = { project: p, len: p.rootPath.length };
    }
    if (best) return { project: best.project, via: "path" };
  }
  return null;
}
