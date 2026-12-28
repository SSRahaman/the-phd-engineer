"use client";
import { Fragment, useDeferredValue, useState, type ReactNode } from "react";
import type { AppApiAnswer } from "@/lib/appApi";
import { argText, fieldText, holdsAny, matching, stillThere, type ApiDocType, type ApiEntry, type ApiFunction } from "@/lib/appApiText";
import { plural } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { Dropdown } from "./Dropdown";
import { Badge } from "./ui/Badge";
import { CopyButton } from "./ui/CopyButton";
import { EmptyState } from "./ui/EmptyState";
import { LoadFailed } from "./ui/LoadFailed";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";

/*
  What an app of this bench offers to a phone app or any other program: its functions with their arguments and an address to
  copy, and its DocTypes with their fields (#card1670). `phd` read them from the code (lib/appApi.ts); Claude gets the same list
  with `phd_app_api`.

  >>> WHY 40 rows at a time: an app can have 300 functions, and the search goes through all of them, also the ones not drawn.
  >>> RULE: "there is none" stands here only when a computer said so. An older phd sends no list, and then this says what to do.
*/

const STEP = 40;
const keyOf = (e: { app: string; branch: string | null }) => `${e.app}\n${e.branch ?? ""}`;

function FunctionRow({ f }: { f: ApiFunction }) {
  const path = f.name.split("."), short = path.pop();
  return (
    <li className="row is-top">
      <span className="row-main">
        <span className="cluster">
          {/* On a phone a long address goes on behind a dot, and not in the middle of a word. */}
          <span className="row-title mono">{path.map((p, i) => <Fragment key={i}><span className="muted">{p}.</span><wbr /></Fragment>)}{short}</span>
          {f.guest && <Badge tone="warn">No sign-in needed</Badge>}
          {f.methods.map((m) => <Badge key={m}>{m}</Badge>)}
        </span>
        <span className="row-meta">{f.args.length ? f.args.map((a) => <span key={a.name} className="mono">{argText(a)}</span>) : <span>No arguments</span>}</span>
        {f.about && <span className="meta">{f.about}</span>}
      </span>
      <span className="row-end is-inline"><CopyButton text={f.name} name={`Copy the address of ${short}`} /></span>
    </li>
  );
}

function DocTypeRow({ d, find }: { d: ApiDocType; find: string }) {
  const all = d.fields.length + d.more;
  // Found by a word that only a field holds, the row says which.
  const hits = d.fields.filter((x) => holdsAny([x.name, x.to], find)).slice(0, 6);
  return (
    <li className="row">
      <div className="row-main">
        <span className="row-title">{d.name}</span>
        <span className="row-meta">
          {d.module && <span>{d.module}</span>}
          {d.single && <span>One record, like settings</span>}
          {d.table && <span>Rows inside another DocType</span>}
          {all === 0 && <span>No fields</span>}
        </span>
        {hits.length > 0 && <span className="row-meta">{hits.map((x) => <span key={x.name} className="mono">{x.name}</span>)}</span>}
        {all > 0 && (
          <details>
            <summary className="link">{plural(all, "field")}</summary>
            <dl className="facts row-detail">
              {d.fields.map((x) => <Fragment key={x.name}><dt className="mono">{x.name}</dt><dd>{fieldText(x)}</dd></Fragment>)}
              {d.more > 0 && <><dt>And</dt><dd>{plural(d.more, "more field")} that the list has no room for</dd></>}
            </dl>
          </details>
        )}
      </div>
    </li>
  );
}

/** One of the two lists, 40 rows at a time. `left`: what phd had no room for. */
function Part<T extends { name: string }>({ title, noun, rows, left, find, row }: { title: string; noun: string; rows: T[]; left: number; find: string; row: (x: T) => ReactNode }) {
  const [step, setStep] = useState({ find, n: STEP }), n = step.find === find ? step.n : STEP;
  if (!rows.length) return null;
  // The button moves down with the new rows, or goes away. A keyboard carries on at the first new one, as in a lane of the board.
  function more(button: HTMLElement) {
    const list = button.parentElement?.previousElementSibling;
    setStep({ find, n: n + STEP });
    requestAnimationFrame(() => list?.children[n]?.querySelector<HTMLElement>("button, summary")?.focus());
  }
  return (
    <section className="stack-sm" aria-label={title}>
      <h3 className="h3">{title} <span className="count" aria-label={plural(rows.length, noun)}>{rows.length}</span></h3>
      <ul className="list card">{rows.slice(0, n).map(row)}</ul>
      {rows.length > n && <div><button type="button" className="btn btn-sm" onClick={(e) => more(e.currentTarget)}>Show {Math.min(STEP, rows.length - n)} more</button></div>}
      {left > 0 && rows.length <= n && <p className="hint">This app has {plural(left, `more ${noun}`)}. The list has no room for {left === 1 ? "it" : "them"}.</p>}
    </section>
  );
}

