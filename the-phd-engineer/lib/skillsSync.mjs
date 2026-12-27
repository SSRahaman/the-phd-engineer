/**
 * One skill, brought to the same state in this computer's skills folder and in the dashboard's
 * library, in whichever direction is needed — `phd skills sync <name>`.
 *
 * Prints nothing and asks nothing. It returns what happened; the caller finds the words.
 *
 * ## How the direction is found
 *
 * Everything hangs on one question: WHICH VERSION OF THE LIBRARY DOES THIS FOLDER COME FROM?
 * The first answer that holds is taken (`comesFrom`):
 *   1. its marker names the published version;
 *   2. its marker names another version, and all the library changed since is in this folder too;
 *   3. its marker names another version, and nothing here was changed since;
 *   4. the folder is exactly a version that is or was published (a copy phd never installed);
 *   5. every published file is here, beside files of the person's own;
 *   6. this folder was sent from here, that version is the published one now, and no later one came here since;
 *   7. its marker names another version, and files here were changed since.
 * With an answer the rest is plain: only the library moved → download. Only the folder moved → send.
 * Both moved → stop. With no answer, stop too: nobody can say which side is the newer one.
 *
 * >>> WHY 3 and 4 come before 5: a new version may only DROP a file. An untouched older copy then
 * holds every published file and one more. By 5 it would be up to date with "a file of your own",
 * and the dropped file would stay for ever.
 *
 * >>> WHY 2 comes before 3: what was sent from here and then published leaves the marker one version
 * behind. By 3 the run would be spent on moving the marker: `--add` sent nothing and advised itself,
 * and `--delete` stopped at "changed on both sides" because of this computer's own change.
 *
 * >>> WHY 6 needs the note of this computer (`skillsNote.mjs`): a marker that named a WAITING version
 * would make the next update replace the edits with the older published files, so it changes only when
 * the version is published. The usual way of working passes through it: send, go on editing, the owner
 * publishes, send again. "No later one came here": the owner may go back to a version sent from here, and
 * the text of the one they took back must not go up again as this folder's change (#card1560).
 *
 * ## What the next version holds
 *
 * The published files, with what this folder changed. And, WHILE A VERSION SENT FROM HERE WAITS FOR THE OWNER
 * (`stillWaiting`), one rule for both directions: what it brought in stays in, and what it left out stays out,
 * in the next version and on this disk. The owner publishes the newest version, so it must hold all that was agreed.
 * There is something to send when that differs from the published version and from the one that waits.
 * What this folder says itself goes first: a file it holds as published again takes the waiting change back, and that is
 * named (`undone`). When nothing is sent then, the version that goes on waiting is named (`stillWaits`): the owner may
 * publish it, and its files would come here.
 *
 * >>> RULE (nothing is lost, on either side): a file here is replaced only when its bytes are the
 * library's own. A version is only ever ADDED to the library, and it waits for the owner's click.
 * Two changes that meet stop the command, with the files of each side named.
 *
 * >>> RULE (what a person did not say, phd does not assume):
 *   · A file the skill does not have is the person's own, whoever sent the skill: it stays here and is named. It goes
 *     only with `add`, or when `add` names it. So does a file at the place of one that a small install left in the cloud,
 *     with other bytes: it is not a change to the skill's file, which the person never had (`own`, `ownAtCloud`).
 *   · A yes covers what was shown: `add` after an answer that named files sends those, not one that came later (`agreed`).
 *   · A library file that is missing here is put back. It leaves the skill only with `remove`.
 * A folder that was never sent goes whole when a person asks for it (`whole`): that is how a skill gets into the library. A file in it that looks like a key stops that.
 * Claude's save asks for less: what it wrote, and what the library has seen.
 *
 * >>> RULE: names that differ only in capital letters are one file, everywhere here (`skillPathKey`).
 */
