import { pathKeyOf } from "./contract";
import { ancestorsOf, isWithin } from "./paths";

/*
  Documentation pages as the folders they are kept in, without React: which folder holds which
  page, in what order they are read, and what a search finds.

  >>> WHY a file apart from DocPageList.tsx: the owner's Docs tab and the Guest Portal draw the same
  list from different data. Every decision is made here and unit-tested (test/docsPageTree.test.ts).

  >>> WHY not the Skills tree (components/skills/fileView.ts): that one lists FILES by name, with
  sizes and what changed between two versions. A page is listed by its title and may have no file at
  all (written in the dashboard). They share the rules a reader sees — a chain of folders that each
  hold only the next is one row, "v2" comes before "v10" — and nothing else.

  >>> RESTRICTION: a folder exists only because a page the reader was given sits in it. Never add
  folders from another source: in the Guest Portal their names would tell a guest about pages that
  were not shared.
*/

export interface TreePage {
  id: string;
  title: string;
  /** Where the page is kept inside its audience: "sales_app/guides/01-start.md". None for a page written in the dashboard. */
  path?: string | null;
}

export interface PageFolder<P extends TreePage> {
  kind: "folder";
  /** The folder's path inside the audience, as it is spelled on disk. */
  path: string;
  /** What a reader sees: "Sales app", or "Sales app / Guides" for a chain drawn as one row. */
  label: string;
  /** Pages inside, all levels down. */
  count: number;
  children: PageNode<P>[];
}
export type PageNode<P extends TreePage> = PageFolder<P> | { kind: "page"; page: P };

/** "user documentation/sales_app/start.md" → "sales_app/start.md": the audience is already chosen above the list. */
export function pagePath(syncPath: string | null | undefined): string | null {
  return syncPath?.split("/").slice(1).join("/") || null;
}

/** "user documentation/screen shots/sales_app/order.png" → "sales_app/order.png". */
export function screenshotPath(syncPath: string | null | undefined): string {
  return syncPath?.split("/").slice(2).join("/") ?? "";
}

/**
 * A folder's name in plain words: "sales_app" → "Sales app", "01-getting-started" → "01 getting
 * started". A Frappe app folder can only be spelled the way code is, and the reader may not write
 * code. A name that already carries capitals ("iOS notes", "ADRs") and the hyphens of a date
 * ("2026-10-24") stay as written.
 */
export function folderLabel(name: string): string {
  const digit = (at: number): boolean => /\d/.test(name.charAt(at));
  const words = name.replace(/[_-]+/g, (gap, at: number) => (gap === "-" && digit(at - 1) && digit(at + 1) ? gap : " ")).trim() || name;
  const first = words.split(" ")[0];
  return first === first.toLowerCase() ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}

