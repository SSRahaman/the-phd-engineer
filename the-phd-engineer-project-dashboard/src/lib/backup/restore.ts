import "server-only";
import { hashPassword } from "../auth/crypto";
import { passwordProblem } from "../auth/signIn";
import { SIGN_IN_METHODS, activeMethods, normalizeSettings, usableBy } from "../auth/signInSettings";
import type { UserDoc } from "../auth/users";
import { sealForgeToken } from "../forgeAuth";
import { authRequired } from "../runtime";
import { tokenTail } from "../secret";
import { SETTINGS, SHARES, USERS } from "../store/collections";
import { assertDocId, parseColl, setMany, type DocData, type DocRow } from "../store/docs";
import { cleanObjectKey } from "../store/objectKey";
import { pkOf, type Row } from "../store/rows";
import { assertRowKey } from "../store/sqlShared";
import { checkBackup, type BackupContents } from "./check";
import type { Credentials } from "./locked";
import { COLLECTION_PLAN, FOLDER_PLAN, TABLE_PLAN } from "./plan";
import { BackupError } from "./tar";
import { RESTORED, type DataCounts, type DatabasePlace, type FileCounts, type FilesPlace, type Restored, type SignIn } from "./target";

/*
  Puts a downloaded backup in the place of what a dashboard has (#card1353): `inspect` reads the whole file
  and writes nothing, `restore` writes. Where the data goes is target.ts, what is asked and said is
  scripts/backup-restore.mjs.

  >>> RULE: it replaces and never merges. Two dashboards number their cards on their own, so together they
  would have two cards with one number.
  >>> RULE: it writes only what this version knows and what a backup may hold (plan.ts). A file that was made to
  look like a backup must not bring an access token or a browser's sign-in with it.
*/

export type Open = () => AsyncIterable<Uint8Array>;
export interface Places { database: DatabasePlace; files: FilesPlace }

type Person = DocRow<UserDoc>;
export interface Inspected {
  contents: BackupContents;
  people: Person[];
  gitSignIns: { id: string; label: string }[];
  /** Which ways to sign in the owner switched off (`settings/signIn`), as it is stored. */
  signIn: DocData | null;
}

const SIGN_IN = "signIn";   // of auth/signInSettings.ts

/** Stands where the credentials file has the value (`WITHHELD_MARK`). */
const isMark = (v: unknown): boolean => typeof v === "object" && v !== null && "$withheld" in v;

type Place = { file: string } | { rows: string } | { docs: string };
/** Where a file of the backup belongs, or a refusal. */
function placeOf(name: string): Place {
  const refuse = (what: string) => new BackupError("other", `This backup holds ${what}, and this version of the dashboard cannot load that. Update the code (git pull) and try again.`);
  if (name.startsWith("objects/")) {
    const file = name.slice("objects/".length), folder = Object.keys(FOLDER_PLAN).find((f) => file.startsWith(f));
    if (!folder || "out" in FOLDER_PLAN[folder] || cleanObjectKey(file) !== file) throw refuse(`the file ${JSON.stringify(file)}`);
    return { file };
  }
  const [, kind, source, ...rest] = name.split("/"), part = rest.length === 2 ? rest[0] : null;
  if (kind === "rows" && part === null && Object.hasOwn(TABLE_PLAN, source) && "in" in TABLE_PLAN[source as keyof typeof TABLE_PLAN]) return { rows: source };
  if (kind === "docs" && Object.hasOwn(COLLECTION_PLAN, source)) {
    const plan = COLLECTION_PLAN[source], docs = part === null ? source : `${source}/${part}`;
    if ("in" in plan && Boolean(plan.per) === (part !== null)) { parseColl(docs); return { docs }; }
  }
  throw refuse(`"${name}"`);
}