import { lstatSync } from "node:fs";
import path from "node:path";
import { ApiError } from "./api.mjs";
import { sameDashboard } from "./config.mjs";
import { printable } from "./log.mjs";
import { checkSkillName, liteSkips, manifestDigest, SKILL_MARKER_FILE, skillPathKey } from "./skillPaths.mjs";
import { applySkill, everyVersion, fetchFiles, fetchManifest, markerFor, readMarker, Refused, WAY, writeMarker } from "./skillsLibrary.mjs";
import { asKeys, lastSent, rememberSent, rememberTold, rememberTrying, told, tried } from "./skillsNote.mjs";
import { isNeverRead } from "./codemap/engine/secrets.mjs";
import { listFolder, MOVED, PushRefused, pushSkill, skillMdProblems, skillText } from "./skillsPush.mjs";

const BUNDLED_MARK = ".phd-bundled";          // lib/install.mjs: a skill `phd setup` put here

const there = (file) => { try { return lstatSync(file); } catch (e) { if (e?.code === "ENOENT") return null; throw new Refused(`cannot be read (${e?.code ?? "error"})`, [], WAY.read); } };

/** The folder as phd may use it: its marker (null when it has none that counts). Null: there is no folder. */
function folderNow(dir, name, library) {
  const st = there(dir);
  if (!st) return null;
  if (st.isSymbolicLink()) throw new Refused("that folder is a symbolic link (phd never writes through a link). To send what it points at: phd skills push <the real folder>");
  if (!st.isDirectory()) throw new Refused("a file with that name is in the way", [], WAY.move);
  if (there(path.join(dir, BUNDLED_MARK))) throw new Refused(`phd setup installed this skill and keeps it current. To make it your own, delete ${BUNDLED_MARK} in its folder, then run this again`);
  const marker = readMarker(dir);
  if (!marker && there(path.join(dir, SKILL_MARKER_FILE))) throw new Refused(`its ${SKILL_MARKER_FILE} is damaged, so phd cannot tell which version this folder came from. Delete that file and run this again: phd then compares the files themselves`);
  // a folder copied from an installed skill to start a new one carries the other skill's marker
  if (marker?.name !== name) return { marker: null };
  if (!sameDashboard(marker.library, library)) throw new Refused("it was installed from another dashboard", [], `To use it with this dashboard, delete ${SKILL_MARKER_FILE} in its folder, then run this again`);
  return { marker };
}

const byKey = (files) => new Map(files.map((f) => [skillPathKey(f.path), f]));
const filesOf = (marker) => Object.entries(marker.files).map(([p, sha256]) => ({ path: p, sha256 }));
/** Is this file the same in both lists (`byKey`)? In neither counts as the same. */
const sameIn = (a, b, key) => a.get(key)?.sha256 === b.get(key)?.sha256;

/**
 * What a folder holds against a list of files. Names are compared the way macOS and Windows do
 * (`skillPathKey`): `Readme.md` and `README.md` are one file there.
 * @param {{ path: string, sha256: string }[]} wanted
 * @param {Map<string, { path: string, sha256: string }>} here
 */
function compare(wanted, here) {
  const changed = [], missing = [], known = new Set();
  for (const f of wanted) {
    const key = skillPathKey(f.path), mine = here.get(key);
    known.add(key);
    if (!mine) missing.push(f.path);
    else if (mine.sha256 !== f.sha256) changed.push(f.path);
  }
  return { changed, missing, added: [...here].filter(([key]) => !known.has(key)).map(([, f]) => f.path) };
}

