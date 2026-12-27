/**
 * The registry of DocStore collections — every name the app is allowed to use.
 *
 * >>> RULE: no collection-name string literal anywhere else. A typo in a literal is a silent
 * second collection (writes "succeed", reads find nothing); a typo in an import is a compile error.
 * It is also the checklist for the Firestore side: every name here needs its place in
 * `deploy/firestore.indexes.json` (TTL on `expireAt`, any composite index) and in the
 * cloud-setup self-check.
 *
 * >>> Partitioned collections (the functions) take the partition key and return `name/partition`.
 * The partition is validated by `parseColl` at the adapter, so a bad key fails loudly there.
 */

/** People who can sign in. id = user id. Queried by `email` (lower-case). */
export const USERS = "users";
/** Browser sessions. id = SHA-256 of the cookie secret (the raw value is never stored). */
export const SESSIONS = "sessions";
/** API keys, device tokens, OAuth access + refresh tokens. id = SHA-256 of the raw token. */
export const TOKENS = "tokens";
/** Pending invitations to sign in. id = SHA-256 of the lower-cased email. */
export const INVITES = "invites";
/** OAuth 2.1 clients registered by MCP clients (dynamic client registration). id = client_id. */
export const OAUTH_CLIENTS = "oauthClients";
/** One-time authorization codes (PKCE). id = SHA-256 of the code. Short-lived. */
export const OAUTH_CODES = "oauthCodes";
/** CLI device-authorization requests. id = SHA-256 of the device code. Short-lived. */
export const DEVICE_CODES = "deviceCodes";
/** Sign-in throttling counters. id = SHA-256 of the throttled key. Short-lived. */
export const RATE_LIMITS = "rateLimits";
/** Security-relevant events (sign-in, token minted/revoked, role change). Append-only, expiring. */
export const AUDIT = "audit";

/** Workspace settings every instance shares (retention, sign-in policy, housekeeping stamps). id = setting group. */
export const SETTINGS = "settings";

/** The cross-instance change feed (see lib/live.ts). Append-only, expiring within minutes. */
export const LIVE = "live";

/** Machines that run the device agent. id = device id (minted by the agent, stable per machine). */
export const DEVICES = "devices";
/**
 * One private request draft per person, project and app. No expiry. A person reads only their own, by its key.
 * Files reads all of them for the pictures they show, and tells nobody their words (#card1571).
 */
export const PROMPT_DRAFTS = "promptDrafts";
export const SHARES = "viewerShares";
export const DEVICE_PAUSES = "devicePauses";
export const documentationReports = (project:string) => "documentationReports/" + project;
export const documentationRemoved = (project:string) => "documentationRemoved/" + project;

/** One row per Claude Code session synced from any device. id = Claude's own session uuid. */
export const CLAUDE_SESSIONS = "claudeSessions";
/** Parsed turns of one session, id = zero-padded sequence number so document-id order IS chat order. */
export const claudeTurns = (sessionId: string) => `claudeTurns/${sessionId}`;
/** The raw transcript chunks of one session as stored in the ObjectStore, in upload order. */
export const claudeParts = (sessionId: string) => `claudeParts/${sessionId}`;
/** `.claude` memory / skill files a device has synced. */
export const claudeFiles = (deviceId: string) => `claudeFiles/${deviceId}`;
/**
 * Who a Claude Code session id is held for while it has NO row in CLAUDE_SESSIONS: the person who
 * first asked Claude in it (`reason: "asked"`, written by /api/agent/prompt before the id appears
 * in the project log) or whose session was removed from the dashboard (`reason: "forgotten"`).
 * id = session id. Carries `expiresAt` (checked on read, swept by housekeeping — lib/files.ts).
 */
export const CLAUDE_CLAIMS = "claudeClaims";

/**
 * What the agent endpoints remember per Claude Code session AND per caller (which feedback it has
 * already been shown). id = "s" + the first 40 hex digits of sha256(sessionId + "\u0000" + caller),
 * caller = `token:<tid>` | `user:<uid>` | the principal's kind (lib/agentBriefing.ts); the document
 * also carries `sessionId`. Expiring — documents from before the caller was part of the id are
 * no longer read and go with the TTL.
 */
export const AGENT_STATE = "agentState";

/**
 * A call of Claude's that adds something, so that the same call sent again counts once (lib/mcp/once.ts).
 * id = SHA-256 of the sign-in, the tool and its arguments. Holds the answer for ten minutes, then expires.
 */
export const MCP_CALLS = "mcpCalls";

/** Files attached through a prompt / rich-text editor. id = the object's file name under `rich/`. */
export const ATTACHMENTS = "attachments";

/** The last git status + log each device pushed for a project. id = device id. */
export const gitSnapshots = (projectId: string) => `gitSnapshots/${projectId}`;
/** Device-computed facts about a project that have no column of their own (Rust workspace, index provenance). id = facet name. */
export const projectFacets = (projectId: string) => `projectFacets/${projectId}`;

/*
  ── the skills library (lib/skills, docs/designs/skills-library.md) ──
  The files of a skill live in the bucket (skills/blobs/, skills/manifests/); these documents say
  which versions exist, which one is published, and who has what installed.
*/
/** One skill in the cloud library. id = the skill's name. Soft-deleted with `deletedAt`. */
export const SKILLS = "skills";
/** Every kept version of one skill. id = the sequence number, zero-padded (`seqId`), so id order is version order. */
export const skillVersions = (name: string) => `skillVersions/${name}`;
/** An upload in progress. id = the upload id. Carries `expiresAt` (checked on read, swept by housekeeping) and `expireAt`. */
export const SKILL_UPLOADS = "skillUploads";
/** What one device has installed. id = `<deviceId>.<skill name>.<scope>`; also carries `deviceId` and `name` to filter on. */
export const SKILL_INSTALLS = "skillInstalls";

/** Every un-partitioned collection — used by backup/export and by the cloud-setup self-check. */
export const FLAT_COLLECTIONS = [
  USERS, SESSIONS, TOKENS, INVITES, OAUTH_CLIENTS, OAUTH_CODES, DEVICE_CODES, RATE_LIMITS, AUDIT,
  SETTINGS, LIVE, PROMPT_DRAFTS, SHARES, DEVICES, DEVICE_PAUSES, CLAUDE_SESSIONS, CLAUDE_CLAIMS, ATTACHMENTS, AGENT_STATE, MCP_CALLS,
  SKILLS, SKILL_UPLOADS, SKILL_INSTALLS,
] as const;

/** Collections whose documents carry `expireAt` and should have a Firestore TTL policy. */
export const TTL_COLLECTIONS = [SESSIONS, TOKENS, INVITES, OAUTH_CODES, DEVICE_CODES, RATE_LIMITS, AUDIT, LIVE, AGENT_STATE, MCP_CALLS, SKILL_UPLOADS] as const;