/** The lines of a data file, each one checked for what a store asks of it. The writer closes such a file at 8 MB. */
async function linesOf(name: string, place: Place, body: AsyncIterable<Uint8Array>): Promise<{ id: string; item: DocData; text: string }[]> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  const all = Buffer.concat(chunks).toString("utf8").split("\n");
  if (all.pop() !== "") throw new BackupError("damaged", `"${name}" is not whole.`);
  return all.map((text, i) => {
    try {
      const line = JSON.parse(text) as DocData, item = "rows" in place ? line : (line.d as DocData);
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("it is no row");
      const id = "rows" in place ? assertRowKey(place.rows, item[pkOf(place.rows)]) : assertDocId(line.id as string);
      return { id, item, text };
    } catch (e) { throw new BackupError("damaged", `Line ${i + 1} of "${name}" cannot be used: ${(e as Error).message}`); }
  });
}

/**
 * Finds names that a disk takes for one (a Mac's ignores letter case and the way an accent is typed), and a name
 * that is a file and a folder at once. A bucket can hold both. Which names are the same is asked from the disk.
 */
function nameWatch(same: NonNullable<FilesPlace["sameName"]>) {
  const alike = (s: string) => s.normalize("NFD").toUpperCase().toLowerCase().normalize("NFD");
  const seen = new Map<string, { name: string; folder: boolean }[]>(), clashes = new Map<string, string>();
  return {
    clashes,
    async add(file: string) {
      const parts = file.split("/");
      for (let i = 0, parent = ""; i < parts.length; parent += `${parts[i++]}/`) {
        const name = parts[i], folder = i < parts.length - 1, at = parent + alike(name), list = seen.get(at) ?? [];
        const one = list.find((e) => e.name === name);
        const other = one ? (one.folder === folder ? null : one) : await (async () => { for (const e of list) if (await same(e.name, name)) return e; return null; })();
        if (other) { clashes.set(`${parent}${other.name}${other.folder ? "/" : ""}`, `${parent}${name}${folder ? "/" : ""}`); return; }
        if (!one) seen.set(at, [...list, { name, folder }]);
      }
    },
  };
}

/** Reads the backup to its last byte and says what is in it, or throws the reason why it cannot be loaded here. */
export async function inspect(open: Open, to: Places): Promise<Inspected> {
  const names = to.files.sameName && nameWatch(to.files.sameName);
  const people: Person[] = [], gitSignIns: Inspected["gitSignIns"] = [];
  let signIn: DocData | null = null;
  const contents = await checkBackup(open(), async (name, _size, body) => {
    const place = placeOf(name);
    if ("file" in place) { await names?.add(place.file); return; }
    for (const { id, item, text } of await linesOf(name, place, body)) {
      const problem = to.database.refuses?.(text);
      if (problem) throw new BackupError("other", `"${id}" in "${name}" cannot be stored here: ${problem}`);
      if ("docs" in place && place.docs === USERS) people.push({ ...(item as unknown as UserDoc), id });
      if ("docs" in place && place.docs === SETTINGS && id === SIGN_IN) signIn = item;
      if ("rows" in place && place.rows === "forge_credentials") gitSignIns.push({ id, label: String(item.label) });
    }
  });
  if (names?.clashes.size) {
    const pairs = [...names.clashes].slice(0, 20).map(([a, b]) => `\n  ${a}\n  ${b}\n`).join("");
    throw new BackupError("other", `This backup has files whose names the disk under ${to.files.name.replace(/^the folder /, "")} takes for one and the same. It ignores upper and lower case and the way an accent is typed.\n${pairs}${names.clashes.size > 20 ? `\n  and ${names.clashes.size - 20} more pairs\n` : ""}\nIn the old dashboard, move one of each pair to another folder (the project's Files tab, Assets), and download the backup again. Or keep the files on a disk that tells them apart, or in a bucket.`);
  }
  return { contents, people, gitSignIns, signIn };
}

/** The value that belongs in the place of a mark, or undefined when no credentials file has it. */
function finder(credentials: Credentials | null) {
  const git = new Map(credentials?.gitSignIns.map((g) => [g.id, g])), passwords = new Map(credentials?.passwords.map((p) => [p.userId, p]));
  return {
    git: (id: string) => git.get(id),
    password: (u: Pick<Person, "id" | "email">) => { const p = passwords.get(u.id); return p?.email === u.email ? p.passwordHash : undefined; },
  };
}

