import "server-only";
import { pipeline, Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { backupArchive, type BackupFrom } from "./export";

/*
  The backup as the body of an answer: packed with gzip, and read no faster than the browser takes it.
  The server never holds more than the few pages and files that are on their way (#card1351).
*/

/** Each download holds up to about 60 MB, and the smallest server has 512 MB. */
const AT_ONCE = 2;
/** Nobody has taken a byte for so long: the browser is gone. Cloud Run does not tell the server so. */
const GIVE_UP_MS = 5 * 60_000;

let running = 0;
export const backupsRunning = (): number => running;
export const backupsFull = (): boolean => running >= AT_ONCE;

export interface End { ok: boolean; bytes: number; why?: string }

/**
 * Reads nothing before the first bytes are asked for. `onEnd` is told once how it ended.
 * >>> RULE: every end but the good one is an ERROR of the stream. The connection is then cut, and the
 * browser says that the download failed. Closing it instead would hand over half a file as a whole one.
 */
export function downloadBackup(from: BackupFrom, onEnd: (end: End) => void, giveUpMs = GIVE_UP_MS): ReadableStream<Uint8Array> {
  running++;
  let ended = false, bytes = 0;
  const end = (why?: string) => {
    clearTimeout(timer);
    if (ended) return;
    ended = true;
    running--;
    onEnd(why === undefined ? { ok: true, bytes } : { ok: false, bytes, why });
  };
  const gzip = createGzip({ chunkSize: 64 * 1024 });
  gzip.on("error", (e) => end(e.message));
  /** Runs while the browser has all that was read, and is stopped when it asks for more. */
  const wait = () => setTimeout(() => gzip.destroy(new Error("the browser took nothing for some minutes")), giveUpMs);
  let timer = wait();
  let packed: AsyncIterator<Buffer> | null = null;
  const open = () => {
    pipeline(Readable.from(backupArchive(from), { objectMode: false }), gzip, () => {});   // its error is the one of gzip
    return gzip[Symbol.asyncIterator]();
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      clearTimeout(timer);
      const next = await (packed ??= open()).next();   // it throws what went wrong while reading
      if (next.done) { controller.close(); end(); return; }
      bytes += next.value.length;
      controller.enqueue(next.value);
      timer = wait();
    },
    cancel() { end("the browser stopped it"); gzip.destroy(); },
  }, { highWaterMark: 0 });
}
