import { pathFrom } from "./links";

// Match only actual screenshots in this documentation scope. Resolving a link
// cannot reach a filesystem, an unrelated project, or an arbitrary stored object.
export function rewriteScreenshots<T extends { syncPath?: string | null }>(
  page: { content: string; syncPath?: string | null; kind: string },
  images: T[], url: (image: T) => string,
) {
  // The address is optional, so a picture without one is passed over once and not read again from each "![" in it, and
  // behind the last ")" no address ends. Otherwise a line of open pictures costs the square of its length (#card1565).
  const end = page.content.lastIndexOf(")") + 1;
  return page.content.slice(0, end).replace(/!\[([^\]]*)(?:\]\(([^)]+)\))?/g, (original, alt, src?: string) => {
    const path = src ? pathFrom(page.syncPath || page.kind + " documentation/page.md", src) : null;
    const image = path === null ? undefined : images.find(i => i.syncPath === path);
    return image ? "![" + alt + "](" + url(image) + ")" : original;
  }) + page.content.slice(end);
}
