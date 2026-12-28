import "server-only";
import { listDevices } from "./devices";
import { STANDARD_STEPS } from "./sopSeed";
import { getDocStore, getObjectStore, getStore } from "./store";
import { CLAUDE_SESSIONS, SHARES } from "./store/collections";
import type { ContentCounts } from "./store/types";

/**
 * How much is in a project and which computers have it linked (#card1716). The page asks this before a project is disconnected
 * or deleted, and `phd unlink` before it offers the Bin.
 * >>> RULE: the terminal deletes only a project in which nobody wrote anything. A new kind of content that a person or Claude
 * can write is counted here as well (`countContents`), or it goes to the Bin without a word.
 */
export interface ProjectContents extends ContentCounts {
  /** Conversations of Claude Code that were sent for it. */
  conversations: number;
  /** The computers that have it linked, with the folder on each. */
  folders: { deviceId: string; computer: string; path: string }[];
}

/** Null when there is no such project. */
export async function projectContents(id: string): Promise<ProjectContents | null> {
  const counts = await (await getStore()).countContents(id, STANDARD_STEPS);
  if (!counts) return null;
  const docs = await getDocStore(), files = await getObjectStore();
  const [conversations, links, texts, devices] = await Promise.all([
    docs.count(CLAUDE_SESSIONS, { projectId: id }), docs.count(SHARES, { targetId: id }),
    // The work prompt and the words about features are files, one for the project and one for each app of it.
    Promise.all(["prompt-templates/", "feature-docs/"].map((folder) => files.list(folder + id, 100))), listDevices(),
  ]);
  return { ...counts, texts: counts.texts + texts.flat().length, other: counts.other + links, conversations, folders: devices.flatMap((d) => (d.paths[id] ? [{ deviceId: d.id, computer: d.name, path: d.paths[id] }] : [])) };
}