/**
 * @typedef {object} SyncResult
 * @property {string} name
 * @property {"same" | "installed" | "updated" | "restored" | "sent" | "waiting" | "unused" | "added" | "both" | "unknown" | "gone" | "nowhere" | "refused"} outcome
 *   same: nothing to do · installed, updated: the library's version came here · restored: missing files
 *   were put back · sent: a new version is in the library · waiting: these files were sent before and
 *   wait for the owner · unused: the library has them as a version the owner did not choose ·
 *   added: STOPPED, `own` files are here (`add` sends them) · both: STOPPED, both sides
 *   changed · unknown: STOPPED, no common version · gone: no longer published there · nowhere: on
 *   neither side · refused: STOPPED, `why` says it and `way` what to do
 * @property {boolean} [pending]   `check`: this is what would happen; nothing was done
 * @property {string[]} [own]      files here that the skill does not have; they stay here
 * @property {string[]} [ownAtCloud]  those of them at the place of a library file that this small install left in the cloud
 * @property {string[]} [leaving]  with `added`: missing files that `remove` takes out, once the word about the others is given
 * @property {boolean} [again]     with `updated`: one direction a run, so what is to be sent goes with the next one
 * @property {string[]} [restored]  files that were missing here and are back, beside what \`outcome\` says
 * @property {string[]} [missing]  published files that are not here, but for those a waiting version leaves out
 * @property {string[]} [gone]     files of the version that waits which are not here; they stay in the skill
 * @property {{ label: string, paths: string[] } | null} [undone]  with `sent`: what the version that waited had changed and this one has as published again
 * @property {{ label: string, paths: string[] }} [stillWaits]     nothing was sent, and a version sent from here waits that is not what this folder holds
 */

/**
 * Bring one skill to the same state here and in the library.
 *
 * @param {object} o
 * @param {ReturnType<import("./api.mjs").createApi>} o.api
 * @param {NodeJS.ProcessEnv} o.env
 * @param {string} o.root        the skills folder. It may be missing when `check` is on
 * @param {string} o.name
 * @param {string | null} [o.note]   what a version that is sent says about itself
 * @param {boolean} [o.check]    say what would happen; change nothing, send nothing
 * @param {boolean | Set<string>} [o.add]     files that are here and not in the skill go too: all that an answer named (or all, when none did), or these (`skillPathKey`)
 * @param {boolean | Set<string>} [o.remove]  files missing here leave the skill: all of them, or these
 * @param {boolean} [o.whole]    a folder that was never sent goes whole. Off for Claude: then only what `add` names and the library knows
 * @param {(e: { step: "compare" | "download" | "send" }) => void} [o.onProgress]
 * @returns {Promise<SyncResult & Record<string, unknown>>}
 */
export async function syncSkill({ name, note = null, check = false, add = false, remove = false, whole = true, onProgress = () => {}, ...o }) {
  const n = checkSkillName(name);
  if (!n.ok) return { name: printable(String(name)).slice(0, 64), outcome: "refused", why: n.message };
  let c;
  try {
    c = await look({ ...o, name, note, check, add, remove, whole, onProgress });
    const r = await bring(c);
    if (r.own && !check) keepTold(c, r);
    return r;
  } catch (e) {
    const refused = (why, more) => ({ name, outcome: "refused", why, ...(c?.restored ? { restored: c.restored } : {}), ...more });
    if (e instanceof Refused || e instanceof PushRefused) return refused(e.message, { paths: e.paths, way: e.way });
    // the same for every skill: the caller says it once
    if (!(e instanceof ApiError) || e.code === "network" || e.code === "timeout" || e.status === 401 || e.status === 403) throw e;
    if (e.code === "sha_mismatch") return refused(MOVED.why, { way: MOVED.way });
    const said = typeof e.body?.error === "string" ? e.body.error : null;
    if (e.status >= 500) return refused(`the dashboard could not answer (${said ?? e.status})`, { way: "Try again in a moment: what has arrived is not sent twice" });
    const reasons = Array.isArray(e.body?.reasons) ? e.body.reasons.filter((x) => typeof x === "string") : [];
    // a skill written here has no marker until the first sync after it was published, so it never gets to "gone" (#card1561)
    if (e.status === 409 && /was deleted/.test(said ?? "")) return refused(said.replace(/\.$/, ""), { way: "Your copy stays where it is. The owner brings the skill back within 30 days: Skills on the dashboard, then Deleted, then Restore. Then run this again" });
    return refused(said ?? e.message, reasons.length ? { reasons } : {});
  }
}

/**
 * What this answer names is what the next yes covers. While nothing was sent, a file that was agreed before stays agreed:
 * forgotten, two runs would ask about each other's files for ever. A file Claude wrote counts as such until it was sent.
 */
