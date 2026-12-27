import type { TABLES } from "../store/rows";

/*
  What a backup holds and what it leaves out (#card1351): one line for each table, each collection and
  each folder of the file store, in words a person can read. Settings shows them, and each backup
  carries them in `meta/part.json`.

  >>> RULE: a new table, collection or folder gets its line in the same change. test/backupPlan.test.ts
  fails until it has one. What nobody thought of is otherwise found missing only after a restore.
  >>> RULE: what expires, what lets someone in, and what a restore could bring back to life against the
  owner's will (a token that was revoked since) stays out. People and the shares of guests are in all the same:
  without them it is another workspace. So a restore tells the owner to look at who is there.
  >>> RESTRICTION: no import that runs. The browser reads this file too.
*/

/** `in` says what it holds, `out` why it is not in the file. */
export type Choice = { in: string } | { out: string };

export const TABLE_PLAN: Record<(typeof TABLES)[number], Choice> = {
  counters: { in: "the next numbers for cards and projects" },
  projects: { in: "projects, with their overview and the index of their code" },
  project_groups: { in: "project groups" },
  project_group_members: { in: "which project is in which group" },
  boards: { in: "boards" },
  board_columns: { in: "the lanes of each board" },
  cards: { in: "cards" },
  card_moves: { in: "the history of each card, with the notes left on it" },
  project_items: { in: "tasks and issues from before the board" },
  project_log: { in: "the work log" },
  project_sop: { in: "the SOP steps of each project" },
  project_memory: { in: "memory notes, also the removed ones" },
  project_roadmap: { in: "the roadmap" },
  project_docs: { in: "documentation pages" },
  project_notes: { in: "notes" },
  project_cheatsheets: { in: "cheatsheets" },
  project_folders: { in: "the described folders of each project" },
  project_assets: { in: "the list of logos, icons and pictures" },
  project_icons: { in: "each project's icon and colours" },
  app_connections: { in: "which projects and apps are connected" },
  claude_session_names: { in: "names given to Claude sessions" },
  drive_nodes: { in: "the folders and files of the Drive" },
  abbreviations: { in: "text shortcuts" },
  api_keys: { out: "keys from before today's access tokens. Each computer signs in again" },
  forge_credentials: { in: "git sign-ins: their name, server and account. The tokens are in the credentials file" },
  trash: { in: "the bin" },
};

/** Whose ids name the parts of a collection that is split: `claudeTurns/<session id>`. */
export type Owner = "project" | "session" | "computer" | "skill";

export const COLLECTION_PLAN: Record<string, { in: string; per?: Owner } | { out: string }> = {
  users: { in: "people and their roles. The protected passwords are in the credentials file" },
  sessions: { out: "browsers that are signed in. Everyone signs in again" },
  tokens: { out: "access tokens of computers and apps. A restore could bring back one that you revoked. Each computer runs phd login again" },
  invites: { out: "open invitations. They expire, and one that you withdrew must not come back" },
  oauthClients: { out: "apps that registered themselves. They register again" },
  oauthCodes: { out: "one-time codes, good for minutes" },
  deviceCodes: { out: "one-time codes, good for minutes" },
  rateLimits: { out: "counters of sign-in attempts, good for minutes" },
  audit: { in: "the audit log of the last 180 days" },
  settings: { in: "the settings of the workspace, without the last results of its own checks" },
  live: { out: "news for open pages, good for minutes" },
  devices: { in: "connected computers. Each one signs in again" },
  devicePauses: { in: "which computers are paused" },
  promptDrafts: { in: "requests written in a Prompt tab and not sent yet" },
  viewerShares: { in: "what is shared with guests" },
  documentationReports: { in: "each computer's last check of the documentation", per: "project" },
  documentationRemoved: { in: "pages removed on purpose, so that a sync does not bring them back", per: "project" },
  claudeSessions: { in: "Claude sessions" },
  claudeTurns: { in: "the messages of each Claude session", per: "session" },
  claudeParts: { in: "the list of each session's stored pieces", per: "session" },
  claudeFiles: { in: "Claude's memory files on each computer", per: "computer" },
  claudeClaims: { out: "who a session number is kept for. It ends after 30 days" },
  agentState: { out: "what a running session was already told. It expires" },
  mcpCalls: { out: "calls of Claude's that were just answered, good for minutes" },
  attachments: { in: "the list of files pasted into texts" },
  gitSnapshots: { in: "the last git state each computer sent", per: "project" },
  projectFacets: { in: "what the computers found in each project's code", per: "project" },
  skills: { in: "the skills library" },
  skillVersions: { in: "every kept version of each skill", per: "skill" },
  skillUploads: { out: "uploads that were not finished. They expire within an hour" },
  skillInstalls: { in: "which skills each computer has" },
};

export const FOLDER_PLAN: Record<string, Choice> = {
  "rich/": { in: "files pasted into texts" },
  "assets/": { in: "logos, icons and pictures of projects" },
  "drive/": { in: "files of the Drive" },
  "documentation/": { in: "pictures of documentation pages" },
  "claude/sessions/": { in: "the full records of Claude sessions" },
  "claude/files/": { in: "Claude's memory files" },
  "prompt-templates/": { in: "prompt templates" },
  "feature-docs/": { in: "feature notes" },
  "gcp-docs/": { in: "product notes" },
  "gcp-icons/": { in: "your own product icons" },
  "skills/blobs/": { in: "the files of the skills library" },
  "skills/manifests/": { in: "the file lists of the skills library" },
  "skills/staging/": { out: "uploads that were not finished. They expire within an hour" },
};

/** Rows of `settings` that are the last result of a check. They are made again, and the one of a git sign-in holds a hash of its sealed token (lib/githubHealth.ts). */
export const isCheckResult = (settingId: string): boolean => settingId === "selfcheck" || settingId.startsWith("github-status-");

/**
 * Credentials that sit inside something the backup holds. The main file has `WITHHELD_MARK` in their
 * place (format.ts), the credentials file has the values (credentials.ts).
 * >>> RULE: a new column or field that holds a token, a password or a hash of one is added here or its table is
 * left out. test/backupSecrets.test.ts looks for one of each kind in a whole backup.
 */
export const WITHHELD: readonly { table?: keyof typeof TABLE_PLAN; collection?: string; fields: readonly string[] }[] = [
  { table: "forge_credentials", fields: ["token_enc", "token_tail"] },
  { collection: "users", fields: ["passwordHash"] },
];
