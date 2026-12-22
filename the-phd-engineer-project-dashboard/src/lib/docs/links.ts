import { pathKeyOf } from "./contract";

/*
  Links between documentation pages: "[Refunds](../returns/refund.md#who-can-do-it)". Pure, without
  React or a store, so the owner's Docs and the Guest Portal follow a link the same way.

  >>> RESTRICTION: a link opens only when its page is in the list that was passed in. For a guest that
  list is what the owner shared. A page that is not shared and a page that does not exist must come out
  the same, or the difference tells a guest that the page is there.
*/

/** `path` is the place inside the audience, as in pageTree.ts. None for a page written in the dashboard. */
export interface LinkedPage { id: string; kind: string; path?: string | null }
export interface PageLink { page: string; heading: string }

const decoded = (text: string): string | null => { try { return decodeURIComponent(text); } catch { return null; } };

/** A relative address as a path from the top of the documentation, read from the file it is written in. Null when it leads outside. */
export function pathFrom(file: string, relative: string): string | null {
  const parts = file.split("/").slice(0, -1), wanted = decoded(relative);
  if (wanted === null) return null;
  for (const part of wanted.split("/")) {
    if (part === "..") { if (!parts.length) return null; parts.pop(); }
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** A heading as the end of a link names it, the way GitHub and editors do: "Who can do this?" → "who-can-do-this". */
export function headingSlug(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "").replace(/ /g, "-");
}

/** The heading a web address names after its "#". */
export const headingOf = (hash: string): string => headingSlug(decoded(hash) ?? "");

/** Where a page is kept. A page written in the dashboard has the name it gets in a ZIP. */
const placeOf = (page: LinkedPage): string => `${page.kind} documentation/${page.path || `page-${page.id}.md`}`;

/** Follows the links written in `pages`, to `pages`. A link to a folder opens its README, as it does on GitHub. */
export function linksBetween(pages: readonly LinkedPage[]): (from: LinkedPage, target: string) => PageLink | null {
  // By `pathKeyOf`, like every other docs path: "Guides" and "guides" are one folder on a Mac.
  const places = new Map(pages.map((p) => [pathKeyOf(placeOf(p)), p.id]));
  return (from, target) => {
    const at = target.indexOf("#"), file = at < 0 ? target : target.slice(0, at);
    const heading = at < 0 ? "" : headingOf(target.slice(at + 1));
    if (!file) return { page: from.id, heading };
    const place = pathFrom(placeOf(from), file);
    if (place === null) return null;
    const page = places.get(pathKeyOf(place)) ?? places.get(pathKeyOf(place.replace(/\/?$/, "/README.md")));
    return page ? { page, heading } : null;
  };
}