function keepTold({ env, dir, library, name, told: before, joined }, { outcome, own }) {
  const named = outcome === "sent" ? own : [...new Set([...own, ...joined])], open = asKeys(named);
  rememberTold(env, dir, { library, name }, { named, written: before.written.filter((p) => open.has(skillPathKey(p))) });
}

/** Both sides of one skill, read and not changed: `c` in every function below. */
async function look(o) {
  const { api, env, name } = o, dir = path.join(o.root, name), library = api.url;
  const held = folderNow(dir, name, library);
  o.onProgress({ step: "compare" });
  const found = await fetchManifest(api, name);
  const pub = found.gone ? null : found, marker = held?.marker ?? null;
  const folder = held && (pub || !marker) ? listFolder(dir) : { files: [], skipped: [] };
  let every;                                                    // asked once, and only when a decision needs it
  const c = {
    ...o, dir, library, held, marker, pub, folder, here: byKey(folder.files), theirs: byKey(pub?.files ?? []),
    sent: lastSent(env, dir, { library, name }), told: told(env, dir, { library, name }),
    versions: async () => (every ??= await everyVersion(api, name)),
  };
  return { ...c, sent: (await arrived(c)) ?? c.sent };
}

/** A version whose answer was lost on the way back. As soon as the library lists it, it was sent from here like any other (#card1437). */
async function arrived({ env, dir, library, name, check, sent, told: before, versions }) {
  const which = { library, name }, last = tried(env, dir, which), v = last && (await versions()).find((x) => x.digest === last.digest);
  if (!v) return null;
  const note = { ...last, label: v.label, seq: v.seq };
  if (!check) { rememberSent(env, dir, { ...which, ...note }); rememberTold(env, dir, which, before); }
  return { ...note, all: new Set([v.digest, ...(sent?.all ?? [])]) };
}

/** Decide the direction and go there. */
async function bring(c) {
  const { name, pub, marker, check } = c;
  if (!c.held) return pub ? download(c) : { name, outcome: "nowhere" };
  if (!pub && marker) return { name, outcome: "gone", from: marker.label };
  c.waits = await stillWaiting(c);
  const from = pub ? await comesFrom(c) : null;
  if (pub && !from) return stop(c, null);
  const s = await standing(c, from), names = { own: s.own, ownAtCloud: s.ownAtCloud, missing: s.missing, gone: s.gone };
  c.joined = s.joined;
  refuseIfHidden(c, [...new Set([...s.missing, ...s.gone, ...s.leaving])]);
  const libraryMoved = !!pub && from.digest !== pub.digest;
  if (libraryMoved && (edits(c, from).length || s.leaving.length)) return stop(c, from);
  if (pub && !check && from !== marker) writeMarker(c.dir, from);
  // one direction a run: nothing is sent now, and a yes that came with it (`add`) is used up
  if (libraryMoved) {
    const own = [...s.own, ...s.joined];
    return { ...(await download(c, from)), ...names, own, ownAtCloud: own.filter((p) => c.theirs.has(skillPathKey(p))), again: !!(s.joined.length || (c.add && s.own.length) || c.waits?.brought.length || c.waits?.out.length) };
  }

  const next = nextVersion(c, s), settled = next.digest === c.waits?.digest, toSend = !settled && next.digest !== pub?.digest;
  // >>> WHY a new file stops everything, before one file moves: SKILL.md may already name it, and a version whose
  // guide points at a file that stayed behind is worse than none. In a folder that was never sent, each file is one.
  if (toSend && s.own.length && (!c.add || c.neverSent)) return { name, outcome: "added", isNew: !pub, to: pub?.label, leaving: s.leaving, ...names };
  const problem = toSend && guideProblem(c, next);
  if (problem) return problem;
  const restored = s.missing.filter((p) => !s.leaving.includes(p));
  if (restored.length && !check) { await putBack(c, restored); c.restored = restored; }
  const still = c.waits && !settled ? { stillWaits: { label: c.waits.label, paths: next.unlikeWaiting } } : {};
  if (toSend) {
    const r = await send(c, next);
    return { ...r, ...names, ...(r.outcome === "sent" ? {} : still), ...(restored.length ? { restored } : {}) };
  }
  if (restored.length) return { name, outcome: "restored", to: pub.label, paths: restored, ...names, ...still, ...would(c) };
  if (settled) {
    // a note from before 0.3.6 has no lists, and an update goes by the note alone: it put back what that version leaves out
    if (!check && !c.sent.dropped) rememberSent(c.env, c.dir, { library: c.library, name, ...c.waits, dropped: c.waits.out });
    return { ...(await known(c, c.waits)), ...names };
  }
  return { name, outcome: "same", to: pub.label, recorded: from !== marker, ...names, ...still };
}

