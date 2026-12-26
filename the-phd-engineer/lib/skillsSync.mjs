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
 *   2. its marker names an older version, and all the library changed since is in this folder too;
 *   3. its marker names an older version, and nothing here was changed since;
 *   4. the folder is exactly the published version;
 *   5. the folder is exactly a version that was published before (an old copy phd never installed);
 *   6. every published file is here, beside files of the person's own;
 *   7. this folder was sent from here, and that version is the published one now;
 *   8. its marker names an older version, and files here were changed since.
 * With an answer the rest is plain: only the library moved → download. Only the folder moved → send.
 * Both moved → stop. With no answer, stop too: nobody can say which side is the newer one.
 *
 * >>> WHY 3 and 5 come before 6: a new version may only DROP a file. An untouched older copy then
 * holds every published file and one more. By 6 it would be up to date with "a file of your own",
 * and the dropped file would stay for ever.
 *
 * >>> WHY 2 comes before 3: what was sent from here and then published leaves the marker one version
 * behind. By 3 the run would be spent on moving the marker: `--add` sent nothing and advised itself,
 * and `--delete` stopped at "changed on both sides" because of this computer's own change.
 *
 * >>> WHY 7 needs a note on this machine (`state.json`, `skillsSent`): a version that was sent waits
 * for the owner, and the marker must not change until it is published. A marker that named a WAITING
 * version would make the next update replace the edits with the older published files.
 * The usual way of working passes through it: send, go on editing, the owner publishes, send again.
 * Losing the note costs one question ("no answer" above), never a file.
 *
 * >>> RULE (nothing is lost, on either side): a file here is replaced only when its bytes are the
 * library's own. A version is only ever ADDED to the library, and it waits for the owner's click.
 * Two changes that meet stop the command, with the files of each side named.
 *
 * >>> RULE (what a person did not say, phd does not assume):
 *   · A file somebody put into an installed skill is theirs. It is sent only with `add`, or when `add` names it:
 *     what Claude wrote may go, a note of the person's beside it stays here and is reported.
 *     Said once is enough: what a version sent from here brought in goes with the next one too, while that version
 *     waits for the owner (`stillWaiting`). The owner publishes the newest version, and it must not lack the first file.
 *   · A library file that is missing here is put back. It leaves the skill only with `remove`.
 * A skill that is only here is sent whole: that is how a skill gets into the library.
 */
import { lstatSync } from "node:fs";
import path from "node:path";
import { ApiError } from "./api.mjs";
import { sameDashboard } from "./config.mjs";
import { printable } from "./log.mjs";
import { checkSkillName, isSha256, liteSkips, manifestDigest, SKILL_MARKER_FILE, skillPathKey } from "./skillPaths.mjs";
import { applySkill, fetchFiles, fetchManifest, markerFor, readMarker, Refused, writeMarker } from "./skillsLibrary.mjs";
import { listFolder, PushRefused, pushSkill, skillMdProblems, skillText } from "./skillsPush.mjs";
import { readState, updateState } from "./state.mjs";

const BUNDLED_MARK = ".phd-bundled";          // lib/install.mjs: a skill `phd setup` put here
const SENT_KEPT = 300, EARLIER_KEPT = 30;

const there = (file) => { try { return lstatSync(file); } catch (e) { if (e?.code === "ENOENT") return null; throw new Refused(`cannot be read (${e?.code ?? "error"})`); } };

/**
 * Remember which version a folder was sent as. Called after every push, also `phd skills push <folder>`.
 * `dropped`: the library's files this version leaves out. What the folder was sent as before is kept beside it
 * (`earlier`), or a person's own second-last version is shown to them as somebody else's (#card1437).
 * >>> RULE: never throws. The version is in the library by now, and losing this note costs one question. An
 * error from here made a finished upload look like a failed one.
 */
