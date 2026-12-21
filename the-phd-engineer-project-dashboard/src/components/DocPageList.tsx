"use client";
import { useRef, useState, type ReactNode } from "react";
import { RelativeTime } from "./ui/RelativeTime";

export const DOC_AUDIENCES = [{ value: "dev", label: "For developers" }, { value: "user", label: "For users" }];

type Page = { id: string; title: string; updatedAt: string };

/** Both readers navigate their own already-authorized set of pages. */
export function DocPageList({ pages, selected, onSelect, children }: {
  pages: Page[];
  selected?: string;
  onSelect: (id: string) => void;
  children?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const nav = useRef<HTMLElement>(null);
  const term = query.trim().toLowerCase();
  const matches = term ? pages.filter(p => p.title.toLowerCase().includes(term)) : pages;

  function choose(id: string) {
    onSelect(id);
    // A reader may be several screens down a long page when choosing the next one.
    const layout = nav.current?.parentElement;
    if (layout && layout.getBoundingClientRect().top < 0) layout.scrollIntoView({ block: "start" });
  }

  return (
    <nav ref={nav} className="docs-pages stack-sm" aria-label="Documentation pages">
      <div className="cluster">
        <h2 className="section-title">Pages</h2>
        <span className="meta push-end" role="status">{term ? `${matches.length} of ${pages.length}` : pages.length}</span>
      </div>
      {(pages.length > 1 || query) && <input type="search" className="input input-sm" aria-label="Search pages" placeholder="Search pages" value={query} onChange={e => setQuery(e.target.value)} />}
      {!matches.length ? <p className="muted">{term ? "No matching pages." : "No pages yet."}</p> : (
        <ul className="list card">
          {matches.map(p => (
            <li className={`row${p.id === selected ? " is-selected" : ""}`} key={p.id}>
              <span className="row-main">
                <button type="button" className="row-title row-link" aria-current={p.id === selected ? "page" : undefined} onClick={() => choose(p.id)}>{p.title}</button>
                <span className="row-meta"><RelativeTime iso={p.updatedAt} /></span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {children}
    </nav>
  );
}
