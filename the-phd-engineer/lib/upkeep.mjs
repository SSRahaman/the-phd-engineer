/**
 * Does the dashboard know this folder as it is, and as this `phd` reads it? What is missing goes up (#card1668).
 *
 * A bench changes without anybody telling `phd`: an app is fetched, a branch or a version changes, a site is made. And a newer `phd` can read
 * more than the one before. Both waited for a `phd index` by hand, and nobody ran one.
 *
 * >>> RULE: no timer, no process that stays, nothing that starts background sync. It is asked by the workers that a session start and an
 * answer start anyway (lib/hooks.mjs), and by `phd setup --update`. `upkeep` never runs in the hook itself: a disk can be slow. `openPoints`
 * and `laterServices` do, once the brief is here and in the time that is left.
 * >>> RULE: nothing changed, nothing sent. What was sent is noted in state.json (`told` in lib/push.mjs), by whatever command sent it.
 */
import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { agentVersion, hopeless } from "./api.mjs";
import { passing } from "./documentation.mjs";
import { isBench, scanBench } from "./index/frappe.mjs";
import { olderVersion } from "./install.mjs";
import { waitLock } from "./lock.mjs";
import { debug, printable } from "./log.mjs";
import { passwordsInGit, sameFolder, takesTooMuch } from "./masterRepo.mjs";
import { lockDir } from "./paths.mjs";
import { activeLink, knownLinks, onlyOnBranch, placeOf } from "./project.mjs";
import { appsTold, benchMark, importCache, ownApps, pushBench, pushIndex, told as note } from "./push.mjs";
import { holds, linkedBench, listed, newServices, ownLink } from "./services.mjs";
import { claimSlot, projectState, readState, updateState } from "./state.mjs";

const DAY_MS = 24 * 3600_000;