export function rememberSent(env, folder, { library, name, digest, label, seq, dropped = [] }) {
  try {
    updateState((s) => {
      const all = s.skillsSent && typeof s.skillsSent === "object" && !Array.isArray(s.skillsSent) ? s.skillsSent : {};
      const earlier = sentBefore(all[folder], { library, name }).filter((d) => d !== digest).slice(0, EARLIER_KEPT);
      all[folder] = { library, name, digest, label, seq, dropped, earlier, at: new Date().toISOString() };
      s.skillsSent = Object.fromEntries(Object.entries(all).sort((a, b) => String(b[1]?.at).localeCompare(String(a[1]?.at))).slice(0, SENT_KEPT));
    }, env);
  } catch { /* the rule above */ }
}

/** The version this folder was last sent as from here, or null. */
export function lastSent(env, folder, { library, name }) {
  const v = readState(env).skillsSent?.[folder];
  return v && v.name === name && isSha256(v.digest) && sameDashboard(v.library, library) ? { ...v, all: new Set(sentBefore(v, { library, name })) } : null;
}

/** The digests of every version one note of `skillsSent` knows of, the last one first. */
function sentBefore(v, { library, name }) {
  if (!v || v.name !== name || !isSha256(v.digest) || !sameDashboard(v.library, library)) return [];
  return [v.digest, ...(Array.isArray(v.earlier) ? v.earlier.filter(isSha256) : [])];
}

/** The folder as phd may use it: its marker (null when it has none that counts). Null: there is no folder. */
function folderNow(dir, name, library) {
  const st = there(dir);
  if (!st) return null;
  if (st.isSymbolicLink()) throw new Refused("that folder is a symbolic link (phd never writes through a link). To send what it points at: phd skills push <the real folder>");
  if (!st.isDirectory()) throw new Refused("a file with that name is in the way");
  if (there(path.join(dir, BUNDLED_MARK))) throw new Refused(`phd setup installed this skill and keeps it current. To make it your own, delete ${BUNDLED_MARK} in its folder, then run this again`);
  const marker = readMarker(dir);
  if (!marker && there(path.join(dir, SKILL_MARKER_FILE))) throw new Refused(`its ${SKILL_MARKER_FILE} is damaged, so phd cannot tell which version this folder came from. Delete that file and run this again: phd then compares the files themselves`);
  // a folder copied from an installed skill to start a new one carries the other skill's marker
  if (marker?.name !== name) return { marker: null };
  if (!sameDashboard(marker.library, library)) throw new Refused("it was installed from another dashboard");
  return { marker };
}

/**
 * Every version of the skill, newest first, with its state — to recognise a folder, never to install.
 * >>> WHY without `published=1`, against the rule in skillsLibrary.mjs: that rule is about files. This
 * reads names and digests only, and has to know what waits: "you already sent this" is the most
 * common answer of the command. A caller who may only read is shown the published version alone.
 */
async function everyVersion(api, name) {
  let r;
  try { r = await api.get(`/api/skills/${name}`); }
  catch (e) { if (e instanceof ApiError && e.status === 404) return []; throw e; }
  return (Array.isArray(r?.versions) ? r.versions : [])
    .filter((v) => Number.isSafeInteger(v?.seq) && v.seq > 0 && isSha256(v.digest))
    .map((v) => ({ seq: v.seq, digest: v.digest, state: v.state, wasPublished: typeof v.publishedAt === "string", label: typeof v.label === "string" && v.label ? printable(v.label).slice(0, 40) : `v${v.seq}` }))
    .sort((a, b) => b.seq - a.seq);
}

const byKey = (files) => new Map(files.map((f) => [skillPathKey(f.path), f]));
const filesOf = (marker) => Object.entries(marker.files).map(([p, sha256]) => ({ path: p, sha256 }));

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
 *   added: STOPPED, files here are not part of the skill (`add` sends them) · both: STOPPED, both sides
 *   changed · unknown: STOPPED, no common version · gone: no longer published there · nowhere: on
 *   neither side · refused: STOPPED, `why` says it
 * @property {boolean} [pending]   `check`: this is what would happen; nothing was done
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
 * @param {boolean | Set<string>} [o.add]   also send files that are here and not in the skill: all of them, or these (`skillPathKey`)
 * @param {boolean} [o.remove]   files missing here also leave the skill
 * @param {(e: { step: "compare" | "download" | "send" }) => void} [o.onProgress]
 * @returns {Promise<SyncResult & Record<string, unknown>>}
 */
