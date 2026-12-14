import Link from "next/link";

/**
 * Previous / next for a list that is read a page at a time. Renders nothing for a single page.
 * `hrefFor(page)` builds the link, so the page number lives in the URL and survives a reload.
 */
export function Pager({ page, pages, hrefFor }: { page: number; pages: number; hrefFor: (page: number) => string }) {
  if (pages <= 1) return null;
  return (
    <nav className="pager" aria-label="Pages">
      {page > 1 ? <Link className="btn btn-sm" href={hrefFor(page - 1)} rel="prev">Previous</Link> : <span />}
      <span>Page {page} of {pages}</span>
      {page < pages ? <Link className="btn btn-sm" href={hrefFor(page + 1)} rel="next">Next</Link> : <span />}
    </nav>
  );
}