const appFolders = (bench) => { try { return readdirSync(path.join(bench, "apps"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(bench, "apps", d.name)); } catch { return []; } };
const changedAt = (file) => { try { return statSync(file).mtimeMs; } catch { return 0; } };
const leadsNowhere = (file) => { try { return lstatSync(file).isSymbolicLink() && !existsSync(file); } catch { return false; } };
/** Is this a bench whose apps are not there at the moment? */
const away = (root) => existsSync(path.join(root, "sites", "apps.txt")) || ["apps", "sites"].some((name) => leadsNowhere(path.join(root, name)));

/** The bench that `root` stands for, or null: the folder itself, or the one around an app that has the `.phd.json` of an older `phd` in it. */
async function benchOf(root, projectId, cfg, env) {
  if (await isBench(root)) return root;
  const around = await linkedBench(root, cfg, env);
  return around?.project === projectId ? around.root : null;
}

/**
 * The folder on this computer whose report the dashboard shows for this project, or null when none was sent from here. Of two folders of
 * one project (a second clone, a worktree) only that one speaks, until somebody runs `phd index` in the other.
 * Up to 0.3.7 the marks named no folder. There the newest import cache tells where `phd index` ran last.
 */
async function speaker(env, cfg, projectId) {
  const state = readState(env), roots = [];
  for (const l of knownLinks(state, cfg, env)) {
    if (l.projectId !== projectId || (await linkedBench(l.root, cfg, env))?.project === projectId) continue;
    if (await placeOf({ cfg, env, root: l.root, projectId }) === l.root) roots.push(l.root);      // up to 0.3.7 a session in a worktree made it one of them (#card1674)
  }
  const { told, indexedAt } = state.projects[projectId] ?? {};
  if (told && roots.includes(told.root)) return told.root;
  const ran = (root) => Math.max(...[root, ...appFolders(root)].map((dir) => changedAt(importCache(env, projectId, dir))));
  const last = roots.map((root) => ({ root, at: ran(root) })).filter((r) => r.at).sort((a, b) => b.at - a.at)[0];
  return last?.root ?? (indexedAt && roots.length === 1 ? roots[0] : null);      // the folder was moved
}

/**
 * The computer that sent the code index after this one, by its name, or null.
 * >>> WHY: a newer `phd` is no news of the folder. Sent from an old copy at home, it took the place of the newest code from the office, and
 * no answer there brought that back. By the time as well: a computer that is registered again has another id.
 */
async function sentLater({ api, cfg, projectId, since }) {
  const last = await api.get(`/api/projects/${encodeURIComponent(projectId)}/index`);
  return last?.deviceId && last.deviceId !== cfg.deviceId && !(Date.parse(last.at) <= Date.parse(since)) ? last.deviceName || "another computer" : null;
}

/** The folders that a session in `root` looks after: this one, and the benches in it. Who works in the folder of a product opens no session in its bench (#card1669). */
export async function lookedAfter({ cfg, env, root, projectId, links = knownLinks(readState(env), cfg, env) }) {
  const folders = [{ root, projectId }];
  for (const l of links) if (l.root !== root && holds(root, l.root) && await isBench(l.root)) folders.push(l);
  return folders;
}

/**
 * Look, and send what is missing: "list" (the apps and sites of a bench), "index" (the code index, and with it the list) or null.
 * `byHand`: a person waits for the answer.
 * → `{ sent }`, with `other` (the folder that speaks for the project), `shown` (the computer that does), `never` (no index ever went up from
 *   here), `away` (a bench without its apps) or `busy` (another `phd` is at it)
 */
export async function upkeep({ api, cfg, env = process.env, root: from, projectId, byHand = false, onPhase }) {
  const bench = await benchOf(from, projectId, cfg, env), root = bench ?? from;
  // two sessions that start in one moment would send everything twice
  const lock = await waitLock(path.join(lockDir(env), `upkeep-${projectId}.lock`), { waitMs: byHand ? 30_000 : 0 });
  if (!lock) return { sent: null, busy: true };
  const beat = setInterval(() => lock.touch(), 30_000);
  beat.unref();
  try {
    const speaks = await speaker(env, cfg, projectId);
    if (speaks && !sameFolder(speaks, root)) return { sent: null, other: speaks };
    const known = readState(env).projects[projectId] ?? {}, told = known.told?.root === speaks ? known.told : null;
    const facet = bench && await scanBench(bench);
    // >>> RULE: a bench that is not there at the moment, as on a disk that is not plugged in, is never reported as empty.
    if (facet ? !facet.apps.length : told?.bench || away(root)) return { sent: null, away: true };
    if (!facet && !speaks) return { sent: null, never: true };
    // Only from an older `phd` to a newer one: the hooks run from a copy that can be older than the command, and by turns both would send.
    // The index of a bench is that of its project app, or of all own apps. A person chooses the project app in the dashboard, and the answer
    // to the state of Git names it (`heardApp`).
    const news = !!facet && !!told?.phd && (String(told.own) !== String(ownApps(facet)) || told.app !== (known.frappeApp ?? null));
    const due = news || olderVersion(told?.phd, agentVersion());
    let shown = null, mark = told?.bench;
    // >>> RULE: an index that fails is not walked and sent again at every answer. After a day, or by hand.
    if (due && (byHand || claimSlot(projectId, "indexTriedAt", DAY_MS, env))) {
      if (!news) shown = await sentLater({ api, cfg, projectId, since: known.indexedAt });
      if (!shown) { await pushIndex({ api, cfg, env, root, projectId, changedOnly: true, onPhase }); return { sent: "index", bench: !!facet }; }
      // Without a mark nobody knows what changed here. So what is here now counts as sent, and only news go up from here on.
      if (facet) mark ??= benchMark(facet);
      note(env, projectId, root, { phd: agentVersion(), ...(facet && { bench: mark, own: ownApps(facet), app: known.frappeApp ?? null }) });
      updateState((s) => { delete projectState(s, projectId).indexTriedAt; }, env);
    }
    if (!facet || mark === benchMark(facet)) return { sent: null, ...(shown && { shown }) };
    // Nor a list that the dashboard refuses, as for a project in the Bin. One that only got lost goes with the next look.
    if (!byHand && Date.now() - Date.parse(known.refusedAt) < DAY_MS) return { sent: null };
    try { await pushBench({ api, cfg, env, root, projectId, facet }); }
    catch (e) { if (!passing(e) && !hopeless(e)) updateState((s) => { projectState(s, projectId).refusedAt = new Date().toISOString(); }, env); throw e; }
    if (!due || shown) appsTold(env, projectId, facet);
    return { sent: "list" };
  } finally { clearInterval(beat); lock.release(); }
}

/**
 * What only a person decides about a bench: `{ bench, what }`, or null. `phd` says it and names the command, `phd link --all`.
 * >>> RULE: nothing of it is done from here. A file of a person's repository is changed when that person says yes, and passwords that are in
 * Git already need more than a command.
 */
export async function openPoints(root, projectId, cfg, env) {
  const bench = await benchOf(root, projectId, cfg, env);
  if (!bench) return null;
  // on a branch from before the link `phd link --all` writes nothing, so it is not named there. The other branch has these lines
  const [passwords, lets] = await Promise.all([passwordsInGit(bench), !onlyOnBranch(ownLink(bench, cfg, env)) && takesTooMuch(bench)]);
  // without `env`: it is about the file that lies in the folder of the app
  const left = appFolders(bench).filter((app) => ownLink(app, cfg)?.project === projectId).map((app) => printable(path.basename(app)));
  const what = [
    passwords.length ? "passwords of this bench are in its Git repository" : lets && "the Git repository of this bench does not leave out its passwords",
    left.length && `${left.join(", ")} ${left.length === 1 ? "has a .phd.json that is" : "have a .phd.json each that is"} left over from an older phd`,
  ].filter(Boolean).join(", and ");
  return what ? { bench, what } : null;
}

/** The new services of one linked folder (`newServices`), in words. Null: none, or the folder cannot be looked through. `phd link --all` says why. */
export async function newIn({ root, projectId, cwd = root, cfg, env, links, forCwd }) {
  const rels = await newServices(root, { cfg, env, links, forCwd }).catch((e) => { debug("new services:", e?.message); return []; });
  if (!rels.length) return null;
  const product = printable(readState(env).projects[projectId]?.name ?? path.basename(root)), one = rels.length === 1;
  const here = rels.find((rel) => holds(path.join(root, rel), cwd));
  return {
    root, projectId,
    // not "has no project": the dashboard can have one for this repository, from another computer (#card1717)
    what: `${listed(rels.map((rel) => printable(rel)))} ${one ? "is" : "are"} new in ${product} and ${one ? "is" : "are"} not linked on this computer yet`,
    here: here && `this folder is not linked on this computer yet. What is written here goes to ${product}`,
    note: here && `${printable(here)} is new in ${product} and is not linked on this computer yet. Cards, log entries and memory that you write here go to ${product}. Tell the person, and offer to run phd link --all --check in ${printable(root)} and to show them that plan. It changes nothing. To link the folder, the person runs phd link --all there and answers. Never answer y for them, and never use --yes.`,
  };
}

/**
 * A service that came into a linked product later (#card1715), asked from any folder in it: for the person `what`, or `here` when `cwd` is
 * in the new folder, and `note` for Claude there. Or null. It never rejects. `quiet(projectId)`: was the person told already today? Then only
 * the folder of `cwd` counts, for Claude's note, and Git is not asked about the others.
 * >>> RULE: nothing is linked from here. A project, a Git repository and a connection are made when the person says yes.
 */
export async function laterServices({ root, cwd = root, cfg, env, links, quiet = () => false }) {
  for (let dir = root; ;) {
    const { link } = activeLink(dir, cfg, env);
    if (!link) return null;
    const found = await newIn({ root: link.root, projectId: link.project, cwd, cfg, env, links, forCwd: quiet(link.project) ? cwd : null });
    dir = path.dirname(link.root);
    if (found || dir === link.root) return found;
  }
}
/** What a person does about it. The command shows the plan first and asks. */
export const linkNew = ({ root }) => `Run phd link --all in ${printable(root)}. It shows what it would do first`;