export async function syncSkill({ name, note = null, check = false, add = false, remove = false, onProgress = () => {}, ...o }) {
  const n = checkSkillName(name);
  if (!n.ok) return { name: printable(String(name)).slice(0, 64), outcome: "refused", why: n.message };
  try {
    return await bring(await look({ ...o, name, note, check, add, remove, onProgress }));
  } catch (e) {
    if (e instanceof Refused || e instanceof PushRefused) return { name, outcome: "refused", why: e.message, paths: e.paths };
    // the same for every skill: the caller says it once
    if (!(e instanceof ApiError) || e.code === "network" || e.code === "timeout" || e.status === 401 || e.status === 403) throw e;
    if (e.code === "sha_mismatch") return { name, outcome: "refused", why: "a file changed while it was being sent. Run this again when nothing is writing to that folder" };
    const reasons = Array.isArray(e.body?.reasons) ? e.body.reasons.filter((x) => typeof x === "string") : [];
    return { name, outcome: "refused", why: typeof e.body?.error === "string" ? e.body.error : e.message, ...(reasons.length ? { reasons } : {}) };
  }
}

/** Both sides of one skill, read and not changed: `c` in every function below. */
async function look(o) {
  const { api, name } = o, dir = path.join(o.root, name);
  const held = folderNow(dir, name, api.url);
  o.onProgress({ step: "compare" });
  const found = await fetchManifest(api, name);
  const pub = found.gone ? null : found, marker = held?.marker ?? null;
  const folder = held && (pub || !marker) ? listFolder(dir) : { files: [], skipped: [] };
  let every;                                                    // asked once, and only when a decision needs it
  return {
    ...o, dir, held, marker, pub, folder, here: byKey(folder.files), theirs: byKey(pub?.files ?? []), sent: lastSent(o.env, dir, { library: api.url, name }),
    versions: async () => (every ??= await everyVersion(api, name)),
  };
}

/** Decide the direction and go there. */
async function bring(c) {
  const { name, pub, marker, check, add, remove } = c;
  if (!c.held) return pub ? download(c) : { name, outcome: "nowhere" };
  if (!pub) return marker ? { name, outcome: "gone", from: marker.label } : send(c, { changed: [], missing: [], added: [] });

  const from = await comesFrom(c);
  const now = from && compare(filesOf(from), c.here);
  if (now) refuseIfHidden(c, now.missing);
  const libraryMoved = from?.digest !== pub.digest;
  const folderMoved = from && libraryMoved && (edits(c, from).length > 0 || (remove && now.missing.length > 0));
  if (!from || folderMoved) {
    const mine = await exactly(c);                              // these very files may be known already
    if (mine?.state === "pending" || mine?.state === "rejected") return { ...known(c, mine), to: pub.label };
    return from ? { name, outcome: "both", from: from.label, to: pub.label, here: now, there: between(c, from) }
      : { name, outcome: "unknown", to: pub.label, ...compare(pub.files, c.here) };
  }
  if (!check && from !== marker) writeMarker(c.dir, from);
  if (libraryMoved) return { ...(await download(c, from)), missing: now.missing };

  const { changed, missing, added } = now;
  c.waits = added.length ? await stillWaiting(c) : null;
  const joined = joining(c, added), own = added.filter((p) => !joined.includes(p));
  const settled = !!c.waits && nextVersion(c, now).digest === c.waits.digest;       // all there is to send waits for the owner already
  const toSend = !settled && (changed.length > 0 || (remove && missing.length > 0) || joined.length > 0);
  // >>> WHY a new file stops everything, before one file moves: SKILL.md may already name it, and a
  // version whose guide points at a file that stayed behind is worse than none.
  if (toSend && own.length && !add) return { name, outcome: "added", to: pub.label, ...now, added: own };
  const restored = remove ? [] : missing;
  if (restored.length && !check) await putBack(c, restored);
  if (toSend) return { ...(await send(c, now)), ...(restored.length ? { restored } : {}) };
  if (restored.length) return { name, outcome: "restored", to: pub.label, paths: restored, added: own, ...would(c) };
  if (settled) return { ...known(c, c.waits), added: own };
  return { name, outcome: "same", to: pub.label, recorded: from !== marker, added };
}

