import "server-only";
import type { Principal } from "./auth/principal";
import { cleanName, getUser, userIdFor, type User, type UserDoc } from "./auth/users";
import { authRequired } from "./runtime";
import { getDocStore } from "./store";
import { AUDIT, SETTINGS, USERS } from "./store/collections";
import { changeDoc, type DocStore } from "./store/docs";
import type { DriveNode, Signed } from "./store/types";

/**
 * Who did it, for whoever reads it (#card1676).
 *
 * An entry says "you" for every person, and the store keeps the person's account beside it (`Signed` in store/types.ts). Here
 * that becomes `person`: left out for what the reader did, the name of anybody else, and null when nobody knows who it was.
 * Claude reads as the person whose token it has. What Claude did has no person, and without sign-in nothing has one.
 *
 * >>> RULE: an account id is made of the e-mail address. It stays on the server, and so does an address that somebody typed as a name.
 * >>> RULE: no list of people. Each other person on a page costs one read in a minute, and a page that shows nobody else costs none.
 */

/** "everybody": the copy of a project, which is the same on every computer. Null: nobody is signed in, so nobody is named. */
type Reader = Pick<Principal, "userId"> | "everybody" | null;

/** `of`: the word of an entry that says whether a person or Claude did it, and when that was. */
export async function withNames<T extends Signed>(reader: Reader, entries: T[], of: (entry: T) => [word: string, at: string]): Promise<T[]> {
  if (!authRequired()) return entries;
  const copy = reader === "everybody", me = copy ? null : reader?.userId ?? null;
  // >>> WHY the copy says nothing about older entries: every linked computer would load all of it again.
  const older = !copy && entries.some((e) => !e.personId && of(e)[0] === "you") ? await firstPerson() : null;
  return Promise.all(entries.map(async (e) => {
    const [word, at] = of(e);
    if (word !== "you") return e;
    const id = e.personId ?? (older && at < older.until ? older.id : null);
    if (id && id === me) return e;
    const person = id && reader ? await nameOf(id) : null;
    return copy && !person ? e : { ...e, person };
  }));
}

/** The same for what lies in the Drive. */
export const withAdders = (reader: Reader, nodes: DriveNode[]): Promise<DriveNode[]> => withNames(reader, nodes, (n) => [n.addedBy, n.createdAt]);

/** What is looked up below counts for a minute in this process. A new name shows a minute later. */
const KEPT_MS = 60_000;
interface First { id: string; until: string }
let kept: { docs: DocStore; until: number; names: Map<string, Promise<string | null>>; first?: Promise<First | null> } | null = null;

async function lookedUp() {
  const docs = await getDocStore();
  if (kept?.docs !== docs || kept.until < Date.now()) kept = { docs, until: Date.now() + KEPT_MS, names: new Map() };
  return kept;
}
/** An answer that failed is not kept. */
const answered = <T>(asked: Promise<T>): Promise<T> => { asked.catch(() => { kept = null; }); return asked; };

async function nameOf(id: string): Promise<string | null> {
  const { docs, names } = await lookedUp();
  if (!names.has(id)) names.set(id, answered(readName(docs, id)));
  return names.get(id)!;
}

async function readName(docs: DocStore, id: string): Promise<string | null> {
  const name = (await getUser(id))?.name ?? (await docs.get<Former>(SETTINGS, FORMER))?.people[id]?.name;
  return cleanName(name) || null;   // one from before release 5 can have an address in it
}

const FORMER = "formerPeople";
/** Who was removed: their name at that time, and since when they had an account. Null: nobody knows any more. */
interface Gone { name: string | null; since: string | null }
interface Former { people: Record<string, Gone> }

const remember = (docs: DocStore, id: string, name: string | null, since: string | null) =>
  changeDoc<Former>(docs, SETTINGS, FORMER, (now) => {
    const before = now?.people[id];   // removed for the second time: they were here since the first
    return { people: { ...now?.people, [id]: { name: name ?? before?.name ?? null, since: before ? before.since : since } } };
  });

/** What somebody did keeps their name when they are removed. >>> RULE: before the account goes, which is the only place that has it. */
export async function keepName({ id, name, createdAt }: User): Promise<void> {
  await remember(await getDocStore(), id, name, createdAt);
}

/**
 * Whose the entries without an account are: before release 5 (28 Dec 2026) none was stored. They are the first person's up to
 * the day there was a second one (`until`), and nobody's after it. Null: it cannot be said.
 */
async function firstPerson(): Promise<First | null> {
  const now = await lookedUp();
  return now.first ??= answered(readFirst(now.docs));
}

/** Of somebody who was removed: the audit has the day and the name of each account that was made. Fewer than the removals: it has forgotten the first. */
async function fromAudit(docs: DocStore, id: string, removals: number): Promise<Gone> {
  const made = await docs.query<{ at: string; actor: string | null }>(AUDIT, { where: [["event", "==", "user.create"], ["userId", "==", id]] });
  made.sort((a, b) => a.at.localeCompare(b.at));
  return { name: made.at(-1)?.actor ?? null, since: made.length < removals ? null : made[0].at };
}

async function readFirst(docs: DocStore): Promise<First | null> {
  const [users, former, removals] = await Promise.all([
    docs.query<UserDoc>(USERS, { orderBy: ["createdAt", "asc"], limit: 2 }),
    docs.get<Former>(SETTINGS, FORMER),
    docs.query<{ detail: string | null }>(AUDIT, { where: [["event", "==", "user.delete"]], limit: 100 }),
  ]);
  // Who was removed before their name was kept is only in the audit. It forgets that after 180 days, and then these entries
  // would be the first person's again. So it is written down.
  const gone = { ...former?.people }, before = removals.map((r) => userIdFor(r.detail ?? "")).filter((id) => !gone[id]);
  for (const id of new Set(before)) {
    const { name, since } = gone[id] = await fromAudit(docs, id, before.filter((b) => b === id).length);
    await remember(docs, id, name, since);
  }
  if (Object.values(gone).some((p) => p.since === null)) return null;
  const since = new Map([...users.map((u) => [u.id, u.createdAt] as const), ...Object.entries(gone).map(([id, p]) => [id, p.since!] as const)]);
  const [first, second] = [...since].sort(([, a], [, b]) => a.localeCompare(b));
  return first ? { id: first[0], until: second?.[1] ?? "9999" } : null;
}
