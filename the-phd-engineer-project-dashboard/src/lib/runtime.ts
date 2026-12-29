import "server-only";
import { createHash } from "node:crypto";
import { loadConfig } from "./config";
import { diskIsDurable, runtimeMode, type RuntimeMode } from "./mode";
import { hostnameOf } from "./auth/policy";
import { hostViewAvailable } from "./host/available";

/**
 * Where is this server running — hosted (Cloud Run), or a developer's own `npm run dev`?
 *
 * >>> It is the SAME product in both. The server never reads a project folder, runs git or
 * starts anything on a machine: the user's devices push what they see through the device agent
 * (the `phd` CLI). The only things that differ by mode are the posture defaults below, and every
 * place that needs them asks THIS file, so "are we hosted?" has one answer and one definition.
 *
 * >>> RULE: hosted always requires sign-in. Local does not by default (a developer running the
 * app against the emulator on their own machine) and can be made to with `PHD_AUTH=required`.
 *
 * >>> RESTRICTION: `publicRuntime()` is the ONLY runtime shape allowed to reach the browser.
 * Never add a secret, a path on the server, or a project id of the cloud account to it.
 */

export { diskIsDurable, runtimeMode, type RuntimeMode } from "./mode";

export function isHosted(): boolean {
  return runtimeMode() === "hosted";
}

/**
 * Must a caller prove who they are?
 * Hosted: always. Local: only when the owner opts in (PHD_AUTH=required) — e.g. the dashboard is
 * exposed on a LAN / tunnel and "same machine" no longer means "the owner".
 */
export function authRequired(): boolean {
  if (isHosted()) return true;
  return (process.env.PHD_AUTH || "").trim().toLowerCase() === "required";
}

/**
 * Extra names the sign-in-free dashboard answers to, beyond the private ones (see
 * `localRequestOk` in lib/auth/policy.ts): `PHD_ALLOWED_HOSTS` (comma list of host names) and the
 * host of `PHD_PUBLIC_URL`. Lower case, no port.
 */
export function allowedLocalHosts(): string[] {
  const out = new Set<string>();
  for (const raw of (process.env.PHD_ALLOWED_HOSTS || "").split(",")) {
    const name = hostnameOf(raw);
    if (name) out.add(name);
  }
  const fixed = (process.env.PHD_PUBLIC_URL || "").trim();
  if (fixed) {
    try {
      const name = hostnameOf(new URL(fixed).host);
      if (name) out.add(name);
    } catch { /* not a URL: nothing to add */ }
  }
  return [...out];
}

/**
 * What starts the deploy of THIS dashboard on Cloud Run. The script takes the service `phd-engineer` when none is named, so for one
 * with another name the bare command would make a second dashboard beside it (#card1999).
 */
export function deployCommand(): string {
  const service = process.env.K_SERVICE?.trim() || "phd-engineer";
  return `./deploy/deploy.sh${service === "phd-engineer" ? "" : ` --service ${service}`}`;
}

/**
 * What to tell the owner when a setting of the deployment itself is wrong.
 *
 * >>> WHY it depends on where the app runs: on Cloud Run the answer is one script that is safe
 * to repeat. On a machine of the owner's own (a Mac mini, a rented server) there is no such
 * script to name, and "run deploy.sh" would send them to Google Cloud for a dashboard that
 * never used it.
 */
export function redeployHint(): string {
  if (process.env.K_SERVICE) return `Run ${deployCommand()} again — it is safe to repeat and creates only what is missing.`;
  // PHD_PLATFORM=macmini is written by deploy/macmini/setup.sh, which owns that Mac's settings: a hand
  // edit of its settings file would be undone by the next run, so the fix is the script again.
  if (process.env.PHD_PLATFORM?.trim() === "macmini") return "On the Mac, run bash deploy/macmini/setup.sh again from your clone (it is safe to repeat and changes only what differs), then check with: sudo /opt/phd/bin/phdctl check";
  if (diskIsDurable()) return "Correct the setting where this machine keeps the dashboard's environment, then restart the dashboard.";
  return "Check this server's environment settings, then restart it.";
}

/**
 * Is there a Machine screen on this server? Only on a machine of the owner's own (macOS or
 * Linux, never Cloud Run) AND only with sign-in required. The reason for the second half is
 * written where the reading is made: lib/host/service.ts.
 */
export function machineViewOn(): boolean {
  return hostViewAvailable() && authRequired();
}

/**
 * May an open page hold a connection to this server and change by itself? Only with PHD_LIVE_UPDATES=1.
 *
 * >>> WHY off unless asked for: Cloud Run bills an instance for as long as a request is open, and
 * an open page kept one open all day. Measured on 23 Dec 2026: some request was open for 15.8 hours of
 * the day, and for 0.5 hours when the live feed is left out. Each change also made every open board
 * read all its cards again. The owner turned it off that day (#card1355). On a machine that costs the same whether it is busy or not, it can be on.
 * >>> RULE: anything a page does on a timer to stay current asks this first (`useRuntime().live`).
 */
export function liveUpdatesOn(): boolean {
  return (process.env.PHD_LIVE_UPDATES || "").trim() === "1";
}

/** Compare releases without exposing infrastructure names in the dashboard. */
export function dashboardRevision(): string | null {
  const revision = process.env.K_REVISION;
  return revision ? createHash("sha256").update(revision).digest("hex").slice(0, 20) : null;
}

export interface PublicRuntime {
  revision: string | null;
  mode: RuntimeMode;
  authRequired: boolean;
  /** Do open pages change by themselves? (`liveUpdatesOn` above) */
  live: boolean;
  /** backend NAMES only — never a connection detail */
  db: string;
  objects: string;
  /**
   * Does the Machine screen exist here? (`machineViewOn` below.) The navigation reads it, so the
   * entry shows only where it leads somewhere.
   */
  machine: boolean;
}

export function publicRuntime(): PublicRuntime {
  const cfg = loadConfig();
  const mode = runtimeMode();
  return {
    mode,
    revision: dashboardRevision(),
    authRequired: authRequired(),
    live: liveUpdatesOn(),
    db: cfg.db.backend,
    objects: cfg.objects.backend,
    machine: machineViewOn(),
  };
}

/**
 * The canonical public origin of this deployment (no trailing slash), e.g. `https://phd-abc.a.run.app`.
 *
 * >>> WHY it prefers PHD_PUBLIC_URL over the request: OAuth redirect URIs, the links the CLI prints
 * and the `resource` an MCP client is told to use must be IDENTICAL on every instance and every
 * request. A forwarded Host header is attacker-influenced; a configured origin is not. The request
 * is only the fallback so a first boot (before the deploy script has written the URL back) works.
 */
export function publicOrigin(req?: Request): string {
  const fixed = (process.env.PHD_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (fixed) return fixed;
  if (req) {
    const h = req.headers;
    const host = h.get("x-forwarded-host") || h.get("host");
    if (host) {
      const proto = h.get("x-forwarded-proto") || (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ? "http" : "https");
      return `${proto.split(",")[0].trim()}://${host.split(",")[0].trim()}`;
    }
    try { return new URL(req.url).origin; } catch { /* fall through */ }
  }
  return `http://127.0.0.1:${loadConfig().app.port}`;
}