const would = (c) => (c.check ? { pending: true } : {});

/** Both sides moved, or nobody can say where the folder comes from (`from`: null). Nothing is touched. */
async function stop(c, from) {
  const { name, pub, here } = c, mine = await exactly(c);       // these very files may be known already
  if (mine?.state === "pending" || mine?.state === "rejected") return { ...(await known(c, mine)), to: pub.label, behind: true };
  return from ? { name, outcome: "both", from: from.label, to: pub.label, here: compare(filesOf(from), here), there: between(c, from) }
    : { name, outcome: "unknown", to: pub.label, ...compare(pub.files, here) };
}

/** The files of any version, to compare names and bytes with, never to install. Null: the dashboard named another one. */
async function filesOfVersion(c, v) {
  const m = await fetchManifest(c.api, c.name, { seq: v.seq });
  return !m.gone && m.digest === v.digest ? byKey(m.files) : null;
}

/**
 * The newest version sent from this folder that waits for the owner. `changes`: files in which it differs from the published
 * version. `brought`: those it adds to the skill or changes in it. `out`: those it leaves out, which are not here either. Null: none waits.
 * A version the owner turned down or passed over says nothing about what may be sent.
 */
async function stillWaiting(c) {
  const { sent, pub, here, theirs } = c;
  if (!sent || sent.digest === pub?.digest) return null;
  const v = (await c.versions()).find((x) => x.state === "pending" && x.seq > (pub?.seq ?? 0) && sent.all.has(x.digest));
  const files = v && await filesOfVersion(c, v);
  if (!files) return null;
  // >>> WHY by the note and not by the file list alone: somebody else's version may have been published since this one was
  // sent. A file that came with it is not "left out" here, and one that it dropped or changed was not "brought in".
  // A note from before 0.3.6 has no lists: then what is here counts as brought, and only an unchanged folder says what it left out.
  const brought = sent.brought === true ? files.keys() : Array.isArray(sent.brought) ? asKeys(sent.brought) : [...here.keys()].filter((key) => !theirs.has(key));
  const out = sent.dropped ? asKeys(sent.dropped) : manifestDigest(c.name, c.folder.files) === v.digest ? theirs.keys() : [];
  const changes = [...new Set([...brought, ...out])].filter((key) => !sameIn(files, theirs, key));
  return { ...v, files, changes, brought: changes.filter((key) => files.has(key)), out: changes.filter((key) => !files.has(key) && !here.has(key)) };
}

/**
 * Which files the skill does not have may go with the next version? What the caller's yes covers. For a skill that nobody
 * published yet also what the library has seen of it, and a folder that was never sent goes whole when a person asks.
 * >>> RULE (#card1580): a file that looks like a key is not part of that whole. The person named the skill, and `id_rsa`
 * went with it under "6 files". It takes a yes that saw its name.
 */
async function agreed(c) {
  const { add, whole } = c, shown = asKeys([...c.told.written, ...c.told.named]);
  const yes = (key) => (add instanceof Set ? add.has(key) : add && (!shown.size || shown.has(key)));
  if (c.pub || c.waits) return yes;
  const versions = await c.versions(), mine = versions.find((v) => c.sent?.all.has(v.digest));
  c.seen = versions.length ? await filesOfVersion(c, mine ?? versions[0]) : null;
  c.neverSent = !mine;
  return (key) => yes(key) || (mine ? !!c.seen?.has(key) : (whole && !isNeverRead(key) && (!shown.size || shown.has(key))) || c.seen?.get(key)?.sha256 === c.here.get(key).sha256);
}

