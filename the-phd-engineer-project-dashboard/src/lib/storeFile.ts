import "server-only";
import { nanoid } from "nanoid";
import { getObjectStore, getStore } from "./store";
import { isMissingRow, isStaleDoc } from "./store/rows";
import type { DriveNode } from "./store/types";

/*
  How a file of the Drive or of a project's assets gets its bytes, and how they are read.

  >>> RULE: a storage name holds one version of one file, for good (#card1581). A new version had the storage name of the one
  before, and took its bytes away: an upload with a name that was taken destroyed somebody's file, and the Bin knew nothing of
  it. Two uploads in one moment could also leave the size and type of the one beside the bytes of the other. So the bytes are
  stored first, under a name nothing has, and the row that names them is what makes them the file.
*/

export const driveKey = (): string => `drive/${nanoid()}`;
/**
 * The folder and the app are not in it: a file that is moved keeps its storage name. The file's name is there for people who
 * look at the bucket, in plain letters: some disks take 255 bytes for one name, and a Bengali letter has three.
 */
export const assetKey = (projectId: string, name: string): string => `assets/${projectId}/${nanoid()}/${name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120)}`;

/** Stores the bytes, then the row that names them. `save` answers null, or throws, when the row was not written. */
export async function storeFile<T>(key: string, data: Buffer | string, contentType: string, save: () => Promise<T | null>): Promise<T | null> {
  const objects = getObjectStore();
  await objects.put(key, data, contentType);
  let saved: T | null = null, refused = true;
  try { return (saved = await save()); }
  catch (e) { refused = isStaleDoc(e) || isMissingRow(e) || /FOREIGN KEY constraint failed/.test(String(e)); throw e; }
  finally {
    // A row can be stored although an error came back, so the bytes go only when nothing names them. The Bin, with every file
    // of the Drive in it, is read only when nobody knows what the database did.
    if (saved === null) for (const spare of await (await getStore()).unreferenced([key], refused ? [] : undefined).catch(() => [])) await objects.delete(spare).catch(() => {});
  }
}

/**
 * Does this storage name hold exactly these bytes? A file that is sent twice is one version, and the Bin gets nothing.
 * One that cannot be read is another one, or nobody could mend it by sending it again (#card1655).
 */
export async function holds(key: string | null, data: Buffer | string): Promise<boolean> {
  const objects = getObjectStore(), bytes = Buffer.from(data), there = key ? await objects.stat(key) : null;
  return there?.size === bytes.length && !!(await objects.get(key!).catch(() => null))?.equals(bytes);
}

/**
 * Reads a Drive file as it is now. >>> WHY it can look twice: an edit gives the file new bytes under a new storage name and
 * takes the older ones away, perhaps after the caller read the row.
 */
export async function readDriveFile<F extends Pick<DriveNode, "id" | "objectKey">, T>(file: F, read: (key: string) => Promise<T | null>): Promise<{ file: F | DriveNode; got: T } | null> {
  let now: F | DriveNode | null = file;
  for (let tried = ""; now?.objectKey && now.objectKey !== tried; now = await (await getStore()).getDriveNode(file.id)) {
    tried = now.objectKey;
    const got = await read(tried);
    if (got !== null) return { file: now, got };
  }
  return null;
}