/** `none`: what stands here when no computer has sent a list. */
export function AppApiPanel({ projectId, none }: { projectId: string; none?: ReactNode }) {
  const [pick, setPick] = useState<Pick<ApiEntry, "app" | "branch"> | null>(null);
  const [query, setQuery] = useState(""), find = useDeferredValue(query);
  const chosen = pick && `?${new URLSearchParams({ app: pick.app, ...(pick.branch && { branch: pick.branch }) })}`;
  const { data, failed, reload } = useFetched<AppApiAnswer>(`/api/projects/${projectId}/app-api${chosen ?? ""}`);
  // The choice stays while another list is on its way.
  const [seen, setSeen] = useState<ApiEntry[]>([]);
  if (data && data.lists !== seen) setSeen(data.lists);
  // With a choice that is gone, the page said that no computer has sent a list, and gave no way to the others (#card1718).
  const there = data && pick && stillThere(pick, data.lists);
  if (data && pick && there !== pick) setPick(there ?? null);
  useLive({ areas: ["index"], projectId }, reload);

  if (data?.lists.length === 0 && none) return none;
  const api = data?.api, lists = [...(data?.lists ?? seen)].sort((a, b) => a.app.localeCompare(b.app));
  const now = pick ?? api, several = (e: ApiEntry) => lists.filter((l) => l.app === e.app).length > 1;
  const shown = api && matching(api, find), n = shown ? shown.functions.length + shown.docTypes.length : 0, total = api ? api.functions.length + api.docTypes.length : 0;

  return (
    <section className="panel" aria-labelledby="app-api">
      <header className="panel-header">
        <h2 id="app-api" className="section-title">Functions and DocTypes</h2>
        {api && <span className="meta">Read <RelativeTime iso={api.at} /> by {api.deviceName ?? "a computer"}{api.branch && <> on branch <span className="mono">{api.branch}</span></>}</span>}
      </header>
      <div className="stack">
        <p className="hint">What a phone app or another program can use in this app. A program calls a function at <code className="code">/api/method/</code> and its address. Claude reads the same list on any computer.</p>
        {(lists.length > 1 || total > 0) && (
          <div className="toolbar">
            {lists.length > 1 && now && (
              <Dropdown value={keyOf(now)} size="sm" width={220} ariaLabel="Show the functions and DocTypes of" options={lists.map((e) => ({ value: keyOf(e), label: several(e) ? `${e.app} (${e.branch ?? "no branch"})` : e.app }))}
                onChange={(v) => setPick(lists.find((e) => keyOf(e) === v) ?? null)} />
            )}
            {total > 0 && <input className="input input-sm w-search" type="search" aria-label="Search functions, DocTypes and fields" placeholder="Search functions and fields" value={query} onChange={(e) => setQuery(e.target.value)} />}
            {find.trim() && total > 0 && <span className="meta" role="status">{n} of {total}</span>}
          </div>
        )}
        {data === undefined && <Spinner label="Loading the functions and DocTypes" />}
        {failed && <LoadFailed what="The functions and DocTypes" line {...failed} />}
        {data && !api && <EmptyState title="No computer has sent this list yet." body={<>Run <code className="code">{"phd\u00a0index"}</code> in the bench folder. If nothing comes, get the newest phd on <strong>Connect</strong> first.</>} />}
        {api && total === 0 && <EmptyState title={`${api.app} has no function that another program can call, and no DocType.`} />}
        {shown && total > 0 && n === 0 && <p className="muted">Nothing matches. Every word must be found.</p>}
        {shown && <Part key={`f${keyOf(api)}`} title="Functions" noun="function" rows={shown.functions} left={api.left.functions} find={find} row={(f) => <FunctionRow key={f.name} f={f} />} />}
        {shown && <Part key={`d${keyOf(api)}`} title="DocTypes" noun="DocType" rows={shown.docTypes} left={api.left.docTypes} find={find} row={(d) => <DocTypeRow key={d.name} d={d} find={find} />} />}
      </div>
    </section>
  );
}