/**
 * The folder held against the skill as it stands: the published files, with what a waiting version changes in it.
 * changed: files of the skill with other bytes here · leaving: what `remove` takes out now · joined: files the skill does
 * not have and which may go · missing, gone, own, ownAtCloud: see SyncResult
 */
async function standing(c, from) {
  const { pub, here, theirs, waits, remove } = c, brought = new Set(waits?.brought), out = new Set(waits?.out);
  const listed = byKey(from ? filesOf(from) : []), { changed, missing: absent } = compare([...listed.values()], here);
  // >>> WHY a file whose change waits is not "missing": put back, it would be the published one, and the next version would undo that change
  const missing = absent.map((p) => [skillPathKey(p), p]).filter(([key]) => !out.has(key) && !brought.has(key)).map(([, p]) => p);
  const waiting = compare([...brought].map((key) => waits.files.get(key)), here).missing;
  // what is here and neither the skill's nor a waiting version's: the bytes of a library file count as that file
  const more = [...here].filter(([key, f]) => !listed.has(key) && !brought.has(key) && theirs.get(key)?.sha256 !== f.sha256);
  const may = await agreed(c), pathsOf = (entries) => entries.map(([, f]) => f.path), own = pathsOf(more.filter(([key]) => !may(key)));
  const leaves = (p) => (remove instanceof Set ? remove.has(skillPathKey(p)) : remove);
  return {
    changed: pub ? changed : compare([...(waits?.files ?? c.seen ?? []).values()], here).changed, missing,
    gone: waiting.filter((p) => !leaves(p)), leaving: [...missing, ...waiting].filter(leaves),
    own, joined: pathsOf(more.filter(([key]) => may(key))), ownAtCloud: own.filter((p) => theirs.has(skillPathKey(p))),
  };
}

/** The library's next version, seen from this folder: the published files, what waits, and this folder's bytes in their place. */
function nextVersion(c, { own, leaving, changed }) {
  const { name, pub, here, theirs, waits } = c, next = new Map(theirs), stays = asKeys(own);
  for (const key of waits?.brought ?? []) next.set(key, waits.files.get(key));
  for (const key of [...(waits?.out ?? []), ...asKeys(leaving)]) next.delete(key);
  for (const [key, f] of here) if (!stays.has(key)) next.set(key, { ...f, path: next.get(key)?.path ?? f.path });
  const files = [...next.values()], isChange = asKeys(changed), before = pub ? theirs : waits?.files ?? c.seen;
  const was = waits?.files ?? new Map(), named = (keys) => keys.map((key) => (was.get(key) ?? next.get(key) ?? theirs.get(key)).path);
  // beside the edits of this folder: a change that waits and is not here, or the person's file for one in the cloud
  const news = [...next].filter(([key]) => !isChange.has(key) && !sameIn(next, theirs, key)), inPlace = news.filter(([key]) => theirs.has(key));
  return { files, digest: manifestDigest(name, files), guide: next.get(skillPathKey("SKILL.md")),
    changed: [...changed, ...inPlace.map(([, f]) => f.path)],
    undone: named((waits?.changes ?? []).filter((key) => sameIn(next, theirs, key))),
    unlikeWaiting: named([...new Set([...was.keys(), ...next.keys()])].filter((key) => !sameIn(was, next, key))),
    added: news.filter(([key]) => !before?.has(key)).map(([, f]) => f.path),
    replaced: inPlace.filter(([key]) => here.has(key)).map(([, f]) => f.path),
    removed: [...theirs].filter(([key]) => !next.has(key)).map(([, f]) => f.path) };
}

/** The library's version with exactly the files of this folder, and those a small install left in the cloud, whatever became of it. */
async function exactly({ name, pub, marker, folder, here, versions }) {
  const listed = asKeys(Object.keys(marker?.files ?? {})), away = ({ path: p }) => !here.has(skillPathKey(p)) && !listed.has(skillPathKey(p));
  const mine = manifestDigest(name, [...folder.files, ...(marker?.lite ? pub.files.filter((f) => liteSkips(f) && away(f)) : [])]);
  return (await versions()).find((v) => v.digest === mine);
}

