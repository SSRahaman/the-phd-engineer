/*
  The container of a backup: a plain .tar (ustar), with a PAX header for each name that is long or not
  plain ASCII. A Mac opens it with a double-click, and `tar tzf` lists it.

  >>> WHY our own writer and reader: a file is written while it is read from a bucket, so its size has to
  be in front of it and nothing may be held whole. And a restore writes whatever the reader hands it, so
  the reader takes plain files under clean names and REFUSES everything else (a link, a folder, `..`).
  >>> RESTRICTION: only `node:` imports and none of the store. The check and the restore run this file on a
  computer that has no dashboard (scripts/backup-check.mjs).
*/

/**
 * "cut": the file ends too early. "damaged": something in it is not what was written. "other": not a backup, or
 * one of a newer format. "locked": a credentials file that this passphrase does not open.
 */
export class BackupError extends Error {
  readonly kind: "cut" | "damaged" | "other" | "locked";
  constructor(kind: BackupError["kind"], message: string) { super(message); this.name = "BackupError"; this.kind = kind; }
}

const BLOCK = 512;
/** Eleven octal digits. Nothing in the dashboard comes near it: one file is 512 MB at most. */
const MAX_SIZE = 8 * 1024 ** 3;
const MAX_NAME = 8192;

/** A name that can only mean a file inside the folder it is unpacked into. */
const cleanName = (name: string): boolean =>
  name.length > 0 && Buffer.byteLength(name) <= MAX_NAME && !/[\0\\]/.test(name) && name.split("/").every((part) => part && part !== "." && part !== "..");

const octal = (n: number): string => `${n.toString(8).padStart(11, "0")}\0`;
const sum = (header: Buffer): number => {
  let n = 0;
  for (let i = 0; i < BLOCK; i++) n += i >= 148 && i < 156 ? 32 : header[i];   // the checksum's own place counts as spaces
  return n;
};

function block(name: string, size: number, seconds: number, type: "0" | "x"): Buffer {
  const b = Buffer.alloc(BLOCK);
  b.write(name, 0, 100, "latin1");
  b.write("0000644\0" + "0000000\0" + "0000000\0" + octal(size) + octal(seconds), 100);
  b.write(type, 156);
  b.write("ustar\0" + "00", 257);
  b.write(`${sum(b).toString(8).padStart(6, "0")}\0 `, 148);
  return b;
}

/** What goes in front of the bytes of one file. After them comes `tarPadding(size)`. */
export function tarHeader(name: string, size: number, at: Date): Buffer {
  if (!cleanName(name)) throw new Error(`a backup cannot hold a file with the name ${JSON.stringify(name)}`);
  if (size >= MAX_SIZE) throw new Error(`${name} is too large for a backup (${size} bytes)`);
  const seconds = Math.max(0, Math.floor(at.getTime() / 1000)) || 0;
  if (Buffer.byteLength(name) <= 100 && /^[\x20-\x7e]*$/.test(name)) return block(name, size, seconds, "0");
  // `<length> path=<name>\n`, where the length counts its own digits too.
  const rest = Buffer.from(` path=${name}\n`);
  let length = rest.length;
  while (length !== rest.length + String(length).length) length = rest.length + String(length).length;
  const record = Buffer.concat([Buffer.from(String(length)), rest]);
  const plain = name.replace(/[^\x20-\x7e]/g, "_").slice(-100);
  return Buffer.concat([block("PaxHeader", record.length, seconds, "x"), record, tarPadding(record.length), block(plain, size, seconds, "0")]);
}

/** The zeros that fill the last block of a file of this size. */
export const tarPadding = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);
/** The two empty blocks that end an archive. */
export const TAR_END = Buffer.alloc(2 * BLOCK);

export interface TarFile {
  name: string;
  size: number;
  /** Read it before the next file is asked for. What is left unread is skipped. */
  body: AsyncIterable<Buffer>;
}

/** The files of an archive, one after the other, without holding any of them. Throws a `BackupError`. */
export async function* readTar(source: AsyncIterable<Uint8Array>): AsyncGenerator<TarFile> {
  const from = source[Symbol.asyncIterator]();
  let piece: Buffer = Buffer.alloc(0);
  /** Up to `most` bytes of what has arrived, null when there are no more. */
  const some = async (most: number): Promise<Buffer | null> => {
    while (!piece.length) {
      const next = await from.next();
      if (next.done) return null;
      piece = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
    }
    const got = piece.subarray(0, most);
    piece = piece.subarray(got.length);
    return got;
  };
  const cut = (): never => { throw new BackupError("cut", "The file ends too early."); };
  const exactly = async (n: number): Promise<Buffer> => {
    const parts: Buffer[] = [];
    for (let left = n; left > 0; ) {
      const got = await some(left) ?? cut();
      parts.push(got);
      left -= got.length;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  };
  const zeros = async (n: number, where: string) => {
    if ((await exactly(n)).some((x) => x !== 0)) throw new BackupError("damaged", `There is something ${where} that does not belong there.`);
  };

  try {
    let last = "";
    let long: string | null = null;
    for (;;) {
      const h = await exactly(BLOCK);
      const where = last ? `after "${last}"` : "at the start";
      if (h.every((x) => x === 0)) {
        if (long !== null) throw new BackupError("damaged", `A name is not followed by its file ${where}.`);
        await zeros(BLOCK, "after the end");
        for (let more = await some(65_536); more; more = await some(65_536)) {
          if (more.some((x) => x !== 0)) throw new BackupError("damaged", "There is something after the end that does not belong there.");
        }
        return;
      }
      const digits = (at: number, length: number) => /^[0-7]+(?=[\0 ]*$)/.exec(h.toString("latin1", at, at + length))?.[0];
      const check = digits(148, 8), bytes = digits(124, 12);
      if (!check || !bytes || parseInt(check, 8) !== sum(h) || h.toString("latin1", 257, 265) !== "ustar\0" + "00") {
        throw new BackupError(last ? "damaged" : "other", last ? `A header cannot be read ${where}.` : "This is not a backup of PhD Engineer, or its start is damaged.");
      }
      const size = parseInt(bytes, 8), type = String.fromCharCode(h[156]);
      if (type === "x" && long === null && size <= MAX_NAME + 32) {
        const record = (await exactly(size)).toString("utf8");
        const start = `${size} path=`;
        if (!record.startsWith(start) || !record.endsWith("\n")) throw new BackupError("damaged", `A long name cannot be read ${where}.`);
        await zeros((BLOCK - (size % BLOCK)) % BLOCK, where);
        long = record.slice(start.length, -1);
        continue;
      }
      const name: string = long ?? h.toString("latin1", 0, 100).replace(/\0+$/, "");
      long = null;
      if (type !== "0") throw new BackupError("damaged", `"${name}" is not a plain file.`);
      if (!cleanName(name)) throw new BackupError("damaged", `${JSON.stringify(name)} is not the name of a file in a backup.`);

      let left = size;
      yield {
        name, size,
        body: {
          async *[Symbol.asyncIterator]() {
            while (left > 0) {
              const got = await some(left) ?? cut();
              left -= got.length;
              yield got;
            }
          },
        },
      };
      while (left > 0) left -= (await some(left) ?? cut()).length;
      await zeros((BLOCK - (size % BLOCK)) % BLOCK, `after "${name}"`);
      last = name;
    }
  } finally {
    await from.return?.();
  }
}
