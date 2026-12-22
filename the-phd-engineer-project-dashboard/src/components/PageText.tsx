"use client";
import { useEffect, useState } from "react";
import { MarkdownViewer } from "./MarkdownViewer";

/*
  The text of the documentation page that is open, for both readers: Docs and the Guest Portal.

  >>> WHY a request of its own: a bench holds a thousand pages, 19 MB with their text. The list brings
  titles, folders and dates, and the text comes when a page is opened.
*/

export interface PageCopy { title: string; content: string; updatedAt: string }
type Kept = PageCopy & { listed: string };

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
  // >>> RULE: compared with the version the LIST named, not with the copy's own. A page saved between the
  // two requests arrives newer than its list, and would be asked for without end.
  const latest = kept?.listed === listed;
  const wanted = id && !latest ? url : "";
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    const done = (copy: PageCopy | null) => {
      if (!alive) return;
      setFailed(copy ? "" : `${id} ${listed}`);
      if (copy) setTexts((all) => ({ ...all, [id]: { ...copy, listed } }));
    };
    fetch(wanted, { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<PageCopy>) : null)).then(done, () => done(null));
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

export function PageText({ text, title, value, restricted }: {
  text: ReturnType<typeof usePageText>; title: string; value: string; restricted?: "shared";
}) {
  const instead = text.failed
    ? <div className="stack-sm"><p role="alert">This page could not be loaded.</p><div><button type="button" className="btn btn-sm" onClick={text.retry}>Try again</button></div></div>
    : text.copy ? undefined : <p className="muted" role="status">Loading the page…</p>;
  return <MarkdownViewer title={title} value={value} restricted={restricted} instead={instead} />;
}
