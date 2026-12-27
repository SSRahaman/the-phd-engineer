"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { GUIDE } from "@/lib/guide";
import { Dropdown } from "@/components/Dropdown";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { PICTURES } from "./guide/pictures";
import { PageHeader } from "./ui/PageHeader";
import { scrollWithin } from "./ui/scrollWithin";
import { useTabParam } from "./ui/Tabs";

/*
  Guide — the manual, for a person who has never seen the app. The same text is served to Claude at
  /api/guide.

  >>> The section is in the URL (`?section=`), so a link to one section can be sent to someone.
  >>> A rail of sections instead of a tab bar: there are too many, with names too long, for one row.
  On a phone the rail would push the text off the screen, so a dropdown takes its place.
  >>> Previous and Next follow the order of GUIDE: a new reader can go through it like a book.
  >>> A link from one section to another opens it in place, as in Docs: Back leads to the section it was on. Links to other
  pages of the app open a tab of their own, so the steps stay in view while they are followed.
*/

const SECTIONS = GUIDE.map((s) => ({ id: s.id, label: s.title }));
const OPTIONS = GUIDE.map((s) => ({ value: s.id, label: s.title }));
const GROUPS = [...new Set(GUIDE.map((s) => s.group))].map((name) => ({ name, sections: GUIDE.filter((s) => s.group === name) }));

export function GuideView() {
  // The section is read from the URL (useSearchParams), which needs a Suspense boundary.
  return <Suspense fallback={<PageHeader title="Guide" />}><Sections /></Suspense>;
}

function Sections() {
  const [active, setActive] = useTabParam("section", SECTIONS, GUIDE[0].id);
  const at = Math.max(0, GUIDE.findIndex((s) => s.id === active));
  const section = GUIDE[at], before = GUIDE[at - 1], after = GUIDE[at + 1];
  const rail = useRef<HTMLElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(section.id), reading = useRef(false);

  // Bring the current section into view in the rail by scrolling the RAIL only — never the page.
  useEffect(() => {
    scrollWithin(rail.current, rail.current?.querySelector('[aria-current="true"]'));
  }, [section.id]);

  /* >>> WHY after the render: the rail stays in view, so a section can be chosen far down the last
     one, and the new one has to start at its title. Previous and Next also move the focus there. A
     screen reader reads the title at that moment, so it must already be the new one. */
  useEffect(() => {
    if (shown.current === section.id) return;
    shown.current = section.id;
    if (reading.current) heading.current?.focus({ preventScroll: true });
    reading.current = false;
    heading.current?.scrollIntoView({ block: "nearest" });
  }, [section.id]);
  const turnTo = (id: string) => { reading.current = true; setActive(id); };
  const [start, setStart] = useState<{ page: string; heading: string } | null>(null);
  const links = {
    page: section.id,
    address: () => null,
    follow(href: string): boolean {
      const to = /^\/guide\?section=([\w-]+)$/.exec(href)?.[1];
      if (!GUIDE.some((s) => s.id === to)) return false;
      window.history.pushState(null, "", href);
      setStart({ page: to!, heading: "" });
      return true;
    },
    start: start?.page === section.id ? start : null,
  };
  return (
    <>
      <PageHeader title="Guide" />
      <div className="phone-only guide-pick"><Dropdown ariaLabel="Guide section" value={section.id} options={OPTIONS} onChange={setActive} width="100%" /></div>
      <div className="two-pane">
        <nav ref={rail} className="doc-rail guide-rail hide-phone" aria-label="Guide sections">
          {GROUPS.map((g) => (
            <div key={g.name} className="sidenav-group" role="group" aria-label={g.name}>
              <p className="nav-group-label" aria-hidden>{g.name}</p>
              {g.sections.map((s) => (
                <button key={s.id} type="button" className="nav-item" aria-current={s.id === section.id ? "true" : undefined} onClick={() => setActive(s.id)}>{s.title}</button>
              ))}
            </div>
          ))}
        </nav>
        <div className="stack">
          <article className="panel" aria-labelledby="guide-section">
            <header className="panel-header"><h2 ref={heading} id="guide-section" className="section-title guide-title" tabIndex={-1}>{section.title}</h2></header>
            <MarkdownViewer value={section.body} title={section.title} pictures={PICTURES} links={links} />
          </article>
          <nav className="pager" aria-label="Read on">
            {before ? <button type="button" className="btn" onClick={() => turnTo(before.id)}>Previous<span className="hide-phone"> · {before.title}</span></button> : <span />}
            {after ? <button type="button" className="btn" onClick={() => turnTo(after.id)}>Next · {after.title}</button> : <span />}
          </nav>
        </div>
      </div>
    </>
  );
}
