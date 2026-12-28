/**
 * How a folder lets go of its project: the way back from `tieFolder` (lib/commands/link.mjs), for `phd unlink` and `phd link --unlink` (#card1716).
 *
 * >>> RULE: nothing of the person's own is touched: no code, no page with a text in it, no line of theirs in CLAUDE.md, no Git repository, also
 * not one that phd made. `.gitignore` and `.ignore` stay as well, because in a bench they keep passwords out of Git. Never through a link.
 *
 * >>> RULE: first the dashboard (`leaveDevices`), then the disk (`clearFolder`), and there `.phd.json` goes last. By it the next run finds a
 * folder where this one was cut off.
 */
import { accessSync, constants } from "node:fs";
import path from "node:path";
import { ApiError, isGone } from "./api.mjs";
import { betweenSyncs, forgetContext, removeEmptyDocs } from "./documentation.mjs";
import { isWorktreeOf } from "./git.mjs";
import { sameFolder } from "./masterRepo.mjs";
import { activeLink, branchOf, findLink, knownLinks, LINK_FILE, onlyOnBranch, ownKeys, placeOf, removeLink } from "./project.mjs";
import { fileState } from "./safeFiles.mjs";
import { hasSop, importedIn, removeImport, removeSop, SOP_REL } from "./sop.mjs";
import { readState, updateState } from "./state.mjs";

/** What phd wrote into this folder and takes out again, in the words of the plan. Only reads. */
export const written = (root) => [
  ownKeys(root) ? `the project in ${LINK_FILE}` : LINK_FILE,
  hasSop(root) && SOP_REL,
  ...importedIn(root).map(({ rel, rest }) => (rest ? `the lines of phd in ${rel}` : rel)),
  removeEmptyDocs(root, { look: true }) && "the empty folders of phd documentation",
].filter(Boolean);

/** Why phd cannot take the link out of this folder, or null. Asked before the dashboard hears anything, or only half of it would be done. */
export function whyLocked(root, env) {
  const file = path.join(root, LINK_FILE), link = findLink(root, env);
  if (onlyOnBranch(link)) return `The link of this folder is on ${branchOf(link)}, not on this one, so phd cannot take it out here. Run this command on that branch`;
  // One that Git knows is read, so the folder counts as linked. `removeLink` changes nothing through it
  if (fileState(file, root) === "link") return `The ${LINK_FILE} of this folder is a symbolic link, and phd changes nothing through one. Put the file itself in its place`;
  // What is deleted needs its folder, and a file with keys of the person is written
  for (const [at, what] of [[root, "anything"], [hasSop(root) && path.dirname(path.join(root, SOP_REL)), path.dirname(SOP_REL)], [ownKeys(root) && file, LINK_FILE]]) {
    try { if (at) accessSync(at, constants.W_OK); } catch { return `phd may not change ${what} in this folder. It belongs to another user of this computer, or it is locked`; }
  }
  return null;
}

/**
 * The other folder on this computer that has the same project: the one around it, or a second clone. It has the place in Devices then.
 * A second working copy (`git worktree`) never gets it from its own repository. `leaving`: the folders that go in the same run.
 */
export async function heirOf({ cfg, env, root, projectId }, leaving = []) {
  const above = activeLink(path.dirname(root), cfg, env).link;
  if (above?.project === projectId) return above.root;
  // A worktree leaves it to the repository's own folder, also on a computer that has only the worktree in its notes: without a folder
  // the dashboard refuses every page of the project (#card1674)
  const own = await placeOf({ cfg, env, root, projectId, leaving: true });
  if (![root, ...leaving].some((dir) => sameFolder(dir, own))) return own;
  for (const l of knownLinks(readState(env), cfg, env)) {
    if (l.projectId === projectId && ![root, ...leaving].some((dir) => sameFolder(dir, l.root)) && !await isWorktreeOf(l.root, root)) return l.root;
  }
  return null;
}

/** The folder leaves Devices, or gives its place to `heir`. Nothing is there to leave when the dashboard does not know this computer, or has no such project any more. */
export async function leaveDevices({ api, cfg, env, root, projectId, heir }) {
  if (cfg.deviceId) {
    try { await api.post("/api/agent/link", { deviceId: cfg.deviceId, projectId, path: heir }, { repeat: true }); }
    catch (e) { if (!isGone(e) && !(e instanceof ApiError && e.status === 404 && /unknown device/i.test(e.body?.error ?? ""))) throw e; }
  }
  // Cut off here, the folder is still linked. So the next session or `phd link --all` tells the dashboard of it again.
  updateState((s) => { if (s.links?.[root]) s.links[root].posted = false; }, env);
}

/** Everything of `written` goes, and what this computer remembers of the folder. */
export async function clearFolder({ cfg, env, root, projectId, heir }) {
  await betweenSyncs({ cfg, env, root, projectId }, () => { removeSop(root); removeImport(root); removeEmptyDocs(root); removeLink(root); });
  forgetContext(cfg, projectId, root, env);
  updateState((s) => {
    const { leftOut, connected } = s.links?.[root] ?? {};
    if (s.links) delete s.links[root];
    if (leftOut) s.links[root] = { leftOut, connected };      // the services that a person took out of this folder stay out
    const known = s.projects[projectId];
    if (!heir || !known) { delete s.projects[projectId]; return; }
    delete known.sop?.[root];
    for (const sent of ["gitPushedAt", "indexedAt", "told"]) delete known[sent];      // it was about this folder, and the other one sends its own
  }, env);
}
