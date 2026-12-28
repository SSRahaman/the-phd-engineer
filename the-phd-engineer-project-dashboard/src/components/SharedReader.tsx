"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useSearchParams } from "next/navigation";
import { Download, Folder, FileText, GraduationCap } from "lucide-react";
import { DOC_AUDIENCES, DocPageList } from "./DocPageList";
import { Dropdown } from "./Dropdown";
import { MarkdownViewer } from "./MarkdownViewer";
import { PageText, useOpenPage, usePageText } from "./PageText";
import { Screenshots } from "./PathTree";
import { buildPageTree, firstPage, folderTrail } from "@/lib/docs/pageTree";
import { RelativeTime } from "./ui/RelativeTime";
import { Dialog } from "./ui/Dialog";

type Entry = { id: string; title: string };
type Named = { id: string; name: string };
type Item = { email: string; title: string } & (
  | { type: "docs"; download: boolean; pages: (Entry & { path: string | null; kind: string; updatedAt: string })[]; images: {name: string; url: string}[] }
  | { type: "folder"; path: Named[]; nodes: (Named & {kind: string})[] }
  | { type: "project"; description?: string; boards: {title: string; columns: {title: string; cards: string[]}[]}[] }
  | { type?: undefined; items: (Entry & {type: string})[] }
);

