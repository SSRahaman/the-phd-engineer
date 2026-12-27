import "server-only";
import { passwordProblem } from "../auth/signIn";
import type { UserDoc } from "../auth/users";
import { openCredential, sealedAccountId } from "../forgeAuth";
import { getDocStore, getStore } from "../store";
import { USERS } from "../store/collections";
import type { DocRow } from "../store/docs";
import { ENVIRONMENT } from "./environment";
import { pages } from "./export";
import { lock, type Credentials } from "./locked";

/*
  What the main backup leaves out because it opens something (`WITHHELD` in plan.ts), collected into the
  locked file (locked.ts): the git sign-ins, the protected passwords and the settings from environment.ts.

  >>> RULE: the passphrase and the values live in this one call. Nothing here logs, and an error may name a
  sign-in, never its token.
*/

/**
 * What is wrong with a passphrase, or null.
 * >>> WHY more than the rule for passwords: a sign-in stops after some wrong tries. This file can be
 * tried without an end.
 */
export function passphraseProblem(passphrase: unknown): string | null {
  const problem = passwordProblem(passphrase);
  if (problem) return problem;
  const text = passphrase as string, letters = [...text].map((c) => c.codePointAt(0)!);
  if (new Set(letters).size < 5) return "Use more different characters. This one is quickly guessed";
  if (letters.filter((c, i) => i > 0 && !neighbours(c, letters[i - 1])).length < 2) return "Do not use letters or numbers in a row, like 1234567890. They are tried first";
  if (text.length < 20 && ONE_WORD.test(text)) return "Use several words. One word or one number is tried first, also with something added to it, like password123";
  return null;
}
/** 0 and 9 too: on a keyboard the numbers go 1234567890. */
const neighbours = (a: number, b: number) => Math.abs(a - b) < 2 || (Math.min(a, b) === 48 && Math.max(a, b) === 57);
/** At most one piece of letters, with anything else before and after it. */
const ONE_WORD = /^[^\p{L}\p{M}]*[\p{L}\p{M}]*[^\p{L}\p{M}]*$/u;

export interface CredentialsFile {
  name: string;
  file: string;
  /** How many of each, for the page. */
  holds: { gitSignIns: number; passwords: number; settings: number };
  /** Git sign-ins whose token cannot be opened any more, by their name. */
  unreadable: string[];
}

async function collect(dashboard: string): Promise<Credentials> {
  const [store, docs] = await Promise.all([getStore(), getDocStore()]);
  const found: Credentials = { made: new Date().toISOString(), dashboard, gitSignIns: [], passwords: [], settings: [], unreadable: [] };
  for (const { id } of await store.listForgeCredentials()) {
    const cred = await store.getForgeCredential(id);
    if (!cred) continue;
    const open = openCredential(cred);
    if (!open) { found.unreadable.push(cred.label); continue; }
    const { label, host, tokenType, username } = cred;
    found.gitSignIns.push({ id, label, host, tokenType, username, apiOrigin: open.apiOrigin, accountId: sealedAccountId(cred), token: open.token });
  }
  for await (const page of pages<DocRow<UserDoc>>(200, (u) => u.id, (after, limit) => docs.query<UserDoc>(USERS, after === null ? { limit } : { afterId: after, limit }))) {
    for (const u of page) if (u.passwordHash) found.passwords.push({ userId: u.id, email: u.email, passwordHash: u.passwordHash });
  }
  for (const [name, use] of Object.entries(ENVIRONMENT)) {
    const value = process.env[name]?.trim();
    if ("in" in use && value) found.settings.push({ name, value, what: use.in });
  }
  return found;
}

/** One file after the other: turning a passphrase into a key takes 128 MB, and the smallest server has 512. */
let before: Promise<unknown> = Promise.resolve();

/** Makes the file, or throws with the reason why the passphrase is refused. */
export async function credentialsFile(passphrase: string, dashboard: string): Promise<CredentialsFile> {
  const problem = passphraseProblem(passphrase);
  if (problem) throw new Error(problem);
  const run = before.then(async () => {
    const content = await collect(dashboard);
    return {
      name: `phd-credentials-${content.made.slice(0, 10)}.txt`,
      file: await lock(content, passphrase),
      holds: { gitSignIns: content.gitSignIns.length, passwords: content.passwords.length, settings: content.settings.length },
      unreadable: content.unreadable,
    };
  });
  before = run.catch(() => {});
  return run;
}
