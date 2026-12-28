import "server-only";
import { join } from "node:path";
import { askFor } from "@/lib/appApiText";
import { hasFramework } from "@/lib/frameworks";
import { getStore } from "@/lib/store";
import { codeRoot, benchRoot } from "@/lib/projectPaths";
import { textWords } from "@/lib/sanitize";
import { cut } from "@/lib/search/text";
import type { AppConnectionView, Project } from "@/lib/store/types";

/** The longest text of a group, and the longest note of one app. A longer one is refused: cut to this length, its end would be gone without a word. */
export const MAX_GROUP_TEXT = 40_000, MAX_APP_NOTE = 4_000;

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
  /** What the two share, from an app-wise connection. What a group shares is said of all its projects at once: `shared` below. */
  note: string | null;
}

export interface Connections {
  refs: ConnectedRef[];
  /**
   * What the projects of its group share, as a person wrote it on the page (components/GroupText.tsx).
   * >>> RULE: one text for the whole group, told once. It stood beside each project, cut to 120 or 300 letters. With six
   * services Claude read its beginning six times and its end never (#card1673).
   */
  shared: string | null;
  /** The name of its group. */
  group: string | null;
}

export const NO_CONNECTIONS: Connections = { refs: [], shared: null, group: null };

/** What `GET /api/projects/ID/connections` answers. */
export interface ConnectionsAnswer {
  frappe: boolean;
  /** The links of single apps, each with the id by which it is changed and ended. */
  connections: AppConnectionView[];
}
/** With `?all=1`, for the page of an app and for Claude: each project once, whatever way it was connected. */
export interface AllConnections extends ConnectionsAnswer {
  connected: ConnectedRef[];
  shared: string | null;
  /** `app`: the app of this bench that the group is about (`groupApp`). */
  group: { name: string; app: string | null } | null;
}

/** The app of a bench that its group is about. A product that names none means the project app, and so does the folder of its row. */
export const groupApp = (p: Project): string | null => p.groupAppRef ?? p.frappeApp;

/** The folder that IS the code for one end of a connection. */
function endPath(p: Project, app: string | null): string | null {
  if (app) {
    const bench = benchRoot(p);
    if (bench) return join(bench, "apps", app);
  }
  return codeRoot(p);
}

/** These projects, in this order; null for one that is gone. Only names and folders are used, so their file trees stay behind. */
const farEnds = async (ids: string[]) => {
  const store = await getStore();
  return Promise.all(ids.map((id) => store.getProjectInfo(id).catch(() => null)));
};

/** The other projects of this project's group (every framework), and what they share. The same for every app of a bench. */
export async function groupPeers(project: Project): Promise<Connections> {
  if (!project.groupId) return NO_CONNECTIONS;
  const group = await (await getStore()).getGroup(project.groupId).catch(() => null);
  const members = (group?.members ?? []).filter((m) => m.id !== project.id);
  const ends = await farEnds(members.map((m) => m.id));
  const refs = members.flatMap((m, i): ConnectedRef[] => {
    const sp = ends[i];
    return sp ? [{
      source: "group", fromApp: null, direction: "peer",
      projectId: sp.id, name: sp.name, ref: sp.ref, framework: sp.framework,
      app: m.app ?? null, path: endPath(sp, m.app ?? null), benchPath: benchRoot(sp),
      role: m.role ?? null, note: null,
    }] : [];
  });
  return { refs, shared: group?.description ?? null, group: group?.name ?? null };
}

/**
 * Every connection this project takes part in, from both mechanisms and both directions.
 * `app` narrows the APP-WISE half to one app of this bench; group siblings are unaffected by it
 * because a group is a property of the whole project. A caller that asks for several apps reads those
 * once and hands them on as `peers`, and one that has read the links of single apps hands those on.
 */
