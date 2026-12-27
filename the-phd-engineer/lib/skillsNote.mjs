/**
 * What this computer remembers about a skill folder: `state.json` → `skillsSent`, one note for each folder.
 *
 *   library, name            which skill it is about
 *   digest, label, seq       the version the folder was last sent as · `earlier`: the digests of those before it
 *   brought, dropped         the files that version changed or added against the published one (`true`: nothing was
 *                            published, so all of it), and the published files it leaves out
 *   tried                    { digest, brought, dropped } of a version that was on its way and that nobody confirmed
 *   written                  files Claude wrote here that have not reached the library yet
 *   named                    files of the person's own that the last answer named
 *
 * >>> WHY a note: a version that was sent waits for the owner, and the folder's marker must not name it before it
 * is published. Only this computer knows which version the folder was sent as, and what somebody agreed to.
 *
 * >>> RULE: no writer here throws. The files are in the library or on the disk by then, and an error from here made
 * a finished upload look like a failed one. A lost note costs one question, never a file.
 */
import { sameDashboard } from "./config.mjs";
import { isSha256, skillPathKey } from "./skillPaths.mjs";
import { readState, updateState } from "./state.mjs";

const NOTES_KEPT = 300, EARLIER_KEPT = 30;

/** The keys of these paths (`skillPathKey`): two names that differ only in capital letters are one file. */
export const asKeys = (paths) => new Set((Array.isArray(paths) ? paths : []).filter((p) => typeof p === "string").map(skillPathKey));

/** The digests of every version one note knows of, the last one first. */
const digestsOf = (note) => (isSha256(note?.digest) ? [note.digest, ...(Array.isArray(note.earlier) ? note.earlier.filter(isSha256) : [])] : []);

/** The note of a folder, or null. Signed out there may be no library to compare with: then the note counts. */
function noteIn(state, folder, { library, name }) {
  const note = state.skillsSent?.[folder];
  return note && note.name === name && (!note.library || !library || sameDashboard(note.library, library)) ? note : null;
}

function writeNote(env, folder, which, change) {
  try {
    updateState((s) => {
      const all = s.skillsSent && typeof s.skillsSent === "object" && !Array.isArray(s.skillsSent) ? s.skillsSent : {};
      const was = noteIn(s, folder, which);
      all[folder] = { ...change(was), library: which.library ?? was?.library ?? null, name: which.name, at: new Date().toISOString() };
      s.skillsSent = Object.fromEntries(Object.entries(all).sort((a, b) => String(b[1]?.at).localeCompare(String(a[1]?.at))).slice(0, NOTES_KEPT));
    }, env);
  } catch { /* the rule above */ }
}

/**
 * The folder was sent as this version, or the library held it already. What it was sent as before is kept beside it
 * (`earlier`), or a person's own second-last version is shown to them as somebody else's (#card1437).
 */
export function rememberSent(env, folder, { library, name, digest, label, seq, brought = null, dropped = [] }) {
  writeNote(env, folder, { library, name }, (was) => ({ digest, label, seq, brought, dropped, earlier: digestsOf(was).filter((d) => d !== digest).slice(0, EARLIER_KEPT) }));
}

/**
 * The folder is about to be sent as this version. >>> WHY before the answer: when the answer gets lost, the version may
 * have arrived all the same, and only this note can tell it from somebody else's (#card1437). `rememberSent` ends it.
 */
export function rememberTrying(env, folder, which, { digest, brought = null, dropped = [] }) {
  writeNote(env, folder, which, (was) => ({ ...was, tried: { digest, brought, dropped } }));
}

/** What was on its way and never confirmed, or null. */
export function tried(env, folder, which) {
  const last = noteIn(readState(env), folder, which)?.tried;
  return isSha256(last?.digest) ? last : null;
}

/** The version this folder was last sent as from here (`all`: the digests of every one), or null. */
export function lastSent(env, folder, which) {
  const note = noteIn(readState(env), folder, which);
  return note && isSha256(note.digest) ? { ...note, all: new Set(digestsOf(note)) } : null;
}

/**
 * What an answer told somebody. A yes that follows covers these files and nothing that came later (#card1559).
 * `written` and `named` replace what the note held; one that is left out stays as it is.
 */
export function rememberTold(env, folder, which, { written, named }) {
  const was = told(env, folder, which);
  if ((written ?? was.written).join("\n") === was.written.join("\n") && (named ?? was.named).join("\n") === was.named.join("\n")) return;
  writeNote(env, folder, which, (note) => ({ ...note, written: written ?? was.written, named: named ?? was.named }));
}

/** @returns {{ written: string[], named: string[] }} */
export function told(env, folder, which) {
  const note = noteIn(readState(env), folder, which), list = (v) => (Array.isArray(v) ? v.filter((p) => typeof p === "string") : []);
  return { written: list(note?.written), named: list(note?.named) };
}
