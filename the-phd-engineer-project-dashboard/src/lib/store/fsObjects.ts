import "server-only";
import { readFile, writeFile, unlink, mkdir } from "node:fs/promises";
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
}