/** Which version of the library this folder comes from, as a marker (the list at the top). Null: nobody can say. */
async function comesFrom(c) {
  const { api, name, pub, marker, here } = c;
  if (marker?.digest === pub.digest) return marker;
  // a small install leaves the large files in the cloud: one of them counts as here only when it was fetched by name (`kept`), or when it has the library's bytes
  const kept = asKeys(marker?.kept), inCloud = (f) => { const key = skillPathKey(f.path); return !!marker?.lite && liteSkips(f) && !kept.has(key) && here.get(key)?.sha256 !== f.sha256; };
  const wanted = pub.files.filter((f) => !inCloud(f));
  const published = markerFor({ library: api.url, name, version: pub, files: wanted, lite: !!marker?.lite });
  if (marker && holdsAll(c, between(c, marker), inCloud)) return published;
  if (marker && !edits(c, marker).length) return marker;
  // >>> RULE: only a version that WAS published counts as an old copy. "superseded" is also what the
  // library calls a request the owner passed over for a newer one: such files are a change nobody
  // accepted yet, and downloading over them would take it away without a word.
  const old = await exactly(c);
  if (old?.wasPublished) return old.digest === pub.digest ? published : markerFor({ library: api.url, name, version: old, files: c.folder.files, lite: !!marker?.lite });
  const { changed, missing } = compare(wanted, here), complete = !changed.length && !missing.length;
  return complete || (c.sent?.digest === pub.digest && !(marker?.seq > pub.seq)) ? published : marker;
}

/** Files changed here since that version. NOT one that already holds the published bytes: an update cut short left it. */
function edits(c, marker) {
  return compare(filesOf(marker), c.here).changed.filter((p) => c.here.get(skillPathKey(p)).sha256 !== c.theirs.get(skillPathKey(p))?.sha256);
}

/** What the library changed since that version, for the person to hold against their own list. `renamed`: only the capital letters of a name. */
function between(c, marker) {
  const { changed, missing, added } = compare(filesOf(marker), c.theirs);
  const renamed = Object.keys(marker.files).filter((p) => (c.theirs.get(skillPathKey(p))?.path ?? p) !== p).map((p) => c.theirs.get(skillPathKey(p)).path);
  return { changed, missing, renamed, added: marker.lite ? added.filter((p) => !liteSkips(c.theirs.get(skillPathKey(p)))) : added };
}

/**
 * Is every one of the library's changes in this folder already? The files it changed or added are here with its bytes and its names, and those
 * it dropped are not. A file that is not here and has become a large one stays in the cloud: nothing of it is to come.
 */
function holdsAll({ here, theirs }, { changed, missing, added, renamed }, inCloud) {
  return [...changed, ...added].map(skillPathKey).every((key) => here.get(key)?.sha256 === theirs.get(key).sha256 || (!here.has(key) && inCloud(theirs.get(key))))
    && renamed.every((p) => here.get(skillPathKey(p))?.path === p) && !missing.some((p) => here.has(skillPathKey(p)));
}

/**
 * A missing file, of the skill or of the version that waits, may be there as something phd does not read: a link, or a file
 * behind a linked folder. Putting it back would write through that link, and `remove` would take it out of the skill.
 */
function refuseIfHidden(c, missing) {
  const left = c.folder.skipped.map((s) => skillPathKey(s.path));
  const hidden = missing.filter((p) => { const key = skillPathKey(p); return left.some((s) => key === s || key.startsWith(`${s}/`)); });
  if (hidden.length) throw new Refused("something phd cannot read is in the place of a library file (a link, or a file without permission)", hidden, WAY.move);
}

async function putBack(c, paths) {
  const r = await fetchFiles({ api: c.api, root: c.root, name: c.name, paths, onProgress: c.onProgress });
  const failed = (r.files ?? []).filter((f) => f.outcome === "skipped");
  if (r.outcome !== "fetched" || failed.length) throw new Refused(`the files missing here could not be put back: ${failed[0]?.why ?? r.why ?? r.outcome}`, failed.length ? failed.map((f) => f.path) : paths, WAY.again);
}