const would = (c) => (c.check ? { pending: true } : {});

/** Those of the files that are here and not in the skill which this call may send: what `add` says, and what waits for the owner already. */
const joining = ({ add, waits }, added) => added.filter((p) => { const key = skillPathKey(p); return (add instanceof Set ? add.has(key) : add) || !!waits?.files.has(key); });

/**
 * The newest version sent from this folder that waits for the owner, with its files. Null: none does.
 * A version the owner turned down or passed over says nothing about what may be sent.
 */
async function stillWaiting(c) {
  if (!c.sent || c.sent.digest === c.pub.digest) return null;
  const v = (await c.versions()).find((x) => x.state === "pending" && x.seq > c.pub.seq && c.sent.all.has(x.digest));
  const m = v && await fetchManifest(c.api, c.name, { seq: v.seq });
  return m && !m.gone && m.digest === v.digest ? { ...v, files: new Set(m.files.map((f) => skillPathKey(f.path))) } : null;
}

/** The library's version with exactly the files of this folder, whatever became of it. */
async function exactly(c) {
  const mine = manifestDigest(c.name, c.folder.files);
  return (await c.versions()).find((v) => v.digest === mine);
}

/** Which version of the library this folder comes from, as a marker (the list at the top). Null: nobody can say. */
async function comesFrom(c) {
  const { api, name, pub, marker, here } = c;
  if (marker?.digest === pub.digest) return marker;
  // a lite install leaves the large files in the cloud: that one of them is not here says nothing
  const wanted = marker?.lite ? pub.files.filter((f) => !liteSkips(f) || here.has(skillPathKey(f.path)) || f.path in marker.files) : pub.files;
  const published = markerFor({ library: api.url, name, version: pub, files: wanted, lite: !!marker?.lite });
  if (marker && holdsAll(c, between(c, marker))) return published;
  if (marker && !edits(c, marker).length) return marker;
  const { changed, missing, added } = compare(wanted, here), complete = !changed.length && !missing.length;
  if (complete && !added.length) return published;
  // >>> RULE: only a version that WAS published counts as an old copy. "superseded" is also what the
  // library calls a request the owner passed over for a newer one: such files are a change nobody
  // accepted yet, and downloading over them would take it away without a word.
  const old = await exactly(c);
  if (old?.wasPublished) return markerFor({ library: api.url, name, version: old, files: c.folder.files });
  return complete || c.sent?.digest === pub.digest ? published : marker;
}

/** Files changed here since that version. NOT one that already holds the published bytes: an update cut short left it. */
function edits(c, marker) {
  return compare(filesOf(marker), c.here).changed.filter((p) => c.here.get(skillPathKey(p)).sha256 !== c.theirs.get(skillPathKey(p))?.sha256);
}

/** What the library changed since that version, for the person to hold against their own list. */
function between(c, marker) {
  const { changed, missing, added } = compare(filesOf(marker), c.theirs);
  return { changed, missing, added: marker.lite ? added.filter((p) => !liteSkips(c.theirs.get(skillPathKey(p)))) : added };
}

/** Is every one of the library's changes in this folder already? The files it changed or added are here with its bytes, and those it dropped are not. */
function holdsAll({ here, theirs }, { changed, missing, added }) {
  return [...changed, ...added].map(skillPathKey).every((key) => here.get(key)?.sha256 === theirs.get(key).sha256) && !missing.some((p) => here.has(skillPathKey(p)));
}

/**
 * A missing file may be there as something phd does not read: a link, or a file behind a linked folder.
 * Putting it back would write through that link, and `remove` would take it out of the skill.
 */
function refuseIfHidden(c, missing) {
  const left = c.folder.skipped.map((s) => skillPathKey(s.path));
  const hidden = missing.filter((p) => { const key = skillPathKey(p); return left.some((s) => key === s || key.startsWith(`${s}/`)); });
  if (hidden.length) throw new Refused("something phd cannot read is in the place of a library file (a link, or a file without permission)", hidden);
}

