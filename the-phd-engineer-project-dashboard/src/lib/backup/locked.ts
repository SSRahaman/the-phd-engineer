import { createCipheriv, createDecipheriv, randomBytes, scrypt, type ScryptOptions } from "node:crypto";
import { BackupError } from "./tar";

/*
  The credentials file, `phd-credentials/1`: a text file with two lines (#card1352).

    {"format":"phd-credentials/1","made":…,"howToCheck":…,"kdf":{…},"cipher":{…}}     readable, without a secret
    base64 of the locked content, with the seal of AES-256-GCM (16 bytes) at its end

  The key comes from the passphrase through scrypt. The first line is part of what the seal covers, byte for
  byte, so neither line can be changed without a sign.

  >>> WHY scrypt with 128 MB: who has the file can try passphrases on a computer of their own, and no
  dashboard stops them after some wrong ones. The cost of each try is the only brake. It is the
  strength that OWASP asks for (N = 2^17, r = 8, p = 1), four times the one of a sign-in.
  >>> RULE: people keep these files for years. A reader goes on opening what an older version wrote.
  >>> RESTRICTION: only `node:` imports and none of the store (scripts/backup-check.mjs).
*/

export const LOCKED = "phd-credentials/1";

/** What the file holds. The new dashboard seals the git tokens with a secret of its own. */
export interface Credentials {
  made: string;
  dashboard: string;
  gitSignIns: { id: string; label: string; host: string; tokenType: string; username: string | null; apiOrigin: string; accountId: string | null; token: string }[];
  /** As the sign-in stores them: they cannot be turned back into the password. */
  passwords: { userId: string; email: string; passwordHash: string }[];
  settings: { name: string; value: string; what: string }[];
  /** Git sign-ins whose token this dashboard itself could not open any more. */
  unreadable: string[];
}

interface Header {
  format: string;
  made: string;
  howToCheck: string;
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  cipher: { name: "aes-256-gcm"; iv: string };
}

const COST = { N: 1 << 17, r: 8, p: 1 }, SEAL = 16;

function keyFrom(passphrase: string, { N, r, p, salt }: Header["kdf"]): Promise<Buffer> {
  const cost: ScryptOptions = { N, r, p, maxmem: 256 * N * r };   // it needs 128 · N · r bytes, and a little more
  return new Promise((resolve, reject) => {
    scrypt(passphrase.normalize("NFKC"), Buffer.from(salt, "base64"), 32, cost, (e, key) => (e ? reject(e) : resolve(key)));
  });
}

export async function lock(content: Credentials, passphrase: string): Promise<string> {
  const header: Header = {
    format: LOCKED,
    made: content.made,
    howToCheck: "This file is locked with a passphrase. In the folder the-phd-engineer-project-dashboard run: npm run backup:check -- THIS-FILE",
    kdf: { name: "scrypt", ...COST, salt: randomBytes(16).toString("base64") },
    cipher: { name: "aes-256-gcm", iv: randomBytes(12).toString("base64") },
  };
  const first = JSON.stringify(header);
  const cipher = createCipheriv("aes-256-gcm", await keyFrom(passphrase, header.kdf), Buffer.from(header.cipher.iv, "base64"), { authTagLength: SEAL });
  cipher.setAAD(Buffer.from(first));
  const locked = Buffer.concat([cipher.update(JSON.stringify(content), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `${first}\n${locked.toString("base64")}\n`;
}

/** Whether these are the first letters of a credentials file, of any version. */
export const looksLocked = (start: string): boolean => /^\{"format":"phd-credentials\//.test(start);

/** The content, or a `BackupError`. Nobody can tell a wrong passphrase from a changed file, so the message says both. */
export async function unlock(file: string, passphrase: string): Promise<Credentials> {
  const [first, body, ...rest] = file.split("\n");
  const { kdf, cipher } = readHeader(first);
  const locked = Buffer.from(body ?? "", "base64");
  // Node reads past letters that do not belong into base64. Here each letter of the file counts.
  if (rest.length !== 1 || rest[0] || locked.length <= SEAL || locked.toString("base64") !== body) {
    throw new BackupError("damaged", "The file was changed or cut off.");
  }
  const open = createDecipheriv("aes-256-gcm", await keyFrom(passphrase, kdf), Buffer.from(cipher.iv, "base64"), { authTagLength: SEAL });
  open.setAAD(Buffer.from(first));
  open.setAuthTag(locked.subarray(-SEAL));
  let text: string;
  try {
    text = Buffer.concat([open.update(locked.subarray(0, -SEAL)), open.final()]).toString("utf8");
  } catch {
    throw new BackupError("locked", "It cannot be opened: the passphrase is not right, or the file was changed.");
  }
  return JSON.parse(text) as Credentials;
}

function readHeader(line: string): Header {
  let h: Partial<Header> | null = null;
  try { h = JSON.parse(line) as Partial<Header>; } catch { /* said below */ }
  if (h?.format !== LOCKED) {
    if (typeof h?.format === "string" && /^phd-credentials\/\d+$/.test(h.format)) throw new BackupError("other", `This file has the format ${h.format}, and this version reads ${LOCKED}. Update the code (git pull) and try again.`);
    throw looksLocked(line) ? new BackupError("damaged", "The file was changed or cut off.") : new BackupError("other", "This is not a credentials file of PhD Engineer.");
  }
  // The numbers come from the file. Without limits, one that was changed could ask for all the memory there is.
  const { N, r, p, salt } = h.kdf ?? {}, iv = h.cipher?.iv;
  const isBytes = (s: unknown, n: number) => typeof s === "string" && Buffer.from(s, "base64").length === n;
  const costs = typeof N === "number" && Number.isInteger(Math.log2(N)) && N >= 1 << 15 && N <= 1 << 20 && r === 8 && p === 1;
  if (h.kdf?.name !== "scrypt" || h.cipher?.name !== "aes-256-gcm" || !costs || !isBytes(salt, 16) || !isBytes(iv, 12)) throw new BackupError("damaged", "The first line of the file was changed.");
  return h as Header;
}
