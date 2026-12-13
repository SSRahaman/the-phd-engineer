import "server-only";
import { readFile, writeFile, unlink, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { ObjectStore } from "./types";

/**
 * Local-filesystem object store — the portable default (MinIO / GCS adapters
 * land later behind the same interface).
 *
 * >>> RESTRICTION (path-guard): `safeKey` strips `..`, absolute paths and
 * backslashes and re-roots every key under `dir`, so a caller can never read or
 * write outside the object root. Never bypass it — keys can come from the API and
 * are untrusted.
 */
export class FsObjectStore implements ObjectStore {
  readonly backend = "fs";
  constructor(private dir: string) {}

  private resolve(key: string): string {
    const cleaned = key.replace(/\\/g, "/").replace(/^([a-zA-Z]:)?\/+/, "").split("/")
      .filter((seg) => seg && seg !== "." && seg !== "..").join("/");
    if (!cleaned) throw new Error("empty object key");
    return path.join(this.dir, cleaned);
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
  async delete(key: string) {
    try { await unlink(this.resolve(key)); } catch { /* already gone — fine */ }
  }

  /**
   * Keys under `prefix` (a FOLDER-style prefix such as "rich/" or "claude/sessions/abc/"), oldest
   * name first. Walks only the directory the prefix names, never the whole object root.
   *
   * >>> The prefix goes through the same path-guard as a key, so it cannot escape the root either.
   */
  async list(prefix: string, limit = 1000) {
    const clean = prefix.replace(/\\/g, "/").replace(/^\/+/, "");
    const dirPart = clean.endsWith("/") ? clean.slice(0, -1) : clean.includes("/") ? clean.slice(0, clean.lastIndexOf("/")) : "";
    const namePart = clean.endsWith("/") ? "" : clean.slice(clean.lastIndexOf("/") + 1);
    const root = dirPart ? this.resolve(dirPart) : this.dir;
    const out: { key: string; size: number; updatedAt: string }[] = [];
    const walk = async (abs: string, rel: string): Promise<void> => {
      let names: string[];
      try { names = (await readdir(abs)).sort(); } catch { return; }   // no such folder → nothing stored under it
      for (const name of names) {
        if (out.length >= limit) return;
        if (rel === dirPart && namePart && !name.startsWith(namePart)) continue;
        const p = path.join(abs, name);
        const st = await stat(p).catch(() => null);
        if (!st) continue;
        const key = rel ? `${rel}/${name}` : name;
        if (st.isDirectory()) await walk(p, key);
        else out.push({ key, size: st.size, updatedAt: st.mtime.toISOString() });
      }
    };
    await walk(root, dirPart);
    return out;
  }
}
