/*
  The names of files that are kept under their name: in the Drive and in a project's asset folders.
  >>> WHY no server code here: the page asks which names are taken before it uploads, and it has to ask for the names
  that the server will give (#card1581). Two copies of these rules would miss "Größe.pdf", which becomes "Gr__e.pdf".
*/

const lastPart = (given: string) => given.split(/[/\\]/).pop()!;

/** The name a file gets in the Drive. */
export const driveFileName = (given: string): string => lastPart(given).replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160) || "file";
/** The name a file gets among a project's assets. No spaces: it stands in addresses that people write into code. */
export const assetFileName = (given: string): string => lastPart(given).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "file";

/** What an upload does when the folder has a file of that name: it takes its place, and the older one goes to the Bin, or both stay. */
export type WhenTaken = "replace" | "both";

/**
 * `name`, or the next one that is free: "plan 2.md", "plan 3.md". `taken` says which of the names it is asked for are in use.
 * It is asked for twenty at a time, which is one query.
 */
export async function freeName(name: string, taken: (names: string[]) => Promise<string[]>, gap = " "): Promise<string> {
  const dot = name.lastIndexOf("."), [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let from = 1; ; from += 20) {
    const tries = Array.from({ length: 20 }, (_, i) => (from + i === 1 ? name : `${stem}${gap}${from + i}${end}`));
    const used = new Set(await taken(tries)), free = tries.find((n) => !used.has(n));
    if (free) return free;
  }
}