export function SharedReader({ id }: { id: string }) {
  const [folder, setFolder] = useState("");
  const page = useSearchParams().get("page") ?? "";
  const [state, setState] = useState<{ url: string; item?: Item; status: number }>();
  const [md, setMd] = useState<{ title: string; value: string } | null>(null);
  const url = "/api/shared?id=" + id + (folder ? "&folder=" + encodeURIComponent(folder) : "");
  const listUrl = url + "&list=1", checkUrl = url + "&check=1";
  /** The documentation page on screen: the one in the address, or the first of the list. */
  const shown = useRef("");
  const again = useRef(() => {});
  const login = "/api/auth/google/start?next=" + encodeURIComponent("/shared" + (id ? "?id=" + id + (page && "&page=" + encodeURIComponent(page)) : ""));
  useEffect(() => {
    let active = true;
    let seq = 0;
    async function load() {
      const current = ++seq;
      try {
        const r = await fetch(listUrl, { cache: "no-store" });
        const item: Item | undefined = r.ok ? await r.json() : undefined;
        if (active && seq === current) {
          setState({ url, item, status: r.status });
          if (!item) setMd(null);
        }
      } catch { if (active && seq === current) setState({ url, status: 0 }); }
    }
    void load();
    const refresh = () => { if (!document.hidden) void load(); };
    again.current = refresh;
    // >>> WHY the minute only asks whether this is still shared: a guest must lose the page soon after
    // the owner ends it, and the list costs a billed read for each page of the project (#card1354).
    // New pages show when the guest comes back to the tab or opens the link again.
    const check = async () => {
      if (document.hidden) return;
      const r = await fetch(checkUrl + (shown.current && "&page=" + shown.current), { cache: "no-store" }).catch(() => null);
      if (active && r?.status !== 204) void load();
    };
    // The guest's own list of links holds nothing that can be taken away while it is read.
    const timer = id ? window.setInterval(() => void check(), 60000) : undefined;
    window.addEventListener("pageshow", refresh);
    // A guest has no live connection (lib/liveConnection.ts), which looks for the server in the rest of the dashboard.
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { active = false; clearInterval(timer); window.removeEventListener("pageshow", refresh); window.removeEventListener("online", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [id, url, listUrl, checkUrl]);

  async function signOut() {
    const res = await fetch("/api/shared", { method: "DELETE" }).catch(() => null);
    if (res?.ok) window.location.replace("/shared");
    else setState({ url, status: 0 });
  }
  const current = state?.url === url ? state : undefined;
  const item = current?.item;
  async function showFile(file: Named) {
    const r = await fetch(url + "&file=" + encodeURIComponent(file.id)).catch(() => null);
    setMd({ title: file.name, value: r?.ok ? await r.text() : "This file is unavailable." });
  }
  return <div className="shared-reader stack">
    <header className="toolbar">
      <span className="cluster"><GraduationCap size={20} aria-hidden /><strong>PhD Engineer</strong>{id && <span className="meta">Guest Portal</span>}</span>
      {item && <span className="cluster push-end"><span className="meta">{item.email}</span><button type="button" className="btn btn-sm" onClick={signOut}>Sign out</button></span>}
    </header>
    {!current ? <p role="status">Checking access…</p> : !item ?
      <section className="panel stack">
        <h1 className="page-title">{current.status === 401 ? "Guest Portal" : current.status === 404 ? "Access unavailable" : "Could not open this item"}</h1>
        <p>{current.status === 401 ? "Sign in with the Google account the owner chose to see the items shared with you." : current.status === 404 ? "Check your Google account or ask the owner for access. The item may have moved." : "Check your connection and try again."}</p>
        <div className="cluster">
          {current.status !== 401 && current.status !== 404 && <button type="button" className="btn" onClick={() => again.current()}>Try again</button>}
          <a className="btn btn-primary" href={login}>{current.status === 404 ? "Try another Google account" : "Sign in with Google"}</a>
          {current.status === 404 && <><a href="/shared" className="btn">Guest Portal</a><button type="button" className="btn" onClick={signOut}>Sign out</button></>}
        </div>
      </section>
      : <>
        {id && <div><a className="link" href="/shared">Guest Portal</a></div>}
        <header className="toolbar">
          <h1 className="page-title">{item.title || "Guest Portal"}</h1>
          {id && <span className="meta">View only</span>}
          {item.type === "docs" && item.download && <a className="btn btn-sm push-end" href={url + "&zip=1"}><Download size={14} aria-hidden />Download ZIP</a>}
        </header>
        {!item.type && <div className="panel stack">
          {item.items.length === 0 && <p>No items have been shared with this email.</p>}
          {item.items.map(g => <a key={g.id} className="link" href={"/shared?id=" + g.id}>{g.title} · {g.type}</a>)}
        </div>}
        {item.type === "docs" && <SharedDocs item={item} id={id} shownRef={shown} />}
        {item.type === "project" && <>
          {item.description && <MarkdownViewer value={item.description} rich restricted="shared" title={item.title} />}
          {item.boards.map((board,i) => <section key={i} className="panel stack">
            <h2 className="section-title">{board.title}</h2>
            {board.columns.map((column,j) => <div key={j} className="stack-sm">
              <h3>{column.title} · {column.cards.length}</h3>
              {column.cards.map((card,k) => <p key={k}>{card}</p>)}
            </div>)}
          </section>)}
        </>}
        {item.type === "folder" && <section className="panel stack">
          <nav className="crumbs" aria-label="Folder path">{item.path.map(n =>
            <button key={n.id} type="button" className="btn btn-sm" onClick={() => setFolder(n.id)}>{n.name}</button>)}</nav>
          {!item.nodes.length && <p>This folder is empty.</p>}
          {item.nodes.map(n => <div className="cluster" key={n.id}>
            {n.kind === "folder" ?
              <button className="btn" type="button" onClick={() => setFolder(n.id)}><Folder size={16} aria-hidden />{n.name}</button> :
              <><FileText size={16} aria-hidden /><a className="link" href={url + "&file=" + encodeURIComponent(n.id)} target="_blank" rel="noreferrer">{n.name}</a>
                {/\.(md|markdown)$/i.test(n.name) && <button type="button" className="btn btn-sm" onClick={() => void showFile(n)}>Preview Markdown</button>}</>}
          </div>)}
          <Dialog open={!!md} title={md?.title} onClose={() => setMd(null)} wide>{md && <MarkdownViewer value={md.value} restricted="file" title={md.title} />}</Dialog>
        </section>}
      </>}
  </div>;
}

function SharedDocs({ item, id, shownRef }: { item: Extract<Item, { type: "docs" }>; id: string; shownRef: RefObject<string> }) {
  const [audience, setAudience] = useState("");
  const opened = useOpenPage("/shared?id=" + id);
  // >>> RULE: derive every choice and the open page from the latest grant response.
  // A single-page link must never ask for the rest of the project.
  const choices = DOC_AUDIENCES.filter(a => item.pages.some(p => p.kind === a.value));
  const chosen = item.pages.find(p => p.id === opened.id);
  const current = choices.find(a => a.value === (chosen?.kind ?? audience)) ?? choices[0];
  const pages = item.pages.filter(p => p.kind === current?.value);
  const page = chosen ?? firstPage(buildPageTree(pages));
  const text = usePageText(page, "/api/shared?id=" + id + "&page=" + page?.id);
  useEffect(() => { shownRef.current = page?.id ?? ""; }, [shownRef, page?.id]);

  return (
    <>
      {choices.length > 1 && <div className="toolbar">
        <Dropdown size="sm" width={180} ariaLabel="Audience" value={current.value} options={choices}
          onChange={value => { setAudience(value); opened.open(""); }} />
      </div>}
      <div className="two-pane docs-layout">
        <DocPageList key={current?.value} pages={pages} selected={page?.id} onSelect={opened.open}>
          <Screenshots images={item.images} />
        </DocPageList>
        {page && <article className="panel stack" aria-label={page.title}>
          <header className="panel-header">
            <h2 className="section-title">{page.title}</h2>
            <span className="cluster">
              {folderTrail(page.path) && <span className="meta">{folderTrail(page.path)}</span>}
              <span className="meta">Updated <RelativeTime iso={page.updatedAt} /></span>
            </span>
          </header>
          <PageText text={text} page={page} pages={item.pages} opened={opened} value={text.copy?.content ?? ""} title={page.title} restricted="shared" />
        </article>}
      </div>
    </>
  );
}
