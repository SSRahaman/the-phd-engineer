import "server-only";
import { join } from "node:path";
import { getStore } from "@/lib/store";
import { codeRoot, benchRoot } from "@/lib/projectPaths";
import type { Project } from "@/lib/store/types";

/*
  EVERYTHING THIS PROJECT IS CONNECTED TO — resolved to real folders on disk.

  Two mechanisms feed this, and callers should not have to know which:
    · project GROUPS — whole project ↔ whole project, for any framework;
    · APP-WISE connections — one app of a Frappe bench ↔ another project, because a bench is a
      container of independent apps and a single group membership can't say different things
      about `yoddha` and `chaizup_toc`.

  >>> WHY PATHS and not just names (user directive): the point of recording a connection is that
  the AI can OPEN the thing on the other end — read its code before changing something that will
  ripple into it, and say so. A name alone still leaves a person pasting a path by hand, and an AI
  guessing. A Frappe end resolves to the APP directory (<bench>/apps/<app>), which is the code and
  the git repo — never the bench root, which is infrastructure.

  >>> WHY it is composed LIVE and never stored in the prompt text: connections change. A path
  frozen into an edited §1 six weeks ago is worse than no path, because it reads as current.
  Every copy of a prompt or SOP appends this block as it is right now.
*/

export interface ConnectedRef {
  /** Which mechanism recorded it — the reader mostly doesn't care, but the UI labels it. */
  source: "group" | "app";
  /** Which of THIS project's apps owns the link (app-wise only; null for a group sibling). */
  fromApp: string | null;
  /** Which way it points, from this project's side. */
  direction: "outbound" | "inbound" | "peer";
  projectId: string;
  name: string;
  ref: string;
  framework: string | null;
  /** Which app of THEIRS, when the far end is a bench. */
  app: string | null;
  /** The folder to actually open — the app dir for a Frappe end. */
  path: string | null;
  /** Their bench folder, when they have one (where bench commands would run). */
  benchPath: string | null;
  /** What they are to us. */
  role: string | null;
  /** What the two share. */
  note: string | null;
}

/** The folder that IS the code for one end of a connection. */
function endPath(p: Project, app: string | null): string | null {
  if (app) {
    const bench = benchRoot(p);
    if (bench) return join(bench, "apps", app);
  }
  return codeRoot(p);
}

/**
 * Every connection this project takes part in, from both mechanisms and both directions.
 * `app` narrows the APP-WISE half to one app of this bench; group siblings are unaffected by it
 * because a group is a property of the whole project.
 */
export async function connectedRefs(project: Project, app?: string | null): Promise<ConnectedRef[]> {
  const store = await getStore();
  const out: ConnectedRef[] = [];

  // ── project groups (every framework) ──
  if (project.groupId) {
    const group = await store.getGroup(project.groupId).catch(() => null);
    for (const m of group?.members ?? []) {
      if (m.id === project.id) continue;
      const sp = await store.getProject(m.id).catch(() => null);
      if (!sp) continue;
      out.push({
        source: "group", fromApp: null, direction: "peer",
        projectId: sp.id, name: sp.name, ref: sp.ref, framework: sp.framework,
        app: m.app ?? null, path: endPath(sp, m.app ?? null), benchPath: benchRoot(sp),
        role: m.role ?? null, note: group?.description ?? null,
      });
    }
  }

  // ── app-wise connections (a Frappe bench on one side) ──
  for (const c of await store.listAppConnections(project.id, app).catch(() => [])) {
    const far = await store.getProject(c.inbound ? c.projectId : c.connectedId).catch(() => null);
    if (!far) continue;
    // Outbound: OUR app points at them. Inbound: THEIR app points at us.
    const theirApp = c.inbound ? c.appRef : c.connectedApp;
    out.push({
      source: "app",
      fromApp: c.inbound ? (c.connectedApp ?? null) : c.appRef,
      direction: c.inbound ? "inbound" : "outbound",
      projectId: far.id, name: far.name, ref: far.ref, framework: far.framework,
      app: theirApp ?? null, path: endPath(far, theirApp ?? null), benchPath: benchRoot(far),
      role: c.role, note: c.note,
    });
  }

  // Same far end reached twice (a group AND an app link) is not a duplicate — the app link is
  // more specific, so it wins and the vaguer group row is dropped.
  const specific = new Set(out.filter((r) => r.source === "app").map((r) => `${r.projectId}:${r.app ?? ""}`));
  return out.filter((r) => r.source === "app" || !specific.has(`${r.projectId}:${r.app ?? ""}`));
}

/**
 * The connected-projects block appended to every copied prompt and SOP.
 *
 * Written as instructions, not as a table: the AI is being told what to do about these paths —
 * read before changing, and SAY when a change here needs a matching change there.
 */
export function connectedBlock(refs: ConnectedRef[], forApp?: string | null): string {
  if (!refs.length) return "";
  const line = (r: ConnectedRef) => {
    const who = `**${r.name}**${r.ref ? ` (${r.ref})` : ""}`;
    const what = r.role ? ` — ${r.role}` : "";
    const fw = r.framework ? ` · ${r.framework}` : "";
    const theirApp = r.app ? ` · app \`${r.app}\`` : "";
    const ourApp = r.fromApp ? ` _(connected from \`${r.fromApp}\`)_` : "";
    const arrow = r.direction === "inbound" ? " ←" : r.direction === "outbound" ? " →" : "";
    const p = r.path ? `\n  - path: \`${r.path}\`` : "";
    const b = r.benchPath && r.benchPath !== r.path ? `\n  - bench: \`${r.benchPath}\`` : "";
    const n = r.note ? `\n  - shares: ${r.note.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300)}` : "";
    return `-${arrow} ${who}${what}${fw}${theirApp}${ourApp}${p}${b}${n}`;
  };
  return [
    ``,
    `_____`,
    `## Connected projects${forApp ? ` — for \`${forApp}\`` : ""}`,
    ``,
    `These are real folders on this machine. **Read them before changing anything that crosses**`,
    `**the boundary** — a shared API shape, a payload, a database column, an event name, a config key.`,
    ``,
    ...refs.map(line),
    ``,
    `**If a change here needs a matching change there, say so** — name the connected project, the`,
    `file, and what would break without it. Do not edit a connected project without being asked;`,
    `propose it, and let the human decide.`,
  ].join("\n");
}

/** The block for a project id, composed fresh. Empty string when nothing is connected. */
export async function connectedBlockFor(project: Project, app?: string | null): Promise<string> {
  return connectedBlock(await connectedRefs(project, app), app ?? null);
}
