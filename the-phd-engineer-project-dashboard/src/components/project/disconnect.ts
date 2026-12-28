import { listed, plural } from "@/lib/fmt";
import type { ProjectContents } from "@/lib/projectContents";
import { failure, LONG_MS, send } from "../board/api";

/*
  Taking projects out of their group, for the dialog in Connected projects (DisconnectDialog.tsx, #card1716): the requests,
  and the words that depend on how many there are and on what is in them.
*/

export interface Member { id: string; name: string }
/** What becomes of a project that is disconnected: it stays in Projects, or it moves to the Bin. */
export type Fate = "keep" | "bin";

/** What the button says it does. */
export function deed(n: number, fate: Fate): string {
  if (fate === "bin") return n > 1 ? `Disconnect and delete ${n} projects` : "Disconnect and delete";
  return n > 1 ? `Disconnect ${n} projects` : "Disconnect project";
}

/** What is in a project, in the words of `phd unlink`. */
export function thingsIn(c: ProjectContents): string {
  const all: [n: number, one: string, many?: string][] = [
    [c.cards, "card"], [c.notes, "note"], [c.pages, "page"], [c.files, "file"],
    [c.memory, "entry in Memory", "entries in Memory"], [c.log, "entry in Activity", "entries in Activity"], [c.roadmap, "entry in the Roadmap", "entries in the Roadmap"],
    [c.steps, "step of the SOP that is not a standard one", "steps of the SOP that are not standard ones"],
    [c.texts, "text such as its description", "texts such as its description"],
    [c.other, "thing that somebody set up, such as a board or an icon", "things that somebody set up, such as a board or an icon"],
    [c.conversations, "conversation with Claude", "conversations with Claude"],
  ];
  const things = all.filter(([n]) => n > 0).map((thing) => plural(...thing));
  return things.length ? `Holds ${listed(things)}` : "Nobody has written anything in it yet";
}

/** Where a deleted project goes, and for how long: the owner chooses the days, 0 is for ever. Without an answer (`undefined`) none are named. */
export const toBin = (days?: number): string => `to the Bin${days ? ` for ${plural(days, "day")}` : ""}`;

/** What happened, in one sentence. */
export function result(projects: Member[], fate: Fate): string {
  const who = listed(projects.map((p) => p.name));
  if (fate === "bin") return `${who} moved to the Bin.`;
  return projects.length > 1 ? `${who} are disconnected. They stay in Projects.` : `${who} is disconnected. It stays in Projects.`;
}

/**
 * The line that unlinks this folder, to paste into a terminal there. Null for a folder of a Windows computer, whose terminals differ.
 * `--here`: the person has said on the page what happens with the project. Without it the terminal asks that again, with the Bin as its first answer.
 * >>> RESTRICTION: another computer sent the path, and a person runs this line. It is quoted whole, and never offered with a character that nobody sees.
 */
export const unlinkCommand = (path: string): string | null => (/^\/\P{C}*$/u.test(path) ? `cd '${path.replaceAll("'", "'\\''")}' && phd unlink --here` : null);

/** `again`: still in the group, and worth another try. `why`: one sentence for each reason why a project is not in `out`. */
export interface Tried<M> { out: M[]; again: M[]; why: string[] }

/**
 * Takes these projects out of the group, one after the other. One that is refused does not stop the others.
 * >>> RULE: `was` names the group that the person saw. A project that somebody connected elsewhere meanwhile stays there.
 * >>> WHY a deletion is one request, and not a disconnection before it: the project goes to the Bin as it was, so it is
 * connected again when somebody restores it. Broken off between the two, it would be out of the group and not deleted.
 */
export async function takeOut<M extends Member>(projects: M[], groupId: string, fate: Fate): Promise<Tried<M>> {
  const out: M[] = [], again: M[] = [], why: string[] = [];
  for (const [i, project] of projects.entries()) {
    const url = `/api/projects/${project.id}`;
    const reply = await (fate === "bin" ? send("DELETE", url, undefined, LONG_MS) : send("PATCH", url, { groupId: "", groupRole: "", groupAppRef: "", was: { groupId } }));
    if (reply.ok) { out.push(project); continue; }
    // Somebody was faster. It is not in this group any more, so there is nothing to try again.
    if (reply.status === 404) { why.push(`${project.name} was deleted meanwhile.`); continue; }
    if (reply.status === 409) { why.push(`${project.name} was connected to another group meanwhile, and there it stays.`); continue; }
    // Nobody answers, the sign-in has ended, or this person may not do it: the others would end the same way, each after a wait of its own.
    const same = [0, 401, 403].includes(reply.status) ? projects.slice(i) : [project], who = listed(same.map((p) => p.name)), many = same.length > 1;
    const what = fate === "bin" ? `${who} ${many ? "were" : "was"} not deleted.` : `${who} ${many ? "are" : "is"} still connected.`;
    again.push(...same);
    why.push(failure(reply.status >= 500 ? `${what} The server answered with an error.` : what, reply));
    if (many) break;
  }
  return { out, again, why };
}
