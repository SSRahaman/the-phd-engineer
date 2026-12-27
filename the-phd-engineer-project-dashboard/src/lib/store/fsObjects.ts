import "server-only";
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, type Dirent } from "node:fs";
import { copyFile, link, open, readFile, realpath, rename, writeFile, unlink, mkdir, readdir, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { byteCounter } from "./byteCounter";
import { compareStrings } from "./docs";
import { Turns } from "./inTurn";
import { assertSignable, assertSweepable, cleanByteRange, cleanExpiry, cleanObjectKey, cleanObjectPrefix } from "./objectKey";
import type { ByteRange, ObjectListing, ObjectStat, ObjectStore, SignedPut } from "./types";

const errCode = (err: unknown): string | null =>
  typeof err === "object" && err !== null && typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : null;

/**
 * A write refused because the disk would put it on ANOTHER key's object.
 *
 * >>> WHY it exists: a Mac's disk (APFS, and HFS+ before it) ignores letter case and the way an
 * accent is typed, by default. "Logo.png" and "logo.png" are one file there, and so are "é" typed
 * as one character and as "e" + a combining accent. A bucket and a Linux disk keep them apart.
 * Without this refusal the second upload silently replaced the first: two asset rows named one
 * file, and deleting one deleted the other's bytes. Since 27 Dec 2026 the storage name of an asset
 * begins with an id of its own (#card1581), so no upload gets here. A name from outside still can,
 * such as one in a backup. `status` is what a route answers (409).
 */
export class ObjectKeyClash extends Error {
  readonly status = 409;
  readonly key: string;
  readonly existing: string;
  constructor(key: string, existing: string) {
    super(`"${key}" cannot be stored: this disk treats it as the same name as "${existing}", which is already stored. Rename one of them.`);
    this.name = "ObjectKeyClash";
    this.key = key;
    this.existing = existing;
  }
}

/**
 * What a disk answers when a key names no object: nothing there, a folder, a name it does not take. >>> RULE: only then do
 * `get` and `getHead` answer null, as on a bucket. A disk that is away or a file this app may not read is an error: read as
 * "nothing stored", a list on a page was empty, and the next save made it so (#card1655).
 */
const NO_OBJECT = new Set(["ENOENT", "ENOTDIR", "EISDIR", "ENAMETOOLONG", "ERR_INVALID_ARG_VALUE"]);
function noObject(err: unknown): null {
  if (NO_OBJECT.has(errCode(err) ?? "")) return null;
  throw err;
}

/** The names this store gives to files that are not finished: `tempFor` and `deleteIfOlder`. */
const UNFINISHED = /\.[0-9a-f]{12}\.(part|gone)$/;

/**
 * Local-filesystem object store — the portable default (the Cloud Storage adapter in
 * gcsObjects.ts sits behind the same interface).
 *
 * >>> RESTRICTION (path-guard): every key goes through `cleanObjectKey` (objectKey.ts), which
 * strips `..`, absolute paths and backslashes, and is then re-rooted under `dir` — so a caller can
 * never read or write outside the object root. Never bypass it — keys can come from the API and
 * are untrusted.
 *
 * >>> RULE (one key, one file): a write never lands on a file another key already owns. On a disk
 * that folds names (a Mac's, see `ObjectKeyClash`) it is refused instead. `delete` leaves such a
 * file alone too. Reads are not checked: on such a disk, reading "LOGO.png" returns the bytes of
 * "Logo.png", but no row can name "LOGO.png" — its write was refused.
 */
export class FsObjectStore implements ObjectStore {
  readonly backend = "fs";
  /** The object root as the disk spells it, once it exists (see `spelledOnDisk`). */
  private rootReal: string | null = null;
  private dir: string;
  private readonly turns = new Turns();
  constructor(dir: string) { this.dir = dir; }

  private resolve(key: string): string {
    return path.join(this.dir, cleanObjectKey(key));
  }

  /**
   * How the disk spells the part of `clean` that already exists — null when it is spelled as asked
   * (or nothing of it exists yet). One `realpath` per level that is missing, so a write into an
   * existing folder costs one system call.
   * >>> WHY `realpath`: it answers with the names as STORED (macOS: "Logo.png" when asked for
   * "logo.png"), the only cheap way to see that the disk matched a different name. A folder linked
   * from inside the root lives on its own disk's rules and is not judged (null).
   */
  private async spelledOnDisk(clean: string): Promise<string | null> {
    this.rootReal ??= await realpath(this.dir).catch(() => null);
    if (this.rootReal === null) return null;   // the root does not exist yet: nothing is stored to clash with
    const segs = clean.split("/");
    for (let n = segs.length; n > 0; n--) {
      const want = segs.slice(0, n).join("/");
      let real: string;
      try { real = await realpath(path.join(this.dir, want)); }
      catch (err) { if (errCode(err) === "ENOENT" || errCode(err) === "ENOTDIR") continue; throw err; }
      if (!real.startsWith(this.rootReal + path.sep)) return null;
      const have = real.slice(this.rootReal.length + 1).split(path.sep).join("/");
      return have === want ? null : have + clean.slice(want.length);
    }
    return null;
  }

  /** Throws `ObjectKeyClash` when writing `clean` would land on another key's file. */
  private async assertOwnName(clean: string): Promise<void> {
    const other = await this.spelledOnDisk(clean);
    if (other !== null) throw new ObjectKeyClash(clean, other);
  }

  async put(key: string, data: Buffer | Uint8Array | string, _contentType?: string) {
    const clean = cleanObjectKey(key);
    await this.assertOwnName(clean);
    const p = path.join(this.dir, clean);
    await mkdir(path.dirname(p), { recursive: true });
    const tmp = this.tempFor(p);
    try {
      await writeFile(tmp, typeof data === "string" ? Buffer.from(data) : Buffer.from(data));
      await rename(tmp, p);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;
    }
  }
  async change(key: string, next: (now: Buffer | null) => string, contentType?: string): Promise<void> {
    const file = this.resolve(key);
    await this.turns.take(file, async () => {
      await this.put(key, next(await readFile(file).catch(noObject)), contentType);
      return true;
    });
  }
  async get(key: string): Promise<Buffer | null> {
    let file: string;
    try { file = this.resolve(key); } catch { return null; }   // an empty key names nothing
    return readFile(file).catch(noObject);
  }
  async getHead(key: string, maxBytes: number): Promise<Buffer | null> {
    let file: string;
    try { file = this.resolve(key); } catch { return null; }
    const fh = await open(file, "r").catch(noObject);
    if (!fh) return null;
    try {
      if ((await fh.stat()).isDirectory()) return null;
      const want = Math.max(0, Math.min(Math.floor(maxBytes), (await fh.stat()).size));
      const buf = Buffer.alloc(want);
      let got = 0;
      while (got < want) {
        const { bytesRead } = await fh.read(buf, got, want - got, got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      return buf.subarray(0, got);
    } finally {
      await fh.close();
    }
  }
  async delete(key: string) {
    let clean: string;
    try { clean = cleanObjectKey(key); } catch { return; }   // an empty key names nothing
    // A file the disk found under ANOTHER spelling is that key's object, not this one's.
    if ((await this.spelledOnDisk(clean).catch(() => null)) !== null) return;
    try { await unlink(path.join(this.dir, clean)); } catch { /* already gone — fine */ }
  }

  /**
   * Keys under `prefix` (a FOLDER-style prefix such as "rich/" or "claude/sessions/abc/"), in key
   * order. Walks only the directory the prefix names, never the whole object root. A folder that
   * cannot be read counts as empty here; `listAfter` refuses it.
   */
  async list(prefix: string, limit = 1000): Promise<ObjectListing[]> {
    return this.walk(prefix, null, limit, () => null);
  }

  /**
   * >>> WHY without this store's own unfinished files: an upload that is running grows while it is read,
   * and a backup broke off on it (#card1351). `list` names them, for the clean-up of uploads that were given up.
   */
  async listAfter(prefix: string, after: string | null, limit: number): Promise<ObjectListing[]> {
    return this.walk(prefix, after, limit, (err) => {
      if (errCode(err) === "ENOENT" || errCode(err) === "ENOTDIR") return null;   // nothing there, or gone since
      throw err;
    }, UNFINISHED);
  }

  /**
   * The walk behind both listings. `unread` says what a folder or file that cannot be read means:
   * it answers null (nothing there) or throws. Files named like `leaveOut` do not count.
   *
   * >>> The prefix goes through the same path-guard as a key, so it cannot escape the root either.
   * `after` is only ever compared, never made into a path.
   *
   * >>> WHY a folder sorts as `name/`: a bucket has no folders — it lists whole keys in code-point
   * order, where "a.txt" comes BEFORE "a/b" ("." < "/"). Sorting each directory's entries by the
   * key they contribute gives the identical order here, so `limit` cuts the same keys on a laptop
   * and in the cloud — without first walking everything under the prefix.
   */
  private async walk(prefix: string, after: string | null, limit: number, unread: (err: unknown) => null, leaveOut?: RegExp): Promise<ObjectListing[]> {
    const clean = cleanObjectPrefix(prefix);
    const dirPart = clean.endsWith("/") ? clean.slice(0, -1) : clean.includes("/") ? clean.slice(0, clean.lastIndexOf("/")) : "";
    const namePart = clean.endsWith("/") ? "" : clean.slice(clean.lastIndexOf("/") + 1);
    const root = dirPart ? this.resolve(dirPart) : this.dir;
    const out: ObjectListing[] = [];
    const into = async (abs: string, rel: string): Promise<void> => {
      const dirents: Dirent[] | null = await readdir(abs, { withFileTypes: true }).catch(unread);
      if (!dirents) return;
      const entries: { at: string; p: string; isDir: boolean }[] = [];
      for (const d of dirents) {
        if ((rel === dirPart && namePart && !d.name.startsWith(namePart)) || leaveOut?.test(d.name)) continue;
        const p = path.join(abs, d.name);
        // a symlink is whatever it points at (the object root may live on another disk)
        const isDir = d.isSymbolicLink() ? ((await stat(p).catch(() => null))?.isDirectory() ?? false) : d.isDirectory();
        const at = `${rel ? `${rel}/` : ""}${d.name}${isDir ? "/" : ""}`;
        // Behind the cursor. A folder is, unless the cursor stands inside it.
        if (after !== null && compareStrings(at, after) <= 0 && !(isDir && after.startsWith(at))) continue;
        entries.push({ at, p, isDir });
      }
      entries.sort((a, b) => compareStrings(a.at, b.at));
      for (const e of entries) {
        if (out.length >= limit) return;
        if (e.isDir) { await into(e.p, e.at.slice(0, -1)); continue; }
        const st = await stat(e.p).catch(unread);
        if (st) out.push({ key: e.at, size: st.size, updatedAt: st.mtime.toISOString() });
      }
    };
    await into(root, dirPart);
    return out;
  }

  /**
   * >>> WHY a temp file and a rename, in everything that writes: a reader must never see half
   * an object. The bytes go to `<file>.<random>.part` next to the target and are renamed over it
   * only when complete (a rename within one folder is atomic). A failed write removes its temp file.
   * `put` wrote in place once, and a backup held half a file and called itself complete (#card1351).
   */
  private tempFor(target: string): string {
    return `${target}.${randomBytes(6).toString("hex")}.part`;
  }

  async stat(key: string): Promise<ObjectStat | null> {
    let p: string;
    try { p = this.resolve(key); } catch { return null; }
    const st = await stat(p).catch(() => null);
    return st?.isFile() ? { size: st.size, updatedAt: st.mtime.toISOString() } : null;   // a folder is not an object
  }

  async touch(key: string): Promise<boolean> {
    let p: string;
    try { p = this.resolve(key); } catch { return false; }
    if (!(await stat(p).catch(() => null))?.isFile()) return false;
    const now = new Date();
    try { await this.setTime(p, now); } catch (err) { if (errCode(err) === "ENOENT") return false; throw err; }
    // >>> WHY look again: `utimes` finds the file by its name first and sets the time a moment
    // later. `deleteIfOlder` can move the file aside in between, judge it old and delete it: the
    // new time then lands on a file that is gone, and "true" would break the promise the sweep
    // rests on. Measured on macOS under load (19 Dec 2026): 8 of 12 runs of 3,000 rounds had one
    // such answer. So "true" needs the file AT ITS KEY after its time was set; a sweep that moves it
    // later sees the new time and puts it back. A wrong "false" only makes the caller store again.
    return (await stat(p).catch(() => null))?.isFile() ?? false;
  }

  /** Set a file's last change. Its own method so a test can play out what a sweep may do inside this one call. */
  protected async setTime(file: string, when: Date): Promise<void> {
    await utimes(file, when, when);
  }

  /** A file's last change in milliseconds, or null when there is no such file. Its own method so a test can stand between two looks. */
  protected async changedAt(file: string): Promise<number | null> {
    const st = await stat(file).catch(() => null);
    return st?.isFile() ? st.mtimeMs : null;
  }

  /**
   * >>> HOW "look and delete in one step" is done without a lock: the file is first MOVED ASIDE
   * (a rename within one folder is atomic and keeps the file's time), and only the moved file is
   * judged. From that moment nobody can touch it under its key: a `touch` that comes later finds
   * nothing and answers false, so its caller stores the bytes again. A `touch` that came earlier
   * is visible in the moved file's time, and the file is put back.
   * >>> WHY the first look: almost every call is for a file that is plainly young; it then never
   * leaves its place, and a reader never meets the short gap.
   * >>> If the process dies between the move and the decision, a `<name>.<random>.gone` file is
   * left behind. It is not an object any caller asks for by key; nothing reads it.
   */
  async deleteIfOlder(key: string, before: string): Promise<boolean> {
    const cutoff = Date.parse(before);
    if (!Number.isFinite(cutoff)) throw new Error(`deleteIfOlder: ${JSON.stringify(before)} is not a date`);
    let p: string;
    try { p = this.resolve(key); } catch { return false; }
    assertSweepable(cleanObjectKey(key));   // the same refusal on every backend — see SWEPT_PREFIXES (objectKey.ts)
    const first = await this.changedAt(p);
    if (first === null || first >= cutoff) return false;
    const aside = `${p}.${randomBytes(6).toString("hex")}.gone`;
    try { await rename(p, aside); } catch (err) { if (errCode(err) === "ENOENT") return false; throw err; }
    const moved = await this.changedAt(aside);
    if (moved !== null && moved < cutoff) {
      await unlink(aside).catch(() => {});
      return true;
    }
    // Touched between the first look and the move: it goes back. `link` never replaces a file, so
    // if a new object was stored under the key meanwhile, that one stays and the old copy is dropped.
    try {
      await link(aside, p);
    } catch (err) {
      if (errCode(err) !== "EEXIST") { await rename(aside, p).catch(() => {}); return false; }   // a disk without hard links: move it back
    }
    await unlink(aside).catch(() => {});
    return false;
  }

  async getRange(key: string, start: number, end: number): Promise<Buffer | null> {
    const r = cleanByteRange(start, end);
    let fh;
    try { fh = await open(this.resolve(key), "r"); } catch { return null; }
    try {
      const st = await fh.stat();
      if (!st.isFile()) return null;
      const want = Math.max(0, Math.min(r.end, st.size - 1) - r.start + 1);
      const buf = Buffer.alloc(want);
      let got = 0;
      while (got < want) {
        const { bytesRead } = await fh.read(buf, got, want - got, r.start + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      return buf.subarray(0, got);
    } finally {
      await fh.close();
    }
  }

  async openRead(key: string, range?: ByteRange): Promise<Readable | null> {
    const r = range ? cleanByteRange(range.start, range.end) : null;
    const st = await this.stat(key);
    if (!st) return null;
    if (st.size === 0 || (r && r.start >= st.size)) return Readable.from([]);
    return createReadStream(this.resolve(key), r ? { start: r.start, end: Math.min(r.end, st.size - 1) } : {});
  }

  async putStream(key: string, body: Readable): Promise<{ size: number }> {
    const clean = cleanObjectKey(key);
    try { await this.assertOwnName(clean); } catch (err) { body.destroy(); throw err; }   // nothing will read the body now
    const p = path.join(this.dir, clean);
    await mkdir(path.dirname(p), { recursive: true });
    const tmp = this.tempFor(p);
    const count = byteCounter();
    try {
      await pipeline(body, count.stream, createWriteStream(tmp, { flags: "wx" }));
      await rename(tmp, p);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;   // the stream's own error, unchanged — see the RULE on `putStream` in types.ts
    }
    return { size: count.size() };
  }

  async copy(from: string, to: string): Promise<void> {
    const src = this.resolve(from);
    const dst = this.resolve(to);
    if (!(await this.stat(from))) throw new Error(`object ${JSON.stringify(from)} does not exist`);
    await this.assertOwnName(cleanObjectKey(to));
    await mkdir(path.dirname(dst), { recursive: true });
    const tmp = this.tempFor(dst);
    try {
      await copyFile(src, tmp);
      await rename(tmp, dst);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      if (errCode(err) === "ENOENT") throw new Error(`object ${JSON.stringify(from)} does not exist`);
      throw err;
    }
  }

  async compose(parts: string[], to: string): Promise<void> {
    if (!parts.length) throw new Error("compose needs at least one part");
    const srcs = parts.map((k) => this.resolve(k));
    const dst = this.resolve(to);
    for (const [i, k] of parts.entries()) {
      // checked before anything is written, so a missing part leaves `to` and every part untouched
      if (!(await stat(srcs[i]).catch(() => null))?.isFile()) throw new Error(`part ${JSON.stringify(k)} of ${JSON.stringify(to)} does not exist`);
    }
    await this.assertOwnName(cleanObjectKey(to));
    await mkdir(path.dirname(dst), { recursive: true });
    const tmp = this.tempFor(dst);
    try {
      for (const [i, src] of srcs.entries()) {
        await pipeline(createReadStream(src), createWriteStream(tmp, { flags: i ? "a" : "wx" }));
      }
      await rename(tmp, dst);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;
    }
    for (const src of srcs) if (src !== dst) await unlink(src).catch(() => {});
  }

  /*
    >>> WHY both resolve null: there is nothing to sign with on a laptop — the app itself is the
    only way to the files. The caller sends and serves the bytes through the app. The key and the
    numbers are still checked, so a caller's mistake fails here exactly as it would in the cloud.
  */
  async signedPutUrl(key: string, o: { size: number; contentType: string; expiresSec: number }): Promise<SignedPut | null> {
    assertSignable("put", key);
    cleanExpiry(o.expiresSec);
    if (!Number.isSafeInteger(o.size) || o.size < 0) throw new RangeError("a signed upload names its exact size in bytes");
    return null;
  }
  async signedGetUrl(key: string, o: { expiresSec: number; filename?: string }): Promise<string | null> {
    assertSignable("get", key);
    cleanExpiry(o.expiresSec);
    return null;
  }

  /** A folder on this machine has no address a stranger could ask: who reaches it is the machine's own matter. */
  async publicAccess(): Promise<null> {
    return null;
  }
}
