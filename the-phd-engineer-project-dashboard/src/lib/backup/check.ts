import { createHash } from "node:crypto";
import { pipeline, Readable } from "node:stream";
import { createGunzip, type ZlibOptions } from "node:zlib";
import { COMPLETE, FORMAT, INDEX, PART, SUMMARY, type Complete, type IndexLine, type Part, type Summary } from "./format";
import { BackupError, readTar } from "./tar";

/*
  Reads a backup from its first byte to its last and says whether it is whole (#card1351): every file has
  the size, the checksum and the number of lines that the index names, in the order of the index, the
  index is the one that `meta/complete.json` names, and nothing comes after it.

  >>> WHY everything is read before a word is said: a restore replaces what is there. It may begin only
  after this has read the whole file without a complaint.
  >>> It finds damage, not forgery. A file made by someone else to look like a backup can pass.
  >>> RESTRICTION: only `node:` imports and none of the store (scripts/backup-check.mjs).
*/

/** What a whole backup holds, counted while it was read. */
export interface BackupContents {
  began: string;
  ended: string;
  dashboard: string;
  rows: Record<string, number>;
  docs: Record<string, number>;
  files: Record<string, { count: number; bytes: number }>;
  missing: string[];
  leftOut: Summary["leftOut"];
}

/** The archive inside a downloaded file. Safari unpacks the outer layer by itself, so a plain .tar is taken too. */
export async function* unpacked(file: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const from = file[Symbol.asyncIterator]();
  const first = await from.next();
  const all = (async function* () { if (!first.done) yield first.value; yield* { [Symbol.asyncIterator]: () => from }; })();
  if (first.done || first.value[0] !== 0x1f || first.value[1] !== 0x8b) { yield* all; return; }
  const strict: ZlibOptions & { rejectGarbageAfterEnd: boolean } = { rejectGarbageAfterEnd: true };
  const gunzip = createGunzip(strict);
  pipeline(Readable.from(all, { objectMode: false }), gunzip, () => {});   // its error comes out of the loop below
  try {
    yield* gunzip;
  } catch (e) {
    if (e instanceof BackupError) throw e;
    const code = (e as NodeJS.ErrnoException).code ?? "";
    if (code === "Z_BUF_ERROR") throw new BackupError("cut", "The file ends too early.");
    if (/^(Z_|ERR_TRAILING_JUNK)/.test(code)) throw new BackupError("damaged", code === "ERR_TRAILING_JUNK_AFTER_STREAM_END" ? "There is something after the end that does not belong there." : "It cannot be unpacked: some of its bytes have changed.");
    throw e;   // the disk, not the backup
  }
}

/** The files under meta/ are held whole. The index is the largest: about 23 MB for 100,000 files. */
const MAX_META = 256 * 1024 * 1024;

/** Is handed the data and the stored files while they are checked. >>> RULE: it reads a body to its end or not at all. */
export type Take = (name: string, size: number, body: AsyncIterable<Uint8Array>) => Promise<void>;

