"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { buildPageTree, chooseFolders, choosePage, findPages, foldersOf, folderTrail, openFolders, type FolderChoices, type PageNode, type TreePage } from "@/lib/docs/pageTree";
import { plural } from "@/lib/fmt";
import { RelativeTime } from "./ui/RelativeTime";
import { scrollWithin } from "./ui/scrollWithin";

export const DOC_AUDIENCES = [{ value: "dev", label: "For developers" }, { value: "user", label: "For users" }];

type Page = TreePage & { updatedAt: string };
const NONE: Page[] = [];

/**
 * Both readers navigate their own already-authorized set of pages, in the folders they are kept in.
 *
 * >>> WHY buttons in nested lists and not the arrow-key tree of the Skills page: this list is
 * navigation, read by guests on phones. Every folder and page is an ordinary button, so touch,
 * Tab and a screen reader all work without knowing a tree's keys, and a project that keeps no
 * folders gets the plain list it always had.
 */
export function DocPageList({ pages: known, selected, onSelect, children }: {
  /** Undefined until an answer has named them: then nothing is counted, and nothing is "not there". */
  pages: Page[] | undefined;
  selected?: string;
  onSelect: (id: string) => void;
  children?: ReactNode;
}) {
  const pages = known ?? NONE;
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<FolderChoices>(new Map());
  const nav = useRef<HTMLElement>(null);
  const tree = useMemo(() => buildPageTree(pages), [pages]);
  const folders = foldersOf(tree).map(f => f.path);
  const term = query.trim();
  const matches = term ? findPages(tree, term) : pages;
  const current = pages.find(p => p.id === selected);
  // A link in the text can open a page too. Its folders open here, as when it is chosen from the list.
  const [shown, setShown] = useState(selected);
  if (shown !== selected) {
    setShown(selected);
    if (current) setChosen(choosePage(tree, pages.find(p => p.id === shown), current, chosen));
  }
  useEffect(() => {
    const list = nav.current?.querySelector(":scope > .list");
    scrollWithin(list, list?.querySelector('[aria-current="page"]')?.closest("li"));
  }, [selected]);
  const opened = openFolders(tree, current, chosen);
  const allOpen = opened.length === folders.length;

  function choose(page: Page) {
    onSelect(page.id);
    setChosen(choosePage(tree, current, page, chosen));
    // A reader may be several screens down a long page when choosing the next one.
    const layout = nav.current?.parentElement;
    if (layout && layout.getBoundingClientRect().top < 0) layout.scrollIntoView({ block: "start" });
  }

  const row = (p: Page, where = "") => (
    <li className={`row${p.id === selected ? " is-selected" : ""}`} key={p.id}>
      <span className="row-main">
        <button type="button" className="row-title row-link" aria-current={p.id === selected ? "page" : undefined} onClick={() => choose(p)}>{p.title}</button>
        <span className="row-meta">{where || <RelativeTime iso={p.updatedAt} />}</span>
      </span>
    </li>
  );
  const branch = (nodes: PageNode<Page>[]): ReactNode => nodes.map(node => {
    if (node.kind === "page") return row(node.page);
    const open = opened.includes(node.path);
    return (
      <li className="docs-folder" key={`folder:${node.path}`}>
        <button type="button" className="row" aria-expanded={open} title={node.path} onClick={() => setChosen(chooseFolders(chosen, [node.path], !open))}>
          <span className="tree-icon" aria-hidden>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
          <span className="row-title">{node.label}</span>
          <span className="meta push-end">{plural(node.count, "page")}</span>
        </button>
        {open && <ul className="list">{branch(node.children)}</ul>}
      </li>
    );
  });

  return (
    <nav ref={nav} className="docs-pages stack-sm" aria-label="Documentation pages">
      <div className="cluster">
        <h2 className="section-title">Pages</h2>
        <span className="meta push-end" role="status">{known && (term ? `${matches.length} of ${pages.length}` : pages.length)}</span>
        {folders.length > 1 && !term && (
          <button type="button" className="btn btn-sm" onClick={() => setChosen(chooseFolders(chosen, folders, !allOpen))}>{allOpen ? "Collapse all" : "Expand all"}</button>
        )}
      </div>
      {(pages.length > 1 || query) && <input type="search" className="input input-sm" aria-label="Search pages" placeholder="Search pages" value={query} onChange={e => setQuery(e.target.value)} />}
      {!known ? null : !matches.length ? <p className="muted">{term ? "No matching pages." : "No pages yet."}</p>
        : <ul className="list card">{term ? matches.map(p => row(p, folderTrail(p.path))) : branch(tree)}</ul>}
      {children}
    </nav>
  );
}
