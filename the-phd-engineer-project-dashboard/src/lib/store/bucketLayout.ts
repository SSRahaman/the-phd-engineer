import "server-only";
import type { ObjectStore } from "./types";

export interface BucketFolder {
  prefix: string;
  holds: string;
  /**
   * It holds only what is on its way, and is empty most of the time. It gets no marker, and nobody is told that it is not there.
   * >>> WHY: the bucket's own rule deletes everything in it after a day (`bucket_upload_settings` in deploy/deploy.sh), a
   * marker too. With one, Settings → Cloud warned again a day after "Create folders" (#card1917).
   */
  emptied?: true;
}

/**
 * The ONE list of key prefixes the app stores objects under.
 *
 * >>> WHY a list at all: the object store is a flat key space, and each feature picked its own
 * prefix next to the code that writes it. This is the map — for the operator opening the bucket
 * in the Cloud Console, for the cloud self-check, and for anyone adding a lifecycle rule
 * (a rule is scoped by prefix, so it must know which prefix holds what).
 *
 * >>> RULE: a feature that writes under a NEW prefix adds it here in the same change, and a prefix
 * nothing writes under any more is removed: the deploy creates every folder listed that is not
 * `emptied`, and an empty folder nobody fills reads as a feature that is broken. A prefix is a full
 * folder path ending in "/".
 */
export const BUCKET_LAYOUT: readonly BucketFolder[] = [
  { prefix: "rich/", holds: "files pasted or attached into prompts and rich text" },
  { prefix: "assets/", holds: "project assets: logo, icons, images (assets/<projectId>/<random id>/<name in plain letters>, one for each version)" },
  { prefix: "drive/", holds: "workspace Drive file bytes (drive/<random id>, one for each version)" },
  { prefix: "documentation/", holds: "pictures of synced documentation pages (documentation/<projectId>/<sha256>)" },
  { prefix: "claude/sessions/", holds: "raw Claude Code transcript parts" },
  { prefix: "claude/files/", holds: "synced .claude memory files" },
  { prefix: "prompt-templates/", holds: "per-project prompt templates (JSON)" },
  { prefix: "feature-docs/", holds: "per-project (and per-app) feature prose (JSON)" },
  { prefix: "gcp-docs/", holds: "Google Cloud product notes (markdown), their index and user-defined products" },
  { prefix: "gcp-icons/", holds: "custom Google Cloud icon overrides (SVG)" },
  { prefix: "skills/blobs/", holds: "skills library: every file of every skill version, stored once under its SHA-256" },
  { prefix: "skills/manifests/", holds: "skills library: one file list (JSON) per skill version, named by its digest" },
  { prefix: "skills/staging/", holds: "skills library: uploads in progress; emptied when an upload is committed, cancelled or expires", emptied: true },
];

/** Where the picture of a documentation page is. Its name is its hash, so two pages of a project can share one file. */
export const imageKey = (projectId: string, sha256: string) => `documentation/${projectId}/${sha256}`;

/** The marker object that makes an otherwise empty prefix visible. Adapters never return it from `list`. */
const MARKER = ".keep";

/**
 * The folders that somebody who opens the bucket sees: those with a marker, or with a file in them.
 *
 * >>> WHY a file counts too: a folder needs no marker once something is in it. Only the marker was asked for, and
 * `documentation/` was called missing with pictures in it (#card1917). `gcloud run deploy` makes no
 * markers (deploy.sh and the button do), so a folder that joins the list has none until one of them runs.
 */
export async function foldersThere(store: ObjectStore): Promise<string[]> {
  const there = await Promise.all(BUCKET_LAYOUT.map(async ({ prefix }) =>
    store.backend === "fs" || (await store.get(prefix + MARKER)) !== null || (await store.list(prefix, 1)).length > 0));
  return BUCKET_LAYOUT.filter((_, i) => there[i]).map((f) => f.prefix);
}

/**
 * Open the first file of each folder. It throws when one cannot be opened.
 * >>> WHY: files that somebody copied to a disk of this machine can belong to another user. A new file is stored well beside them, so
 * the self-check said that all works, and not one of the old files opened (#card2005).
 */
export async function openOneOfEach(store: ObjectStore): Promise<void> {
  for (const { prefix } of BUCKET_LAYOUT) {
    const [first] = await store.listAfter(prefix, null, 1);
    if (first) await store.getHead(first.key, 1);
  }
}

/**
 * Make every prefix show up as a folder in the Cloud Console, by writing a zero-byte
 * `<prefix>.keep` for each that is not there. Idempotent — safe to run on every deploy.
 *
 * >>> WHY not on the filesystem backend: a directory there appears the moment the first file is
 * written and nobody browses it through a console; marker files would only be clutter that a
 * backup then carries around. Every prefix is reported as present and nothing is written.
 */
export async function ensureBucketLayout(store: ObjectStore): Promise<{ created: string[]; present: string[] }> {
  const present = await foldersThere(store);
  const created = BUCKET_LAYOUT.filter((f) => !f.emptied && !present.includes(f.prefix)).map((f) => f.prefix);
  for (const prefix of created) await store.put(prefix + MARKER, Buffer.alloc(0), "application/octet-stream");
  return { created, present };
}
