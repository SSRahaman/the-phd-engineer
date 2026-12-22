import { pathFrom } from "./links";

// Match only actual screenshots in this documentation scope. Resolving a link
// cannot reach a filesystem, an unrelated project, or an arbitrary stored object.
export function rewriteScreenshots<T extends { syncPath?: string | null }>(
  page: { content: string; syncPath?: string | null; kind: string },
  images: T[], url: (image: T) => string,
) {
  return page.content.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (original, alt, src) => {
    const path = pathFrom(page.syncPath || page.kind + " documentation/page.md", src);
    const image = path === null ? undefined : images.find(i => i.syncPath === path);
    return image ? "![" + alt + "](" + url(image) + ")" : original;
  });
}