/**
 * Who can sign in after the restore, by the rules that the dashboard itself uses.
 * >>> WHY the setup code becomes a password: a restored workspace has an owner, so /setup stays closed. A password
 * that Google Firebase kept is in neither file, and without the credentials file none is. The code is known only to
 * who installed the dashboard, and it was the way in before there was an owner.
 */
export function signInAfter({ contents, people, gitSignIns, signIn }: Inspected, credentials: Credentials | null): SignIn {
  const find = finder(credentials), { on } = activeMethods(normalizeSettings(signIn));
  const noToken = gitSignIns.filter((g) => !find.git(g.id)).map((g) => g.label), inBin = Boolean(contents.rows.trash);
  if (!authRequired()) return { noOwner: false, setupCodeFor: null, noWayIn: [], noToken, others: false, inBin };
  const works = (u: Person) => SIGN_IN_METHODS.some((m) => on[m] && usableBy({ ...u, passwordHash: find.password(u) ?? null }, m));
  const active = people.filter((u) => !u.disabled), owners = active.filter((u) => u.role === "owner");
  const last = [...owners].sort((a, b) => (b.lastLoginAt ?? "").localeCompare(a.lastLoginAt ?? ""))[0];
  const setupCodeFor = last && !owners.some(works) ? { id: last.id, email: last.email, name: last.name } : null;
  return {
    noOwner: !owners.length, setupCodeFor, noWayIn: active.filter((u) => !works(u) && u.id !== setupCodeFor?.id).map((u) => u.email), noToken,
    others: active.length > 1 || Boolean(contents.docs[SHARES]), inBin,
  };
}
/** Why nobody could sign in with the setup code, or null. */
export function setupCodeProblem(): string | null {
  const code = (process.env.PHD_SETUP_CODE || "").trim(), problem = code ? passwordProblem(code) : "It is not set";
  return problem && `No owner in this backup can sign in here yet, so one has to use the setup code (PHD_SETUP_CODE) as the password. ${problem}. Set it where the dashboard's other settings are, or give the credentials file too, and try again.`;
}

export interface Count { what: string; file: number; here: number }
/** Table by table: what the file holds, and what is here now. */
export function compare(contents: BackupContents, data: DataCounts | null, files: FileCounts | null): Count[] {
  const list = (kind: string, a: Record<string, number>, b: Record<string, number>) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().map((k) => ({ what: `${kind} ${k}`, file: a[k] ?? 0, here: b[k] ?? 0 })).filter((c) => c.file || c.here);
  const count = (f: FileCounts) => Object.fromEntries(Object.entries(f).flatMap(([k, { count: n, bytes }]) => [[k, n], [`${k} (bytes)`, bytes]]));
  return [
    ...(data ? [...list("table", contents.rows, data.rows), ...list("collection", contents.docs, data.docs)] : []),
    ...(files ? list("folder", count(contents.files), count(files)) : []),
  ];
}
function assertSame(counts: Count[]): void {
  const wrong = counts.filter((c) => c.file !== c.here);
  if (wrong.length) throw new Error(`Not everything arrived: ${wrong.map((c) => `${c.what} has ${c.here} of ${c.file}`).join(", ")}.`);
}

/** The new data is in its place and files are still waiting. The next run puts them there (`finishStopped`). */
export class FilesWaiting extends Error {}
const finish = (to: Places, mark: string) => to.files.finish(mark).catch((e: Error) => { throw new FilesWaiting(e.message, { cause: e }); });

/** Puts the files of a restore in their place that was stopped after its database was. Resolves what it finished, or null. */
export async function finishStopped(to: Places): Promise<{ from: Restored; keptFiles: string | null } | null> {
  const from = (await to.database.look())?.restored;
  if (!from || !(await to.files.waiting(from.mark))) return null;
  const keptFiles = await finish(to, from.mark);
  await to.database.restoredNow(from).catch(() => {});   // everything is in its place: a time that could not be written is no reason to say otherwise
  return { from, keptFiles };
}

