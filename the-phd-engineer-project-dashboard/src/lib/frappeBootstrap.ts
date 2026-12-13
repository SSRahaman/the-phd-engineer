import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/*
  Bootstrapping a fresh Frappe bench for a NEW user, from an empty folder.

  A brand-new Frappe developer shouldn't have to know the setup dance. When they point a
  project at an EMPTY folder and pick Frappe, we can provision the whole thing: the OS
  prerequisites (MariaDB, Redis, node/yarn, wkhtmltopdf), `bench init` (latest stable Frappe
  by default, or a pinned version), ERPNext by default, a first site, and any custom apps
  from their own private repos.

  >>> SAFETY — this module is READ-ONLY. It only ever DETECTS what's installed (`preflight`)
  and DESCRIBES the plan (`buildPlan`). It never installs, never runs `bench`, never touches
  the system. Execution (the destructive part) lives behind an explicit confirmation in a
  separate runner — because installing system services needs the user's password (sudo) and
  can take many minutes, it is the user's to trigger and watch, not something we fire silently.

  >>> WHY commands run with an ARGUMENT ARRAY (execFile, no shell): a version string or repo
  URL can never turn into shell injection. Detection commands are harmless (`--version`).
*/

/** The latest STABLE Frappe/ERPNext release branch — the default when the user pins nothing. */
export const LATEST_STABLE = "version-15";

export interface Prereq {
  key: string;
  label: string;
  /** Why a layman needs it, one plain line. */
  why: string;
  present: boolean;
  version: string | null;
  /** Install hints per platform (shown when missing) + whether it needs the user's password. */
  macInstall: string;
  linuxInstall: string;
  needsSudo: boolean;
}

// Detection is `<cmd> <args>` → stdout; a match against `versionRe` (or the first line) is the version.
const CHECKS: Array<{
  key: string; label: string; why: string; cmd: string; args: string[]; versionRe?: RegExp;
  macInstall: string; linuxInstall: string; needsSudo: boolean;
}> = [
  { key: "python", label: "Python 3.10+", why: "Frappe is written in Python.", cmd: "python3", args: ["--version"], versionRe: /Python ([\d.]+)/,
    macInstall: "brew install python@3.11", linuxInstall: "sudo apt install -y python3 python3-dev python3-pip python3-venv", needsSudo: false },
  { key: "git", label: "Git", why: "Bench and every app are git repos.", cmd: "git", args: ["--version"], versionRe: /git version ([\d.]+)/,
    macInstall: "brew install git", linuxInstall: "sudo apt install -y git", needsSudo: false },
  { key: "node", label: "Node 18+", why: "Builds the web assets.", cmd: "node", args: ["--version"], versionRe: /v?([\d.]+)/,
    macInstall: "brew install node@20", linuxInstall: "curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs", needsSudo: false },
  { key: "yarn", label: "Yarn", why: "Installs the front-end packages.", cmd: "yarn", args: ["--version"], versionRe: /([\d.]+)/,
    macInstall: "npm install -g yarn", linuxInstall: "sudo npm install -g yarn", needsSudo: false },
  { key: "redis", label: "Redis", why: "Frappe's cache + background-job queue.", cmd: "redis-server", args: ["--version"], versionRe: /v=([\d.]+)/,
    macInstall: "brew install redis && brew services start redis", linuxInstall: "sudo apt install -y redis-server", needsSudo: true },
  { key: "mariadb", label: "MariaDB 10.6+", why: "The database your site lives in.", cmd: "mariadb", args: ["--version"], versionRe: /(?:Distrib|Ver|from) ([\d.]+)/,
    macInstall: "brew install mariadb && brew services start mariadb", linuxInstall: "sudo apt install -y mariadb-server mariadb-client", needsSudo: true },
  { key: "wkhtmltopdf", label: "wkhtmltopdf", why: "Renders PDFs (invoices, reports).", cmd: "wkhtmltopdf", args: ["--version"], versionRe: /([\d.]+)/,
    macInstall: "brew install --cask wkhtmltopdf", linuxInstall: "sudo apt install -y wkhtmltopdf", needsSudo: true },
  { key: "bench", label: "Frappe Bench (CLI)", why: "The command that builds + runs everything.", cmd: "bench", args: ["--version"], versionRe: /([\d.]+)/,
    macInstall: "pipx install frappe-bench", linuxInstall: "pipx install frappe-bench", needsSudo: false },
];

/** Detect which prerequisites are already installed on this machine (read-only). */
export async function preflight(): Promise<{ platform: string; prereqs: Prereq[] }> {
  const prereqs = await Promise.all(CHECKS.map(async (c): Promise<Prereq> => {
    let present = false, version: string | null = null;
    try {
      const { stdout, stderr } = await run(c.cmd, c.args, { timeout: 8000 });
      const out = `${stdout}${stderr}`.trim();
      present = true;
      const m = c.versionRe ? out.match(c.versionRe) : null;
      version = m ? (m[1] || m[2] || null) : (out.split("\n")[0] || null);
    } catch { present = false; }
    return { key: c.key, label: c.label, why: c.why, present, version, macInstall: c.macInstall, linuxInstall: c.linuxInstall, needsSudo: c.needsSudo };
  }));
  return { platform: process.platform, prereqs };
}

export interface BootstrapOpts {
  benchDir: string;
  /** Frappe release branch — defaults to LATEST_STABLE. */
  frappeBranch?: string;
  /** Install ERPNext (on by default). Its branch matches the Frappe branch. */
  erpnext?: boolean;
  siteName?: string;
  /** Custom apps from the user's own repos, installed after ERPNext. */
  apps?: Array<{ url: string; branch?: string }>;
}

export interface PlanStep { title: string; cmd: string; note?: string; needsSudo?: boolean }

/**
 * The ordered setup steps for the chosen options — a PREVIEW / dry-run. Pure: builds strings,
 * runs nothing. `bench init` pins Frappe to a branch; ERPNext MUST use the SAME branch.
 */
export function buildPlan(opts: BootstrapOpts): PlanStep[] {
  const branch = (opts.frappeBranch || LATEST_STABLE).trim();
  const site = (opts.siteName || "dev.localhost").trim();
  const erpnext = opts.erpnext !== false;
  const steps: PlanStep[] = [];
  steps.push({ title: `Create the bench (Frappe ${branch})`, cmd: `bench init --frappe-branch ${branch} "${opts.benchDir}"`, note: "Downloads Frappe and sets up the workspace." });
  if (erpnext) {
    steps.push({ title: "Add ERPNext", cmd: `bench get-app --branch ${branch} erpnext`, note: "ERPNext must match the Frappe version." });
  }
  for (const a of opts.apps ?? []) {
    if (!a.url.trim()) continue;
    steps.push({ title: `Add your app`, cmd: `bench get-app${a.branch ? ` --branch ${a.branch}` : ""} "${a.url}"`, note: "From your own repo (private repos use your saved credential)." });
  }
  steps.push({ title: `Create the site "${site}"`, cmd: `bench new-site ${site} --admin-password *** --mariadb-root-password ***`, note: "Needs the database — MariaDB must be running.", needsSudo: false });
  if (erpnext) steps.push({ title: `Install ERPNext on ${site}`, cmd: `bench --site ${site} install-app erpnext` });
  for (const a of opts.apps ?? []) {
    if (!a.url.trim()) continue;
    const name = a.url.replace(/\.git$/, "").split("/").pop() || "app";
    steps.push({ title: `Install ${name} on ${site}`, cmd: `bench --site ${site} install-app ${name}` });
  }
  steps.push({ title: "Start it", cmd: "bench start", note: "Runs the site locally." });
  return steps;
}
