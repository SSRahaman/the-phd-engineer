"use client";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Maximize2 } from "lucide-react";
import { headingSlug } from "@/lib/docs/links";
import { renderMarkdown, renderRich, type RelativeLinks } from "@/lib/markdown";
import { Dialog } from "./ui/Dialog";

/**
 * The text in the full-screen window. It stays open while links are followed, so it remembers where each
 * page was left. The browser does that for its own window only, and Back would show the earlier page at
 * the place where the other one was read.
 */
function ReaderContent({ page, children }: { page: string; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  const left = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const scroller = content.current?.parentElement, places = left.current;
    if (!scroller) return;
    scroller.scrollTop = places.get(page) ?? 0;
    const keep = () => { places.set(page, scroller.scrollTop); };
    scroller.addEventListener("scroll", keep, { passive: true });
    return () => scroller.removeEventListener("scroll", keep);
  }, [page]);
  return <div ref={content} className="reader-content">{children}</div>;
}

export function FullScreenReader({ children, title = "Markdown", previewOnly = false, page = "" }: {
  children: ReactNode; title?: string; previewOnly?: boolean;
  /** Which page this is, where links lead from one to another. */
  page?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="md-view">
      <button type="button" className={previewOnly ? "btn btn-sm" : "icon-btn icon-btn-sm reader-action"}
        aria-label={previewOnly ? "Preview Markdown in full screen" : "Read in full screen"}
        title="Read in full screen" onClick={() => setOpen(true)}>
        <Maximize2 size={15} aria-hidden />{previewOnly && "Preview Markdown"}
      </button>
      {!previewOnly && children}
      <Dialog open={open} title={title} fullScreen onClose={() => setOpen(false)}>
        <ReaderContent page={page}>{children}</ReaderContent>
      </Dialog>
    </div>
  );
}

/** The heading a link names. The second "Steps" on a page is "steps-1", as on GitHub. */
function headingAt(text: Element, slug: string): HTMLElement | undefined {
  const seen = new Map<string, number>();
  return [...text.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")].find((h) => {
    const own = headingSlug(h.textContent ?? ""), before = seen.get(own) ?? 0;
    seen.set(own, before + 1);
    return (before ? `${own}-${before}` : own) === slug;
  });
}

/** What the text needs to open its links to other pages in place. Docs and the Guest Portal pass it (PageText.tsx). */
export interface PageLinks extends RelativeLinks {
  /** The ID of the page these links are on. */
  page: string;
  /** Open the page at this address and answer true, or answer false to leave the link to the browser. */
  follow: (href: string) => boolean;
  /** Set when a link opened this page: where to start reading. A new object each time. */
  start: { heading: string } | null;
}

function RenderedText({ html, className, links }: { html: string; className?: string; links?: PageLinks }) {
  const box = useRef<HTMLDivElement>(null);
  const start = links?.start;
  /* >>> WHY after the render: the link can be far down the page it was on, and the new page has to start
     at its title or at the heading the link names. The focus moves too, because the link that had it is
     gone, and a screen reader reads the title at that moment. */
  useEffect(() => {
    const text = box.current;
    if (!start || !text) return;
    const heading = start.heading ? headingAt(text, start.heading) : undefined;
    (heading ?? text.closest(".reader-content, .panel") ?? text).scrollIntoView({ block: "start" });
    const title = heading ?? text.closest(".dialog, .panel")?.querySelector("h2");
    if (!title) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }, [start]);
  function follow(e: MouseEvent) {
    // With a key held the reader asks the browser for a new tab, which opens the same page by its address.
    if (!links || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const href = (e.target as Element).closest("a")?.getAttribute("href");
    if (href && links.follow(href)) e.preventDefault();
  }
  return <div ref={box} className={"phd-rich " + (className || "")} tabIndex={className?.includes("scroll-box") ? 0 : undefined}
    onClick={links && follow} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function MarkdownViewer({ value, className, rich, title, restricted, previewOnly, instead, links }: {
  value: string; className?: string; rich?: boolean; title?: string;
  restricted?: "shared" | "file"; previewOnly?: boolean;
  /** Shown in place of the text while it is on its way. Full screen stays open meanwhile. */
  instead?: ReactNode;
  links?: PageLinks;
}) {
  let html = rich ? renderRich(value) : renderMarkdown(value, links);
  // External pictures can track a reader. Shared pages may load only their
  // signed-in screenshot route, and link to the web or to a page of a grant. An untrusted file
  // preview has no active URLs.
  if (restricted) {
    html = html.replace(/<img [^>]*>/gi, tag =>
      restricted === "shared" && /^<img src="\/api\/shared\?id=[a-f0-9]{32}&(?:amp;)?(?:page=[\w-]+&(?:amp;)?)?file=[\w.-]+"/.test(tag) ? tag : "[image]");
    html = html.replace(/<a [^>]*>/gi, tag => restricted === "shared" && /^<a href="(?:https?:\/\/|\/shared\?id=[a-f0-9]{32}&(?:amp;)?page=[\w-]+["#])/.test(tag) ? tag : "<a>");
  }
  return <FullScreenReader title={title} previewOnly={previewOnly} page={links?.page}>
    {instead ?? <RenderedText html={html} className={className} links={links} />}
  </FullScreenReader>;
}