async function putBack(c, paths) {
  const r = await fetchFiles({ api: c.api, root: c.root, name: c.name, paths, onProgress: c.onProgress });
  const failed = (r.files ?? []).filter((f) => f.outcome === "skipped");
  if (r.outcome !== "fetched" || failed.length) throw new Refused(`the files missing here could not be put back: ${failed[0]?.why ?? r.why ?? r.outcome}`, failed.length ? failed.map((f) => f.path) : paths);
}

/** The library's version comes here. `as`: what the folder is known to be (left out: a new install). */
async function download(c, as = null) {
  const { api, root, name, pub, check, onProgress } = c;
  const r = await applySkill({ api, root, name, check, as, manifest: pub, onProgress });
  if (r.outcome === "skipped") return { name, outcome: "refused", why: r.why, paths: r.paths };
  // the owner published what was sent from here: the files are the same already, only the marker was behind
  if (r.outcome === "updated" && !r.written && !r.removed) return { name, outcome: "same", to: pub.label, recorded: true, added: compare(pub.files, c.here).added };
  return r;
}

/** The library's next version, seen from this folder: the published files, with what changed here in their place. */
function nextVersion({ name, pub, here, theirs, remove, ...c }, { missing, added }) {
  const next = new Map(theirs), dropped = remove ? missing : [], joined = joining(c, added), joins = new Set(joined.map(skillPathKey));
  for (const p of dropped) next.delete(skillPathKey(p));
  for (const [key, f] of here) if (!pub || joins.has(key) || next.has(key)) next.set(key, { ...f, path: next.get(key)?.path ?? f.path });
  const files = [...next.values()];
  return { next, files, digest: manifestDigest(name, files), dropped, joined };
}

/** The folder becomes the library's next version. */
async function send(c, now) {
  const { api, env, name, pub, check } = c, { changed, added } = now;
  const { next, files, digest, dropped, joined } = nextVersion(c, now);

  const guide = next.get(skillPathKey("SKILL.md"));
  if (guide?.path !== "SKILL.md") throw new Refused(dropped.length && pub ? "SKILL.md cannot leave a skill: that file is what makes a folder one" : "there is no SKILL.md at the top of that folder — that file is what makes a folder a skill");
  // the dashboard reads SKILL.md only after every file arrived: what it would refuse stops here, first
  const reasons = guide.abs ? skillMdProblems({ name, skillMd: skillText(guide), size: guide.size }) : [];
  if (reasons.length) return { name, outcome: "refused", why: "SKILL.md would not be accepted, so nothing was sent. The reasons say what to change.", reasons };

  const versions = await c.versions();
  if (versions[0]?.digest === digest) {
    // also a version whose answer was lost on the way back: from now on it is known as this folder's
    if (!check) rememberSent(env, c.dir, { library: api.url, name, ...versions[0], dropped });
    return known(c, versions[0]);
  }
  const facts = {
    name, outcome: "sent", isNew: !pub, changed, added: joined, stayed: added.filter((p) => !joined.includes(p)), removed: dropped, leftOut: c.folder.skipped,
    files: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0),
    // Somebody else's request that nobody decided yet. The Skills page shows the newest one, so the person must hear of it here.
    alsoWaiting: versions.filter((v) => v.state === "pending" && v.seq > (pub?.seq ?? 0) && !c.sent?.all.has(v.digest)).map((v) => v.label),
  };
  if (check) return { ...facts, pending: true };
  const r = await pushSkill({ api, name, note: c.note, files, onProgress: (p) => c.onProgress({ step: "send", ...p }) });
  rememberSent(env, c.dir, { library: api.url, name, digest: r.digest, label: r.label, seq: r.seq, dropped });
  if (r.unchanged) return known(c, r);
  return { ...facts, label: r.label, seq: r.seq, published: r.state === "published", flags: r.flags, sent: r.sent, sentBytes: r.sentBytes, reused: r.reused };
}

/** The library holds exactly these files already: what the owner made of them. */
function known(c, { label, state }) {
  return { name: c.name, outcome: state === "pending" ? "waiting" : state === "published" ? "same" : "unused", label, to: state === "published" ? label : c.pub?.label };
}