/** The library's version comes here. `as`: what the folder is known to be (left out: a new install). */
async function download(c, as = null) {
  const { api, root, name, pub, check, onProgress, waits } = c;
  // nor does the published text come in the place of a file whose change waits and which is not here (see `standing`)
  const r = await applySkill({ api, root, name, check, as, manifest: pub, leave: waits && { seq: waits.seq, dropped: [...waits.out, ...waits.brought] }, onProgress });
  if (r.outcome === "skipped") return { name, outcome: "refused", why: r.why, paths: r.paths, way: r.way };
  // the owner published what was sent from here: the files are the same already, only the marker was behind
  if (r.outcome === "updated" && !r.written && !r.removed && !r.renamed) return { name, outcome: "same", to: pub.label, recorded: true };
  return r;
}

/** What the dashboard would refuse about SKILL.md. It reads that file only after every other one arrived, so it is said here, first. */
function guideProblem({ name, pub }, { guide, removed }) {
  if (guide?.path !== "SKILL.md") {
    if (removed.length && pub) throw new Refused("SKILL.md cannot leave a skill: that file is what makes a folder one", [], "Run this again without --delete: it puts the file back");
    throw new Refused("there is no SKILL.md at the top of that folder — that file is what makes a folder a skill");
  }
  const reasons = guide.abs ? skillMdProblems({ name, skillMd: skillText(guide), size: guide.size }) : [];
  return reasons.length ? { name, outcome: "refused", why: "SKILL.md would not be accepted, so nothing was sent. The reasons say what to change.", reasons } : null;
}

/** The folder becomes the library's next version. */
async function send(c, { files, digest, changed, added, replaced, removed, undone }) {
  const { api, env, name, pub, check, library } = c, versions = await c.versions();
  const lists = { brought: pub ? [...changed, ...added] : true, dropped: removed };
  // the very same files are there already: as the newest version, or as one that is still open or was turned down. Not as
  // one that a later version from here has replaced: the owner publishes the newest, and it holds the other text (#card1560).
  // Also a version whose answer was lost on the way back: from now on it is known as this folder's
  const held = versions.find((v, i) => v.digest === digest && (i === 0 || (v.state === "pending" && v.seq > (c.waits?.seq ?? 0)) || v.state === "rejected"));
  if (held) {
    if (!check) rememberSent(env, c.dir, { library, name, ...held, ...lists });
    return known(c, held);
  }
  const facts = { name, outcome: "sent", isNew: !pub, changed, added, replaced, removed, leftOut: c.folder.skipped,
    undone: undone.length ? { label: c.waits.label, paths: undone } : null,
    files: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0), alsoWaiting: await alsoWaiting(c, digest) };
  if (check) return { ...facts, pending: true };
  rememberTrying(env, c.dir, { library, name }, { digest, ...lists });
  const r = await pushSkill({ api, name, note: c.note, files, onProgress: (p) => c.onProgress({ step: "send", ...p }) });
  rememberSent(env, c.dir, { library, name, digest: r.digest, label: r.label, seq: r.seq, ...lists });
  if (r.unchanged) return known(c, r);
  return { ...facts, label: r.label, seq: r.seq, published: r.state === "published", flags: r.flags, sent: r.sent, sentBytes: r.sentBytes, reused: r.reused };
}

/** Somebody else's requests that nobody decided yet. The Skills page shows the newest one, so the person must hear of it here. */
async function alsoWaiting(c, digest) {
  return (await c.versions()).filter((v) => v.state === "pending" && v.seq > (c.pub?.seq ?? 0) && v.digest !== digest && !c.sent?.all.has(v.digest)).map((v) => v.label);
}

/** The library holds exactly these files already: what the owner made of them. */
async function known(c, { label, state, digest }) {
  const outcome = state === "pending" ? "waiting" : state === "published" ? "same" : "unused";
  return { name: c.name, outcome, label, to: state === "published" ? label : c.pub?.label, ...(outcome === "waiting" ? { alsoWaiting: await alsoWaiting(c, digest) } : {}) };
}
