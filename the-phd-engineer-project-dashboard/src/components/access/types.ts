/* The shapes the /api/access/* routes answer with — as the browser sees them. */

export interface AccessToken {
  tid: string;
  kind: "api" | "device" | "oauth_access" | "oauth_refresh" | "legacy";
  name: string;
  prefix: string;
  scopes: string[];
  deviceId: string | null;
  clientId: string | null;
  userId: string | null;
  userName: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  legacy?: boolean;
}

export interface BrowserSession { sid: string; label: string; ip: string | null; createdAt: string; lastSeenAt: string; expiresAt: string; current: boolean }

export interface ConnectedApp { clientId: string; name: string; redirectHosts: string[]; createdAt: string; lastUsedAt: string | null; tokens: number; userIds: string[] }

export type Role = "owner" | "member";

export interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  signIn: { password: boolean; google: boolean; github: boolean };
}

export interface Invitation { id: string; email: string; role: Role; invitedBy: string; createdAt: string; expiresAt: string }

export interface AuditEntry { id: string; at: string; event: string; actor: string | null; userId: string | null; detail: string | null; ip: string | null }

export interface SignInMethodRow {
  id: "password" | "google" | "github";
  label: string;
  /** the owner's switch */
  switchedOn: boolean;
  configured: boolean;
  /** a way in right now: set up and switched on */
  on: boolean;
  /** the person looking could sign in this way */
  yours: boolean;
  redirectUri: string | null;
  /** how to set it up, when it is not */
  setUp: string | null;
}

export interface SignInAnswer {
  settings: { methods: Record<string, boolean>; multipleSessions: boolean; maxSessions: number | null; sessionDays: number };
  fallback: boolean;
  methods: SignInMethodRow[];
  bounds: { sessionDays: { min: number; max: number }; maxSessions: { min: number; max: number } };
}
