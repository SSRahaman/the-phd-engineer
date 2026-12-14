"use client";
import { Suspense } from "react";
import { GUIDE } from "@/lib/guide";
import { renderMarkdown } from "@/lib/markdown";
import { PageHeader } from "./ui/PageHeader";
import { useTabParam } from "./ui/Tabs";

/*
  Guide — the manual: setting up, connecting Claude, the working loop, and the reference of
  commands and tools. The same text is served to Claude at /api/guide.

  >>> The section is in the URL (`?section=`), so a link to one section can be sent to someone.
  >>> A rail of sections instead of a tab bar: there are too many, with names too long, for one row.
*/

const SECTIONS = GUIDE.map((s) => ({ id: s.id, label: s.title }));

export function GuideView() {
  // The section is read from the URL (useSearchParams), which needs a Suspense boundary.
  return <Suspense fallback={<PageHeader title="Guide" />}><Sections /></Suspense>;
}

function Sections() {
  const [active, setActive] = useTabParam("section", SECTIONS, GUIDE[0].id);
  const section = GUIDE.find((s) => s.id === active) ?? GUIDE[0];
  return (
    <>
      <PageHeader title="Guide" />
      <div className="two-pane">
        <nav className="doc-rail" aria-label="Guide sections">
          {GUIDE.map((s) => (
            <button key={s.id} type="button" className="nav-item" aria-current={s.id === section.id ? "true" : undefined} onClick={() => setActive(s.id)}>{s.title}</button>
          ))}
        </nav>
        <article className="panel" aria-labelledby="guide-section">
          <header className="panel-header"><h2 id="guide-section" className="section-title">{section.title}</h2></header>
          <div className="phd-rich" dangerouslySetInnerHTML={{ __html: renderMarkdown(section.body) }} />
        </article>
      </div>
    </>
  );
}