/** Where a page is kept, in words: "Sales app / Guides". Empty for a page in no folder. */
export function folderTrail(path: string | null | undefined): string {
  return path ? path.split("/").slice(0, -1).map(folderLabel).join(" / ") : "";
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const isReadme = (name: string): boolean => /^readme( |$)/i.test(name);

/*
  >>> RULE: pages are ordered by FILE name, not by title. The file name is where an author puts the
  order: "01-start", "02-board", "guide (part 2 of 3)". Titles lose it, because a title is the page's
  first heading and every part of a long guide has a different one.
*/
const orderName = (page: TreePage): string => page.path?.split("/").at(-1)?.replace(/\.md$/i, "") ?? page.title;

/** README explains its folder, so it is read first; then the folders; then the other pages. */
function rank<P extends TreePage>(node: PageNode<P>): { step: number; name: string } {
  if (node.kind === "folder") return { step: 1, name: node.label };
  const name = orderName(node.page);
  return { step: node.page.path && isReadme(name) ? 0 : 2, name };
}

/** The pages of one audience as folders, in reading order. Pages in no folder sit at the top level. */
export function buildPageTree<P extends TreePage>(pages: readonly P[]): PageNode<P>[] {
  const top: PageFolder<P> = { kind: "folder", path: "", label: "", count: 0, children: [] };
  // By `pathKeyOf`, like every other docs path: "Guides" and "guides" are one folder on a Mac.
  const folders = new Map([["", top]]);
  for (const page of pages) {
    let parent = top;
    for (const path of page.path ? ancestorsOf(page.path) : []) {
      let folder = folders.get(pathKeyOf(path));
      if (!folder) {
        folder = { kind: "folder", path, label: folderLabel(path.split("/").at(-1)!), count: 0, children: [] };
        folders.set(pathKeyOf(path), folder);
        parent.children.push(folder);
      }
      parent = folder;
    }
    parent.children.push({ kind: "page", page });
  }

  const settle = (folder: PageFolder<P>): PageFolder<P> => {
    const children = folder.children.map((c) => (c.kind === "folder" ? settle(c) : c));
    const [only] = children;
    if (folder !== top && children.length === 1 && only.kind === "folder") return { ...only, label: `${folder.label} / ${only.label}` };
    const ranked = children.map((node) => ({ node, ...rank(node) }));
    ranked.sort((a, b) => a.step - b.step || collator.compare(a.name, b.name));
    return { ...folder, children: ranked.map((r) => r.node), count: children.reduce((n, c) => n + (c.kind === "folder" ? c.count : 1), 0) };
  };
  return settle(top).children;
}

/** Every folder of the tree, outermost first. */
export function foldersOf<P extends TreePage>(tree: readonly PageNode<P>[]): PageFolder<P>[] {
  return tree.flatMap((n) => (n.kind === "folder" ? [n, ...foldersOf(n.children)] : []));
}

/** The pages in the order the tree shows them. */
export function pagesInOrder<P extends TreePage>(tree: readonly PageNode<P>[]): P[] {
  return tree.flatMap((n) => (n.kind === "folder" ? pagesInOrder(n.children) : [n.page]));
}

/** The folders on the way to a page, outermost first. */
export function foldersTo<P extends TreePage>(tree: readonly PageNode<P>[], page: P | undefined): string[] {
  const path = page?.path;
  return path ? foldersOf(tree).filter((f) => isWithin(path, f.path)).map((f) => f.path) : [];
}

/** The folders a reader opened (true) or closed (false). A folder not named here follows from the open page. */
export type FolderChoices = ReadonlyMap<string, boolean>;

/**
 * The folders to draw open: the ones the reader opened, the ones around the open page, and a folder
 * that is the whole list (one app, nothing beside it).
 *
 * >>> WHY worked out each time and not saved when the list first shows: the pages arrive after the
 * list does, and a sync can add or remove folders at any refresh. A new level above a folder the
 * reader opened is open too, or it would hide what they were looking at.
 */
export function openFolders<P extends TreePage>(tree: readonly PageNode<P>[], page: P | undefined, chosen: FolderChoices): string[] {
  const [only] = tree;
  const alone = tree.length === 1 && only.kind === "folder" ? only.path : null;
  const kept = [...chosen].filter(([, open]) => open).map(([path]) => path);
  return foldersOf(tree).map((f) => f.path).filter((path) => chosen.get(path)
    ?? (path === alone || (!!page?.path && isWithin(page.path, path)) || kept.some((k) => isWithin(k, path))));
}

/** The reader opened or closed these folders. */
export function chooseFolders(chosen: FolderChoices, paths: readonly string[], open: boolean): FolderChoices {
  return new Map([...chosen, ...paths.map((path) => [path, open] as const)]);
}

/**
 * The reader chose another page.
 *
 * >>> RULE: choosing a page never closes a folder. The folders around the page being left were open
 * only because of that page; unless they are kept, they shut and move the list under the pointer.
 */
export function choosePage<P extends TreePage>(tree: readonly PageNode<P>[], from: P | undefined, to: P, chosen: FolderChoices): FolderChoices {
  return chooseFolders(chosen, [...openFolders(tree, from, chosen), ...foldersTo(tree, to)], true);
}

/**
 * The page a reader starts on: the first one outside any folder, else the first one in the first
 * folder. A start page beside ten app folders must not lose its place to a page deep inside one.
 */
export function firstPage<P extends TreePage>(tree: readonly PageNode<P>[]): P | undefined {
  const page = tree.find((n) => n.kind === "page");
  if (page?.kind === "page") return page.page;
  const folder = tree.find((n) => n.kind === "folder");
  return folder?.kind === "folder" ? firstPage(folder.children) : undefined;
}

/**
 * Which copies of the pages a list holds. Two lists of one project with the same stamp hold the same
 * text, so an open tab can ask for this much and not for the whole list again (ProjectSyncPanel.tsx).
 */
export function docsStamp(rows: readonly { updatedAt: string }[]): string {
  return rows.map((r) => r.updatedAt).sort().join();
}

/**
 * The pages that match every word typed, in a title, a file name or the name of a folder around
 * the page ("sales refund" finds Refunds inside Sales app). Pages matched by their own title come
 * first: an app's name matches every page of that app.
 */
export function findPages<P extends TreePage>(tree: readonly PageNode<P>[], query: string): P[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const holds = (text: string): boolean => words.every((w) => text.toLowerCase().includes(w));
  const hits = pagesInOrder(tree).filter((p) => holds(`${p.title} ${p.path?.replace(/\.md$/i, "") ?? ""} ${folderTrail(p.path)}`));
  return [...hits.filter((p) => holds(p.title)), ...hits.filter((p) => !holds(p.title))];
}
