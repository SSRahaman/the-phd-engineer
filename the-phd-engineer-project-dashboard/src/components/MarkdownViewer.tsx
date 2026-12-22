"use client";
import { useState, type ReactNode } from "react";
import { Maximize2 } from "lucide-react";
import { renderMarkdown, renderRich } from "@/lib/markdown";
import { Dialog } from "./ui/Dialog";

export function FullScreenReader({ children, title = "Markdown", previewOnly = false }: {
  children: ReactNode; title?: string; previewOnly?: boolean;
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
        <div className="reader-content">{children}</div>
      </Dialog>
    </div>
  );
}

export function MarkdownViewer({ value, className, rich, title, restricted, previewOnly, instead }: {
  value: string; className?: string; rich?: boolean; title?: string;
  restricted?: "shared" | "file"; previewOnly?: boolean;
  /** Shown in place of the text while it is on its way. Full screen stays open meanwhile. */
  instead?: ReactNode;
}) {
  let html = rich ? renderRich(value) : renderMarkdown(value);
  // External pictures can track a reader. Shared pages may load only their
  // signed-in screenshot route. An untrusted file preview has no active URLs.
  if (restricted) {
    html = html.replace(/<img [^>]*>/gi, tag =>
      restricted === "shared" && /^<img src="\/api\/shared\?id=[a-f0-9]{32}&(?:amp;)?(?:page=[\w-]+&(?:amp;)?)?file=[\w.-]+"/.test(tag) ? tag : "[image]");
    html = html.replace(/<a [^>]*>/gi, tag => restricted === "shared" && /^<a href="https?:\/\//.test(tag) ? tag : "<a>");
  }
  return <FullScreenReader title={title} previewOnly={previewOnly}>
    {instead ?? <div className={"phd-rich " + (className || "")} tabIndex={className?.includes("scroll-box") ? 0 : undefined}
      dangerouslySetInnerHTML={{ __html: html }} />}
  </FullScreenReader>;
}
