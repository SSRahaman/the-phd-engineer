/*
  Read what a person dropped on the page, or chose with "Choose a folder", into a flat list of
  files with their paths — the input of `planFolder` (lib/skills/clientUpload.ts).

  >>> WHY this is its own file: it is the only part of the folder upload that needs a real browser
  (`webkitGetAsEntry`, `webkitRelativePath`). Everything that decides or sends lives in
  `clientUpload.ts`, which is tested in Node against the real routes. Keep it that way: no rule
  about what a skill may hold belongs here.
  >>> RULE: `.git`, `node_modules` and the like are not walked into. A dropped project folder can
  hold a hundred thousand files under `node_modules`; listing them only to leave them out would
  freeze the page. One entry per skipped folder is still returned (an empty file at the folder's
  path), so `planFolder` names it under "left out".
  >>> RESTRICTION: `collectDropped` must be called synchronously inside the drop event. A browser
  empties `dataTransfer.items` as soon as the handler returns; the entries are taken first, read after.
*/

import { ingestSkip } from "@/lib/skills/contract";
import type { PickedFile } from "@/lib/skills/clientUpload";

/** Stop listing after this many files: far above any skill, and it keeps a mistaken drop (a whole disk) from hanging the page. */
export const WALK_LIMIT = 20_000;

export interface Dropped {
  /** exactly one .zip and nothing else was dropped */
  zip: File | null;
  /** everything else, with paths like `my-skill/reference/guide.md` */
  files: PickedFile[];
  /** the walk stopped at WALK_LIMIT: this is not a skill folder */
  tooMany: boolean;
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

/** One folder's direct children. A browser hands them out in batches (Chrome: 100), until an empty one. */
async function childrenOf(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

/**
 * Take the entries out of a drop event NOW; the returned function reads them afterwards.
 * Call it inside `onDrop`, then await what it returns.
 */
export function collectDropped(data: DataTransfer): () => Promise<Dropped> {
  const entries: FileSystemEntry[] = [];
  const loose: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
    if (entry) entries.push(entry);
    else { const f = item.getAsFile(); if (f) loose.push(f); }
  }
  if (entries.length === 0 && loose.length === 0) loose.push(...Array.from(data.files ?? []));

  return async () => {
    const files: PickedFile[] = loose.map((f) => ({ path: f.name, file: f }));
    let tooMany = false;
    const walk = async (entry: FileSystemEntry): Promise<void> => {
      if (files.length >= WALK_LIMIT) { tooMany = true; return; }
      const path = entry.fullPath.replace(/^\/+/, "");
      if (entry.isFile) {
        files.push({ path, file: await fileOf(entry as FileSystemFileEntry) });
        return;
      }
      if (!entry.isDirectory) return;
      if (ingestSkip(path)) { files.push({ path, file: new Blob([]) }); return; }
      for (const child of await childrenOf(entry as FileSystemDirectoryEntry)) await walk(child);
    };
    for (const entry of entries) await walk(entry);
    const only = files.length === 1 && !files[0].path.includes("/") ? files[0].file : null;
    if (only instanceof File && /\.zip$/i.test(only.name)) return { zip: only, files: [], tooMany: false };
    return { zip: null, files, tooMany };
  };
}

/** The files of "Choose a folder" (`<input webkitdirectory>`): the browser has already listed them all. */
export function filesOfPicker(list: FileList | null): PickedFile[] {
  return Array.from(list ?? []).map((f) => ({ path: f.webkitRelativePath || f.name, file: f }));
}
