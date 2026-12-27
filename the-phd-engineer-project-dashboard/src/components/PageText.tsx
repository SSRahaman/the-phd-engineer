"use client";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { headingOf, linksBetween, type LinkedPage, type PageLink } from "@/lib/docs/links";
import { noAnswer } from "@/lib/liveConnection";
import { MarkdownViewer } from "./MarkdownViewer";

/*
  The documentation page that is open and its text, for both readers: Docs and the Guest Portal.

  >>> WHY a request of its own: a bench holds a thousand pages, 19 MB with their text. The list brings
  titles, folders and dates, and the text comes when a page is opened.
*/

export interface PageCopy { title: string; content: string; updatedAt: string }
type Kept = PageCopy & { listed: string };

/**
 * Is this copy as new as the version the list names?
 * >>> RULE: a newer one counts as well. A text saved here is newer than its list until the list is read
 * again, and a page saved between the two requests arrives newer. Asked for again, an answer that was
 * under way before the save put the old text back, ready to be edited and saved over the new one.
 */
export const isCurrent = (copy: Pick<Kept, "listed" | "updatedAt"> | undefined, listed: string): boolean =>
  !!copy && (copy.listed === listed || copy.updatedAt >= listed);

/**
 * The text of `page`, asked for at `url`.
 *
 * It is asked for again when the list reports another version. The copy on screen stays until the new
 * one is in, so a sync does not empty the page someone is reading. A page opened before is shown at once.
 */
export function usePageText(page: { id: string; updatedAt: string } | null | undefined, url: string) {
  const [texts, setTexts] = useState<Readonly<Record<string, Kept>>>({});
  const [failed, setFailed] = useState("");
  const [turn, setTurn] = useState(0);
  const id = page?.id ?? "", listed = page?.updatedAt ?? "";
  const kept = id ? texts[id] : undefined;
  const latest = isCurrent(kept, listed);
  const wanted = id && !latest ? url : "";
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    const done = (copy: PageCopy | null) => {
      if (!alive) return;
      setFailed(copy ? "" : `${id} ${listed}`);
      if (copy) setTexts((all) => ({ ...all, [id]: { ...copy, listed } }));
    };
    fetch(wanted, { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<PageCopy>) : null)).then(done, () => { if (alive) noAnswer(); done(null); });
    return () => { alive = false; };
  }, [wanted, id, listed, turn]);
  return {
    copy: kept,
    /** The copy is the version the list shows, so it can be edited. */
    latest,
    failed: !!wanted && failed === `${id} ${listed}`,
    retry: () => { setFailed(""); setTurn((n) => n + 1); },
    /** What a save answered with. It needs no request. */
    keep: (saved: PageCopy & { id: string }) => setTexts((all) => ({ ...all, [saved.id]: { ...saved, listed: saved.updatedAt } })),
  };
}

/**
 * Which page is open. It is part of the web address, so a link, a reload and a new tab open the same
 * page. `list` is the address of the list without a page.
 *
 * >>> RULE: a followed link adds a step to the browser's history, and a choice from the list does not.
 * Back then returns to the page the link was on, and someone who looked through ten pages still leaves
 * the screen with one press (ui/Tabs.tsx).
 */
export function useOpenPage(list: string) {
  const id = useSearchParams().get("page") ?? "";
  // A new tab opened on "…&page=P#heading" starts at that heading.
  const [start, setStart] = useState<PageLink | null>(() => {
    const heading = typeof window === "undefined" ? "" : headingOf(window.location.hash.slice(1));
    return heading ? { page: id, heading } : null;
  });
  const address = (to: PageLink) => `${list}&page=${to.page}${to.heading && `#${to.heading}`}`;
  return {
    id, start, address,
    open(page: string) {
      window.history.replaceState(null, "", page ? address({ page, heading: "" }) : list);
      setStart(null);
    },
    /** Open the page of an address that `address` made. False when it is another address. */
    follow(href: string): boolean {
      const [, page, heading = ""] = href.startsWith(`${list}&page=`) ? /^([\w-]+)(?:#(.*))?$/.exec(href.slice(list.length + 6)) ?? [] : [];
      if (!page) return false;
      if (href !== window.location.pathname + window.location.search + window.location.hash) window.history.pushState(null, "", href);
      setStart({ page, heading });
      return true;
    },
  };
}

export function PageText({ text, title, value, restricted, page, pages, opened }: {
  text: ReturnType<typeof usePageText>; title: string; value: string; restricted?: "shared";
  page: LinkedPage;
  /** Every page this reader was given. >>> RESTRICTION: a link opens these and no others (docs/links.ts). */
  pages: readonly LinkedPage[];
  opened: ReturnType<typeof useOpenPage>;
}) {
  const links = useMemo(() => linksBetween(pages), [pages]);
  const failure = text.failed &&
    <div className="stack-sm"><p role="alert">{text.copy ? "This page has changed and the new text could not be loaded. You see the earlier text." : "This page could not be loaded."}</p><div><button type="button" className="btn btn-sm" onClick={text.retry}>Try again</button></div></div>;
  return <>
    {text.copy && failure}
    <MarkdownViewer title={title} value={value} restricted={restricted}
      instead={text.copy ? undefined : failure || <p className="muted" role="status">Loading the page…</p>}
      links={{
        page: page.id,
        address: (target) => { const to = links(page, target); return to && opened.address(to); },
        wordsOnly: restricted === "shared",
        follow: opened.follow,
        start: opened.start?.page === page.id ? opened.start : null,
      }} />
  </>;
}