/** `uncounted`: why the counts could not be asked for once more, as when a bucket did not answer. The backup is loaded all the same. */
export interface Done { counts: Count[]; uncounted?: string; keptData: string | null; keptFiles: string | null }

/** Everything in the file replaces everything that is there. Until the new data is whole, the old stays as it is. */
export async function restore(open: Open, to: Places, inspected: Inspected, credentials: Credentials | null): Promise<Done> {
  const { contents } = inspected, find = finder(credentials), signIn = signInAfter(inspected, credentials), { setupCodeFor } = signIn;
  const codeProblem = setupCodeFor && setupCodeProblem();
  if (codeProblem) throw new Error(codeProblem);
  const codeHash = setupCodeFor && (await hashPassword((process.env.PHD_SETUP_CODE || "").trim()));

  const withCredentials = (place: Place, id: string, item: DocData): DocData => {
    const out = { ...item };
    if ("rows" in place && place.rows === "forge_credentials") {
      const g = find.git(id);
      out.token_enc = g ? sealForgeToken(g.token, g.apiOrigin, g.accountId ?? undefined) : "";
      out.token_tail = g ? tokenTail(g.token) : "";
    }
    if ("docs" in place && place.docs === USERS) out.passwordHash = id === setupCodeFor?.id ? codeHash : (find.password({ id, email: String(item.email) }) ?? null);
    // The code is typed as a password, so passwords have to be on.
    if ("docs" in place && place.docs === SETTINGS && id === SIGN_IN && setupCodeFor) out.methods = { ...normalizeSettings(item).methods, password: true };
    // One that this version does not know is empty, never the mark: nothing may take that for a value.
    for (const [k, v] of Object.entries(out)) if (isMark(v)) out[k] = null;
    return out;
  };

  // >>> RULE: no two restores have one mark. Under it lies what was there before, and by it a restore knows its own
  // data again. The mark is a second, so each restore waits for the next one to begin (5 ms: a timer can be early).
  await new Promise((resolve) => setTimeout(resolve, 1005 - (Date.now() % 1000)));
  const mark = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
  const files = await to.files.start(mark);
  const db = await to.database.build().catch(async (e) => { await files.discard().catch(() => {}); throw e; });
  let keptData: string | null = null;
  try {
    await checkBackup(open(), async (name, size, body) => {
      const place = placeOf(name);
      if ("file" in place) {
        if ((await files.put(place.file, body)) !== size) throw new Error(`${place.file} was not stored whole.`);
        return;
      }
      const items = (await linesOf(name, place, body)).map(({ id, item }) => ({ id, data: withCredentials(place, id, item) }));
      if ("rows" in place) await db.rows.writeAll(place.rows, items.map((i) => i.data as Row));
      else await setMany(db.docs, place.docs, items);
    });
    assertSame(compare(contents, await db.counts(), null));
    await files.ready();
    await db.docs.set(SETTINGS, RESTORED, { mark, at: new Date().toISOString(), backup: { began: contents.began, dashboard: contents.dashboard }, signIn } satisfies Restored);
    keptData = await db.replace(mark);
  } catch (e) {
    await db.discard().catch(() => {});
    // A line can break after the database has done it, so the database is asked. While it does not answer,
    // the new files stay where they wait, and the next run decides.
    const live = await to.database.look().then((now) => now?.restored?.mark ?? null, () => undefined);
    if (live !== mark) {
      if (live !== undefined) await files.discard().catch(() => {});
      throw e;
    }
  }
  const kept = { keptData, keptFiles: await finish(to, mark) };
  try {
    const now = await to.database.look();
    // The document that says where the data came from is ours, unless the backup had one of its own.
    const own = now && now.docs[SETTINGS] === (contents.docs[SETTINGS] ?? 0) + 1 ? { ...now, docs: { ...now.docs, [SETTINGS]: now.docs[SETTINGS] - 1 } } : now;
    return { ...kept, counts: compare(contents, own, await to.files.counts()) };
  } catch (e) { return { ...kept, counts: [], uncounted: (e as Error).message }; }
}
