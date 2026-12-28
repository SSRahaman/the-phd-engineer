/*
  What one file in Files is, and how the list is narrowed and counted. The server uses it for the full
  answer (lib/files.ts), and the page for its own (components/files): there the names come first and
  where each file is used comes later (#card1368), so the page puts the two together itself.
*/
import { lookedFor } from "./fileName";

export type FileKind = "attachment" | "asset" | "drive";
/** `DELETE /api/files` takes so many at a time, and the page sends more in parts. */
export const MOST_FILES = 1000;

export interface UsedIn {
  /**
   * What kind of place. The first six are a project's content, and the Files page puts its word for
   * the kind before `label` (components/files/FilesList.tsx, `USED_AS`). The others name themselves
   * in `label` ("Drive: notes.md") — most are outside any project, where "Doc" would be wrong:
   * roadmap = a roadmap item · drive = a Drive text file · product = a product (resource) doc ·
   * setting = a workspace setting (a project group, a shortcut), or a request that is not sent yet ·
   * session = a Claude Code session · bin = something in the bin.
   * >>> RULE: use one of these for a new place. A page opened before the release writes "undefined" in front of a type it does not know.
   */
  type: "card" | "note" | "doc" | "memory" | "sop" | "log" | "roadmap" | "drive" | "product" | "setting" | "session" | "bin";
  id: string;
  label: string;
  /** null = shown outside any project (the Drive, a product doc, a setting, a session filed under no project) */
  projectId: string | null;
}

/** What is known of a file without looking up where it is used. */
export interface ListedFile {
  id: string;
  kind: FileKind;
  name: string;
  contentType: string;
  size: number;
  projectId: string | null;
  /** A person chose "No project". It stays there, whichever project uses it (#card1571). */
  noProject?: boolean;
  url: string;
  /** attachment: paste | drop | pick | api | claude · asset: the folder · drive: "drive" */
  source: string;
  uploadedBy: string | null;
  createdAt: string;
  /** attachment from a Claude Code session: which one */
  sessionId: string | null;
}

export interface FileRow<U = UsedIn[]> extends ListedFile {
  projectName: string | null;
  sessionTitle: string | null;
  usedIn: U;
}
/**
 * A file as the page has it.
 * >>> RULE: `usedIn` undefined means "not looked up yet". It is never "unused": that word lets a person
 * delete a file for good.
 */
export type ShownFile = FileRow<UsedIn[] | undefined>;

/** The quick answer (`GET /api/files?list=1`). `projects`: for the names, the filter and "Move to a project". */
export interface FileInfoList {
  files: ListedFile[];
  projects: { id: string; name: string; brandColor: string | null }[];
  retentionDays: number;
}

/** The answer that needs the search (`GET /api/files/places`). A file without an entry is shown nowhere. */
export interface FilePlaces {
  places: Record<string, UsedIn[]>;
  /** Title of each Claude Code session that shows a file. */
  titles: Record<string, string | null>;
  /** Files that had no record until now, and are not in a list read before this answer. */
  added: number;
}

/** Nothing shows it any more. Assets and Drive files were placed on purpose, and are never judged. */
export const isUnused = (f: ShownFile): boolean => f.kind === "attachment" && f.usedIn?.length === 0;

/** A paste made before the editor knew its project belongs where its content lives, when that is one project. */
export function inferProject(usedIn: readonly UsedIn[]): string | null {
  const ids = [...new Set(usedIn.map((u) => u.projectId).filter((p): p is string => Boolean(p)))];
  return ids.length === 1 ? ids[0] : null;
}

/** The listed files with where each is used, as far as `placesOf` knows it. */
export function withPlaces<U extends UsedIn[] | undefined>(
  files: readonly ListedFile[],
  placesOf: (f: ListedFile) => U,
  projects: ReadonlyMap<string, string>,
  titles: ReadonlyMap<string, string | null>,
): FileRow<U>[] {
  return files.map((f) => {
    const usedIn = placesOf(f);
    const projectId = f.projectId ?? (f.noProject ? null : inferProject(usedIn ?? []));
    return { ...f, projectId, projectName: projectId ? projects.get(projectId) ?? null : null, sessionTitle: f.sessionId ? titles.get(f.sessionId) ?? null : null, usedIn };
  });
}

export interface FileFilter {
  /** a project id, null = filed under no project, undefined = everything */
  project?: string | null;
  kind?: FileKind | null;
  q?: string | null;
  /** only attachments that nothing shows */
  unused?: boolean;
}

export function filterFiles<F extends ShownFile>(files: readonly F[], { project, kind, q, unused }: FileFilter): F[] {
  const needle = lookedFor((q ?? "").trim());
  return files.filter((f) => {
    if (kind && f.kind !== kind) return false;
    // The Drive belongs to no project, not even to "no project".
    if (project !== undefined && (f.kind === "drive" || f.projectId !== project)) return false;
    if (unused && !isUnused(f)) return false;
    return !needle || [f.name, f.projectName, f.sessionTitle, f.source].some((v) => v && lookedFor(v).includes(needle));
  });
}

export function sumOf(files: readonly ListedFile[]): { count: number; bytes: number } {
  return { count: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
}
