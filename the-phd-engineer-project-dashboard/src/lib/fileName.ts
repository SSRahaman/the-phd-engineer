import { isInvisible } from "./docs/paths";

/*
  The names of files that are kept under their name: in the Drive and in a project's asset folders.
  >>> WHY no server code here: the page asks which names are taken before it uploads, and it has to ask for the names
  that the server will give (#card1581). Two copies of these rules would miss "a:b.pdf", which becomes "a_b.pdf".
*/

const lastPart = (given: string) => given.split(/[/\\]/).pop()!;
/** What no computer takes in the name of a file. */
const ODD = /[\p{Cc}\p{Cs}<>:"/\\|?*]/gu;
/** An asset's name has letters and digits only, in any script: it stands in addresses that people write into code. */
export const ODD_IN_ASSETS = /[^\u200d\u200c\p{L}\p{M}\p{N}._-]/gu;
/** Nobody sees the two joiners, but Bengali and Persian words need them. */
const kept = (sign: string) => sign === "\u200d" || sign === "\u200c" || !isInvisible(sign.codePointAt(0)!);

/**
 * A name keeps its letters in every script (#card1606). `odd` is what cannot stand in it, and becomes "_". What nobody sees
 * goes: such a sign can show "photo\u202egnp.exe" as "photoexe.png".
 * >>> WHY NFC: "ö" can come as one sign or as two, and the same name would be two files.
 * >>> RULE: a name that is too long keeps its ending, because the ending says what the file is.
 */
function tidy(given: string, odd: RegExp, max: number): string {
  const name = [...given.normalize("NFC").replace(/\s/g, " ").trim()].filter(kept).join("").replace(odd, "_");
  const letters = [...name], ending = /\.[^. ]{1,16}$/u.exec(name)?.[0] ?? "";
  if (/^\.*$/.test(name)) return "file";
  return letters.length <= max ? name : letters.slice(0, max - [...ending].length).join("") + ending;
}

/** The name of a file that somebody makes in the Drive: a "/" in it is no folder. */
export const driveName = (given: string): string => tidy(given, ODD, 160);
/** The name an uploaded file gets in the Drive. */
export const driveFileName = (given: string): string => driveName(lastPart(given));
/** The name a file gets among a project's assets. */
export const assetFileName = (given: string): string => tidy(lastPart(given), ODD_IN_ASSETS, 120);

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
