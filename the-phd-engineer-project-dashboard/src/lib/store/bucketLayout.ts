import "server-only";
import type { ObjectStore } from "./types";

/**
 * The ONE list of key prefixes the app stores objects under.
 *
 * >>> WHY a list at all: the object store is a flat key space, and each feature picked its own
 * prefix next to the code that writes it. This is the map — for the operator opening the bucket
 * in the Cloud Console, for the cloud self-check, and for anyone adding a lifecycle rule
 * (a rule is scoped by prefix, so it must know which prefix holds what).
 *
 * >>> RULE: a feature that writes under a NEW prefix adds it here in the same change, and a prefix
 * nothing writes under any more is removed: the deploy creates every folder listed, and an empty
 * folder nobody fills reads as a feature that is broken. A prefix is a full folder path ending in "/".
 */
export const BUCKET_LAYOUT: readonly { prefix: string; holds: string }[] = [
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
  { prefix: "skills/staging/", holds: "skills library: uploads in progress; emptied when an upload is committed, cancelled or expires" },
];

/** Where the picture of a documentation page is. Its name is its hash, so two pages of a project can share one file. */
export const imageKey = (projectId: string, sha256: string) => `documentation/${projectId}/${sha256}`;

/** The marker object that makes an otherwise empty prefix visible. Adapters never return it from `list`. */
const MARKER = ".keep";

/**
 * Make every prefix show up as a folder in the Cloud Console, by writing a zero-byte
 * `<prefix>.keep` where there is none. Idempotent — safe to run on every deploy.
 *
 * >>> WHY not on the filesystem backend: a directory there appears the moment the first file is
 * written and nobody browses it through a console; marker files would only be clutter that a
 * backup then carries around. Every prefix is reported as present and nothing is written.
 */
export async function ensureBucketLayout(store: ObjectStore): Promise<{ created: string[]; present: string[] }> {
  const created: string[] = [];
  const present: string[] = [];
  for (const { prefix } of BUCKET_LAYOUT) {
    if (store.backend === "fs" || (await store.get(prefix + MARKER)) !== null) { present.push(prefix); continue; }
    await store.put(prefix + MARKER, Buffer.alloc(0), "application/octet-stream");
    created.push(prefix);
  }
  return { created, present };
}