export async function connectionsOf(project: Project, app?: string | null, peers: Promise<Connections> = groupPeers(project), known?: AppConnectionView[]): Promise<Connections> {
  const store = await getStore();
  const [{ refs: siblings, shared, group }, links] = await Promise.all([peers, known ?? store.listAppConnections(project.id, app).catch(() => [])]);

  // ── app-wise connections (a Frappe bench on one side) ──
  const ends = await farEnds(links.map((c) => (c.inbound ? c.projectId : c.connectedId)));
  const linked = links.flatMap((c, i): ConnectedRef[] => {
    const far = ends[i];
    // Outbound: OUR app points at them. Inbound: THEIR app points at us.
    const theirApp = c.inbound ? c.appRef : c.connectedApp;
    return far ? [{
      source: "app",
      fromApp: c.inbound ? (c.connectedApp ?? null) : c.appRef,
      direction: c.inbound ? "inbound" : "outbound",
      projectId: far.id, name: far.name, ref: far.ref, framework: far.framework,
      app: theirApp ?? null, path: endPath(far, theirApp ?? null), benchPath: benchRoot(far),
      role: c.role, note: c.note,
    }] : [];
  });

  // Same far end reached twice (a group AND an app link) is not a duplicate — the app link is
  // more specific, so it wins and the vaguer group row is dropped.
  // >>> WHY the folder too: a group that names no app stands for the folder of the project app, and a link of that
  // app is the same place. With two apps linked, a phone app read of its one bench three times (#card1718).
  const again = (r: ConnectedRef) => linked.some((l) => l.projectId === r.projectId && ((l.app ?? "") === (r.app ?? "") || (!r.app && r.path !== null && l.path === r.path)));
  return { refs: [...siblings.filter((r) => !again(r)), ...linked], shared, group };
}

/** Only which projects these are, for a caller that says nothing about what they share. */
export const connectedRefs = async (project: Project, app?: string | null): Promise<ConnectedRef[]> => (await connectionsOf(project, app)).refs;

/** The most of the text of a group in a prompt. `phd_project_context` has more of it (contextForModel.ts). */
const LONGEST_SHARED = 4_000;

/**
 * The connected-projects block appended to every copied prompt and SOP. Empty when nothing is connected.
 *
 * Written as instructions, not as a table: the AI is being told what to do about these paths —
 * read before changing, and SAY when a change here needs a matching change there.
 */
export function connectedBlock({ refs, shared }: Pick<Connections, "refs" | "shared">, forApp?: string | null): string {
  if (!refs.length) return "";
  const text = textWords(shared ?? "").trim();
  const line = (r: ConnectedRef) => {
    const who = `**${r.name}**${r.ref ? ` (${r.ref})` : ""}`;
    const what = r.role ? ` — ${r.role}` : "";
    const fw = r.framework ? ` · ${r.framework}` : "";
    const theirApp = r.app ? ` · app \`${r.app}\`` : "";
    const ourApp = r.fromApp ? ` _(connected from \`${r.fromApp}\`)_` : "";
    const arrow = r.direction === "inbound" ? " ←" : r.direction === "outbound" ? " →" : "";
    const p = r.path ? `\n  - path: \`${r.path}\`` : "";
    const b = r.benchPath && r.benchPath !== r.path ? `\n  - bench: \`${r.benchPath}\`` : "";
    const a = hasFramework(r.framework, "frappe") ? `\n  - functions and DocTypes: \`${askFor(r)}\`` : "";
    const n = r.note ? `\n  - shares: ${cut(textWords(r.note).replace(/\s+/g, " ").trim(), 300)}` : "";
    return `-${arrow} ${who}${what}${fw}${theirApp}${ourApp}${p}${b}${a}${n}`;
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
    // As a quote: a heading in the words of a person must not end this block.
    ...(text ? [
      `**What the projects of this group share:**`, ``,
      ...(text.length > LONGEST_SHARED ? `${cut(text, LONGEST_SHARED).trimEnd()}… (phd_project_context has more)` : text).split("\n").map((l) => `> ${l}`.trimEnd()), ``,
    ] : []),
    `**If a change here needs a matching change there, say so** — name the connected project, the`,
    `file, and what would break without it. Do not edit a connected project without being asked;`,
    `propose it, and let the human decide.`,
  ].join("\n");
}
