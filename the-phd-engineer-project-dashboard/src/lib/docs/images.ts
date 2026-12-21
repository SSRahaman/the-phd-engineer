// Match only actual screenshots in this documentation scope. Resolving a link
// cannot reach a filesystem, an unrelated project, or an arbitrary stored object.
export function rewriteScreenshots<T extends { syncPath?: string | null }>(
  page: { content: string; syncPath?: string | null; kind: string },
  images: T[], url: (image: T) => string,
) {
  return page.content.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (original, alt, src) => {
    try {
      const parts = (page.syncPath || page.kind + " documentation/page.md").split("/").slice(0,-1);
      for (const part of decodeURIComponent(src).split("/")) {
        if (part === "..") { if (!parts.length) return original; parts.pop(); }
        else if (part !== ".") parts.push(part);
      }
      const path = parts.join("/");
      const image = images.find(i => i.syncPath === path);
      return image ? "![" + alt + "](" + url(image) + ")" : original;
    } catch { return original; }
  });
}