/** `take` is for the restore, so that what it writes went through the same check in the same moment (#card1353). */
export async function checkBackup(file: AsyncIterable<Uint8Array>, take?: Take): Promise<BackupContents> {
  /** What was read, a line for each file: size, checksum, number of lines, name. */
  const seen: string[] = [];
  const say = (l: Pick<IndexLine, "path" | "bytes" | "sha256" | "count">) => `${l.bytes} ${l.sha256} ${l.count ?? "-"} ${l.path}`;
  const found: BackupContents = { began: "", ended: "", dashboard: "", rows: {}, docs: {}, files: {}, missing: [], leftOut: [] };
  let last = "", index: { files: number; bytes: number; sha256: string } | null = null, whole = false;

  const readIndex = (text: string) => {
    const lines = text.split("\n");
    if (lines.pop() !== "") throw new BackupError("damaged", "The index at the end is not whole.");
    for (const [i, line] of lines.entries()) {
      const l = parse<IndexLine>(line, INDEX);
      if (seen[i] !== say(l)) {
        const same = seen[i]?.endsWith(` ${l.path}`);
        throw new BackupError("damaged", same ? `"${l.path}" is not what was written: its bytes have changed.` : `"${l.path}" is missing, or not in its place.`);
      }
      if (l.kind === "rows" || l.kind === "docs") found[l.kind][l.source] = (found[l.kind][l.source] ?? 0) + (l.count ?? 0);
      if (l.kind === "object") { const f = (found.files[l.source] ??= { count: 0, bytes: 0 }); f.count++; f.bytes += l.bytes; }
    }
    if (lines.length !== seen.length) throw new BackupError("damaged", `"${seen[lines.length].split(" ").slice(3).join(" ")}" is not in the index at the end.`);
  };

  try {
    for await (const entry of readTar(unpacked(file))) {
      if (whole) throw new BackupError("damaged", `"${entry.name}" comes after the end of the backup.`);
      if (!last && entry.name !== PART) throw new BackupError("other", "This is not a backup of PhD Engineer.");
      const hash = createHash("sha256"), data = entry.name.startsWith("data/"), meta = [PART, SUMMARY, INDEX, COMPLETE].includes(entry.name);
      if (meta && entry.size > MAX_META) throw new BackupError("damaged", `"${entry.name}" is far too large.`);
      const kept: Buffer[] = [];
      let count = 0;
      const body = (async function* () {
        for await (const chunk of entry.body) {
          hash.update(chunk);
          if (meta) kept.push(chunk);
          if (data) for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, at + 1)) count++;
          yield chunk;
        }
      })();
      if (take && (data || entry.name.startsWith("objects/"))) await take(entry.name, entry.size, body);
      while (!(await body.next()).done);   // what nobody took
      last = entry.name;
      const sha256 = hash.digest("hex"), text = meta ? Buffer.concat(kept).toString("utf8") : "";
      switch (entry.name) {
        case PART: {
          const { format, began, dashboard } = parse<Part>(text, PART);
          if (format !== FORMAT) throw new BackupError("other", /^phd-backup\/\d+$/.test(String(format)) ? `This backup has the format ${format}, and this version reads ${FORMAT}. Update the code (git pull) and try again.` : "This is not a backup of PhD Engineer.");
          Object.assign(found, { began, dashboard });
          break;
        }
        case SUMMARY: {
          const { ended, missing, leftOut } = parse<Summary>(text, SUMMARY);
          Object.assign(found, { ended, missing, leftOut });
          break;
        }
        case INDEX:
          readIndex(text);
          index = { files: seen.length, bytes: entry.size, sha256 };
          continue;
        case COMPLETE: {
          const want: Complete = { format: FORMAT, complete: true, index: { path: INDEX, files: index?.files ?? -1, bytes: index?.bytes ?? -1, sha256: index?.sha256 ?? "" } };
          if (text !== `${JSON.stringify(want)}\n`) throw new BackupError("damaged", `"${COMPLETE}" does not fit the index: one of them has changed.`);
          whole = true;
          continue;
        }
      }
      if (index) throw new BackupError("damaged", `"${entry.name}" comes after the index.`);
      seen.push(say({ path: entry.name, bytes: entry.size, sha256, ...(data ? { count } : {}) }));
    }
  } catch (e) {
    if (e instanceof BackupError && e.kind === "cut") throw new BackupError("cut", last ? `The file ends after "${last}", before the backup was finished.` : "The file ends before anything can be read in it.");
    throw e;
  }
  if (!whole) throw new BackupError("cut", `The file has no "${COMPLETE}", so the backup was not finished.`);
  return found;
}

function parse<T>(text: string, name: string): T {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object") return value as T;
  } catch { /* said below */ }
  throw new BackupError("damaged", `"${name}" cannot be read.`);
}
