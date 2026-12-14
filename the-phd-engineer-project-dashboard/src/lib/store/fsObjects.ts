import "server-only";
import type { Dirent } from "node:fs";
import { open, readFile, writeFile, unlink, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { compareStrings } from "./docs";
import { cleanObjectKey, cleanObjectPrefix } from "./objectKey";
import type { ObjectListing, ObjectStore } from "./types";

/**
 * Local-filesystem object store — the portable default (the Cloud Storage adapter in
 * gcsObjects.ts sits behind the same interface).
 *
 * >>> RESTRICTION (path-guard): every key goes through `cleanObjectKey` (objectKey.ts), which
 * strips `..`, absolute paths and backslashes, and is then re-rooted under `dir` — so a caller can
 * never read or write outside the object root. Never bypass it — keys can come from the API and
 * are untrusted.
 */
export class FsObjectStore implements ObjectStore {
  readonly backend = "fs";
  constructor(private dir: string) {}

  private resolve(key: string): string {
    return path.join(this.dir, cleanObjectKey(key));
  }

  async put(key: string, data: Buffer | Uint8Array | string, _contentType?: string) {
    const p = this.resolve(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, typeof data === "string" ? Buffer.from(data) : Buffer.from(data));
  }
  async get(key: string): Promise<Buffer | null> {
    try { return await readFile(this.resolve(key)); }
    catch { return null; }
  }
  async getHead(key: string, maxBytes: number): Promise<Buffer | null> {
    let fh;
    try { fh = await open(this.resolve(key), "r"); } catch { return null; }
    try {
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
    try { await unlink(this.resolve(key)); } catch { /* already gone — fine */ }
  }

  /**
   * Keys under `prefix` (a FOLDER-style prefix such as "rich/" or "claude/sessions/abc/"), in key
   * order. Walks only the directory the prefix names, never the whole object root.
   *
   * >>> The prefix goes through the same path-guard as a key, so it cannot escape the root either.
   *
   * >>> WHY a folder sorts as `name/`: a bucket has no folders — it lists whole keys in code-point
   * order, where "a.txt" comes BEFORE "a/b" ("." < "/"). Sorting each directory's entries by the
   * key they contribute gives the identical order here, so `limit` cuts the same keys on a laptop
   * and in the cloud — without first walking everything under the prefix.
   */
  async list(prefix: string, limit = 1000): Promise<ObjectListing[]> {
    const clean = cleanObjectPrefix(prefix);
    const dirPart = clean.endsWith("/") ? clean.slice(0, -1) : clean.includes("/") ? clean.slice(0, clean.lastIndexOf("/")) : "";
    const namePart = clean.endsWith("/") ? "" : clean.slice(clean.lastIndexOf("/") + 1);
    const root = dirPart ? this.resolve(dirPart) : this.dir;
    const out: ObjectListing[] = [];
    const walk = async (abs: string, rel: string): Promise<void> => {
      let dirents: Dirent[];
      try { dirents = await readdir(abs, { withFileTypes: true }); } catch { return; }   // no such folder → nothing stored under it
      const entries: { name: string; p: string; isDir: boolean }[] = [];
      for (const d of dirents) {
        if (rel === dirPart && namePart && !d.name.startsWith(namePart)) continue;
        const p = path.join(abs, d.name);
        // a symlink is whatever it points at (the object root may live on another disk)
        const isDir = d.isSymbolicLink() ? ((await stat(p).catch(() => null))?.isDirectory() ?? false) : d.isDirectory();
        entries.push({ name: d.name, p, isDir });
      }
      const sortKey = (e: { name: string; isDir: boolean }) => (e.isDir ? `${e.name}/` : e.name);
      entries.sort((a, b) => compareStrings(sortKey(a), sortKey(b)));
      for (const e of entries) {
        if (out.length >= limit) return;
        const key = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDir) { await walk(e.p, key); continue; }
        const st = await stat(e.p).catch(() => null);
        if (st) out.push({ key, size: st.size, updatedAt: st.mtime.toISOString() });
      }
    };
    await walk(root, dirPart);
    return out;
  }
}
