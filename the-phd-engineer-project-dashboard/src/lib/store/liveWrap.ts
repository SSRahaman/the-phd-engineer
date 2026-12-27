import "server-only";
import type { DataStore } from "./types";
import { publish, type LiveArea } from "../live";

/**
 * Wrap a DataStore so every successful MUTATION publishes one event on the live feed (lib/live.ts).
 *
 * >>> WHY a wrapper and not a `publish()` in each route: there are 100+ mutating routes plus the
 * MCP tools, and "this one forgot to publish" would be an invisible bug — a screen that quietly
 * stays stale on the other device. Wrapping the store means a mutation cannot happen without its
 * event.
 *
 * >>> WHY an explicit table and not a naming rule: a method that is missing from the table simply
 * publishes nothing, which a test catches (test/liveWrap.test.ts asserts every mutating method of
 * the store is listed). A regex over method names would silently mis-file the next odd one.
 */
const AREAS: Record<string, LiveArea> = {
  createProject: "projects", updateProject: "projects", deleteProject: "projects", saveProjectIndex: "index",
  createGroup: "projects", updateGroup: "projects", deleteGroup: "projects",
  addAppConnection: "projects", updateAppConnection: "projects", deleteAppConnection: "projects",
  setProjectLogo: "projects", setProjectPalette: "projects", setAppAccount: "projects",
  addMemory: "memory", deleteMemory: "memory", reviveMemory: "memory",
  addRoadmapItem: "roadmap", setRoadmapStatus: "roadmap", deleteRoadmapItem: "roadmap",
  addLog: "log",
  addSopStep: "sop", updateSopStep: "sop", deleteSopStep: "sop",
  createNote: "notes", updateNote: "notes", deleteNote: "notes",
  createDoc: "docs", updateDoc: "docs", deleteDoc: "docs", setCheatsheet: "docs", deleteCheatsheet: "docs",
  createFolder: "assets", deleteFolder: "assets", upsertAsset: "assets", updateAsset: "assets", moveAsset: "assets", deleteAsset: "assets",
  setIconConfig: "assets", deleteIconConfig: "assets",
  createDriveFolder: "drive", upsertDriveFile: "drive", editDriveFile: "drive", updateDriveNode: "drive", deleteDriveNode: "drive",
  createBoard: "boards", updateBoard: "boards", deleteBoard: "boards",
  createColumn: "boards", renameColumn: "boards", deleteColumn: "boards",
  createCard: "cards", updateCard: "cards", moveCard: "cards", deleteCard: "cards", addCardFeedback: "cards",
  restoreTrash: "trash", purgeTrash: "trash", emptyTrash: "trash",
  setClaudeSessionName: "claude", setClaudeSessionStar: "claude",
  createAbbreviation: "settings", deleteAbbreviation: "settings",
  createForgeCredential: "settings", updateForgeCredential: "settings", deleteForgeCredential: "settings",
  createApiKey: "access", revokeApiKey: "access",
};

/** Methods that change stored data but are not worth an event (bookkeeping stamps). Listed so the test can tell "forgotten" from "deliberate". */
export const QUIET_MUTATIONS: readonly string[] = ["touchApiKey", "touchForgeCredential", "forgetProject", "rawWrite", "init", "close"];
export const LIVE_METHODS: readonly string[] = Object.keys(AREAS);

function actionOf(method: string): string {
  if (/^(create|add|upsert)/.test(method)) return "create";
  if (/^(delete|purge|empty|revoke)/.test(method)) return "delete";
  if (/^move/.test(method)) return "move";
  if (/^restore/.test(method)) return "restore";
  return "update";
}

const field = (v: unknown, key: string): string | null => {
  const x = v && typeof v === "object" ? (v as Record<string, unknown>)[key] : null;
  return typeof x === "string" && x ? x : null;
};

export function withLive(store: DataStore): DataStore {
  return new Proxy(store, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof prop !== "string" || typeof value !== "function") return value;
      const area = AREAS[prop];
      const fn = value as (...a: unknown[]) => unknown;
      if (!area) return fn.bind(target);
      return async (...args: unknown[]) => {
        const result = await fn.apply(target, args);
        const first = args[0];
        const projectMethod = /Project(Index|Logo|Palette)?$|^setAppAccount$/.test(prop);
        publish({
          area,
          action: actionOf(prop),
          projectId: field(result, "projectId") ?? field(first, "projectId") ?? (projectMethod ? field(result, "id") ?? (typeof first === "string" ? first : null) : null),
          entityId: field(result, "id") ?? (typeof first === "string" ? first : field(first, "cardId")),
          by: field(first, "by") ?? field(first, "actor") ?? field(first, "author") ?? null,
        });
        // Restoring board rows bypasses createCard/createColumn. Wake only the affected readers.
        if (prop === "restoreTrash") {
          const kind = field(result, "kind");
          if (kind === "card" || kind === "column" || kind === "board") {
            publish({ area: kind === "card" ? "cards" : "boards", action: "restore",
              projectId: field(result, "projectId"), entityId: field(result, "entityId"), by: null });
          }
        }
        // A delete that lands in the bin changes the bin too. So does a file that takes the place of another one.
        if ((/^delete/.test(prop) && prop !== "deleteMemory") || (result as { replaced?: boolean } | null)?.replaced) publish({ area: "trash", action: "create", projectId: null, entityId: null, by: null });
        return result;
      };
    },
  });
}
