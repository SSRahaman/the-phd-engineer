/*
  Which apps in a Frappe bench are the USER'S OWN vs. framework/ecosystem code.

  >>> RULE (user directive): the default Frappe apps — the framework itself and the official
  Frappe-org apps that ship with a bench — are READ-ONLY to the AI. Claude reads and explores
  them to understand the platform, but NEVER edits them; only the user's own apps (e.g. yoddha)
  are its to change. This module is the single source of that boundary, shared by the on-disk
  scanner (server) and the create/Frappe UI (client) — so both classify apps identically.
*/

/** Apps that ship WITH Frappe / a bench (framework + official Frappe-org apps). Read-only. */
export const FRAPPE_CORE = new Set([
  "frappe", "erpnext", "payments", "hrms", "builder", "insights", "lms", "helpdesk",
  "wiki", "gameplan", "print_designer", "webshop", "india_compliance", "crm", "drive",
  "raven", "education", "healthcare", "lending", "hospitality", "frappe_docs",
  "offsite_backups", "india_payroll",
]);

/** True when an app NAME is a known default/core Frappe app. */
export const isCoreApp = (name: string): boolean => FRAPPE_CORE.has(name.trim().toLowerCase());

/**
 * True when a git remote points at the official Frappe org — the app is a Frappe DEFAULT (read-only)
 * even if its name isn't in the curated list above. This is the authoritative signal the user asked
 * for ("always check on git of frappe"): handles https (incl. an embedded token) and ssh remotes.
 */
export const isFrappeOrgUrl = (url: string | null | undefined): boolean =>
  !!url && /(?:@|\/\/)github\.com[:/]frappe\//i.test(url);

/**
 * The read-only boundary, resolved: an app is a Frappe DEFAULT (Claude explores it but NEVER edits
 * it, the user can't set it as the project) if its name is core OR any of its git remotes is under
 * the Frappe org. Pass the app's remote URL(s) when known — that catches apps the name list misses.
 */
export const isFrappeApp = (name: string, ...remoteUrls: (string | null | undefined)[]): boolean =>
  isCoreApp(name) || remoteUrls.some(isFrappeOrgUrl);

/*
  The official Frappe-org apps a user can add to a bench with `bench get-app <name>`. Curated
  (the well-known frappe/* apps) so it works offline and needs no auth; the live registry could
  refresh this later. Used to SUGGEST apps that exist but aren't installed in this bench —
  read-only guidance; installing one is the destructive step (gated, elsewhere).
*/
export interface OfficialApp { name: string; title: string; description: string; repo: string }
export const OFFICIAL_APPS: OfficialApp[] = [
  { name: "erpnext", title: "ERPNext", description: "The full business suite — accounting, inventory, orders, manufacturing.", repo: "https://github.com/frappe/erpnext" },
  { name: "hrms", title: "Frappe HR", description: "HR & payroll — employees, leave, attendance, salaries.", repo: "https://github.com/frappe/hrms" },
  { name: "crm", title: "Frappe CRM", description: "Sales pipeline — leads, deals, contacts.", repo: "https://github.com/frappe/crm" },
  { name: "helpdesk", title: "Frappe Helpdesk", description: "Customer support tickets.", repo: "https://github.com/frappe/helpdesk" },
  { name: "lms", title: "Frappe Learning", description: "Courses & learning management.", repo: "https://github.com/frappe/lms" },
  { name: "builder", title: "Frappe Builder", description: "Visually build websites, no code.", repo: "https://github.com/frappe/builder" },
  { name: "insights", title: "Frappe Insights", description: "BI dashboards & charts over your data.", repo: "https://github.com/frappe/insights" },
  { name: "drive", title: "Frappe Drive", description: "File storage & sharing (like Google Drive).", repo: "https://github.com/frappe/drive" },
  { name: "wiki", title: "Frappe Wiki", description: "A wiki / knowledge base.", repo: "https://github.com/frappe/wiki" },
  { name: "gameplan", title: "Frappe Gameplan", description: "Team discussions & project updates.", repo: "https://github.com/frappe/gameplan" },
  { name: "raven", title: "Raven", description: "Team chat & messaging.", repo: "https://github.com/The-Commit-Company/raven" },
  { name: "print_designer", title: "Print Designer", description: "Design print formats (invoices, reports) visually.", repo: "https://github.com/frappe/print_designer" },
  { name: "payments", title: "Payments", description: "Payment-gateway integrations (Stripe, Razorpay, …).", repo: "https://github.com/frappe/payments" },
  { name: "education", title: "Frappe Education", description: "School / institute management.", repo: "https://github.com/frappe/education" },
  { name: "healthcare", title: "Frappe Healthcare", description: "Clinic / hospital management.", repo: "https://github.com/frappe/healthcare" },
];

/** Official apps NOT present in a bench (by installed app name) — the "you could add these" list. */
export function suggestedApps(installed: string[]): OfficialApp[] {
  const have = new Set(installed.map((n) => n.trim().toLowerCase()));
  return OFFICIAL_APPS.filter((a) => !have.has(a.name));
}
