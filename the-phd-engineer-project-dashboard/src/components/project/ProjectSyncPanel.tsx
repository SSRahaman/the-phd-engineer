"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { docsStamp } from "@/lib/docs/pageTree";
import { plural } from "@/lib/fmt";
import { Cloud, Laptop, RefreshCw } from "lucide-react";
import { CopyButton } from "../ui/CopyButton";
import { canManageDevice } from "../devices/canManage";
import { useRuntime } from "../RuntimeProvider";
import { useLive } from "@/lib/useLive";
import { toast } from "../Toaster";
import { LoadFailed } from "../ui/LoadFailed";
import { useFetched } from "../ui/useFetched";

type DeviceReport = {
  recent?:boolean; id:string; name:string; userId:string|null; hostname:string|null; root:string;
  status:string; detail?:string; offline?:boolean; branch?:string; commit?:string;
  checkedAt?:string; localAt?:string; contextAt?:string; count?:number;
  contextVersion?:string; version?:string;
};
type Status = {devices:DeviceReport[]; latest:string|null; files:{updatedAt:string}[]; ref:string; version:string; contextVersion:string};
const date = (v?:string|null) => v ? new Date(v).toLocaleString() : "—";

function Device({d, data, refresh}:{d:DeviceReport; data:Status; refresh:()=>void}) {
  const manage = canManageDevice(useRuntime(),d.userId);
  const [busy,setBusy] = useState(false);
  const recent = d.recent === true;
  const state = d.offline ? "Marked offline" : recent ? "Online" : "No recent report";
  const verified = d.status === "Synced" && recent && !d.offline;
  async function toggle() {
    setBusy(true);
    const r = await fetch("/api/devices/"+encodeURIComponent(d.id),{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({offline:!d.offline})}).catch(()=>null);
    setBusy(false);
    if (!r?.ok) return toast("Could not update this device. Check your access.","error");
    refresh();
  }
  return <li className="row row-top">
    <Laptop size={17} aria-hidden />
    <div className="row-main">
      <div className="cluster"><strong>{d.name}</strong><span className="meta">{state}</span>
        <strong>{verified ? "Fully synced" : d.offline || !recent ? "Last check · "+d.status : d.status}</strong></div>
      <div className="hint sync-path">{d.hostname && d.hostname !== d.name ? d.hostname + " · " : ""}<code>{d.root}</code> · {d.branch ? "Git · "+d.branch+" "+(d.commit || "").slice(0,8) : "Git not verified"}</div>
      <div className="hint">Local docs · {date(d.localAt)} · {plural(d.count ?? 0, "file")}</div>
      <div className="hint">Context · {d.contextVersion === data.contextVersion ? "Matches cloud" : "Waiting for update"} · {date(d.contextAt)}</div>
      <div className="hint">Last check · {date(d.checkedAt)}</div>
      {d.detail && <p className="error-text sync-path">{d.detail}</p>}
    </div>
    {manage && <button type="button" className="btn btn-sm" disabled={busy} title="Affects this computer across all projects" onClick={()=>void toggle()}>{d.offline ? "Resume device" : "Mark offline"}</button>}
  </li>;
}

export function ProjectSyncPanel({id,shown,onRefresh}:{id:string;shown?:string;onRefresh:()=>void}) {
  const {data,failed,reload} = useFetched<Status>("/api/projects/"+id+"/docs/sync");
  const { live } = useRuntime();
  // Set when a check should also bring the pages up to date: on the button, when the reader comes back
  // to the tab, and each minute where live updates are on.
  const due = useRef(false);
  const refresh = useCallback(() => { due.current = true; reload(); },[reload]);
  useLive({},(ev)=>{ if (!live && ev.action === "resync") refresh(); });
  useEffect(()=>{
    // >>> WHY only then: one check reads some 300 rows, and every page and card on a server that just started (#card1354).
    if (!live) return;
    const timer = setInterval(()=>{ if (!document.hidden) refresh(); },60000);
    return ()=>clearInterval(timer);
  },[live,refresh]);
  // >>> WHY the pages are asked for again only when they differ from what the dashboard holds: a bench
  // with a thousand files is a thousand reads in the database, and an open tab asked each minute with
  // nothing changed.
  // >>> RESTRICTION: only for a check that is `due`. New pages on the screen are checked at once (below);
  // acting on that check too downloads the whole list again and again while a sync uploads.
  useEffect(()=>{
    if (!data || shown === undefined || !due.current) return;
    due.current = false;
    if (docsStamp(data.files) !== shown) onRefresh();
  },[data,shown,onRefresh]);
  // Another list of pages is on the screen, so the status is asked for again. >>> WHY not for the first list: it
  // arrives a moment after this panel has asked, and each opening of Docs cost two checks (#card1369). And not for
  // a list that this status is about: a check that finds new pages brings them here itself.
  const listed = useRef(shown);
  useEffect(()=>{
    const first = listed.current === undefined;
    if (listed.current === shown) return;
    listed.current = shown;
    if (!first && !(data && docsStamp(data.files) === shown)) reload();
  },[shown,data,reload]);
  return <section className="panel stack-sm" aria-label="Project sync">
    <div className="toolbar">
      <h2 className="section-title">Project sync {data?.ref && <span className="meta">#{data.ref}</span>}</h2>
      <button type="button" className="btn btn-sm push-end" onClick={refresh}><RefreshCw size={14} aria-hidden/> Refresh status</button>
    </div>
    {failed && <LoadFailed what="The status of the computers" line {...failed} onRetry={refresh}/>}
    {data ? <>
      <div className="cluster"><Cloud size={16} aria-hidden/> Cloud docs · {date(data.latest)} · {plural(data.files.length, "file")}</div>
      {data.devices.length ? <ul className="list">{data.devices.map(d=><Device key={d.id} d={d} data={data} refresh={reload}/>)}</ul>
        : <p className="muted">Open each Git checkout and run <code>phd link --project {data.ref}</code> to connect it here.</p>}
    </> : !failed && <p role="status" className="hint">Checking device reports…</p>}
    <details>
      <summary className="link">How to sync a computer</summary>
      <div className="stack-sm">
        <p>Run this in the linked Git folder to get project context and sync documentation.</p>
        <div className="cluster"><code>phd context sync</code><CopyButton text="phd context sync" label="Copy sync command"/></div>
        <p className="hint">A computer looks for changes while someone works there in Claude Code. In between it says “No recent report”, which is normal. To have it look every minute too, run <code>phd context start</code> on it. Marking a computer offline pauses all its linked projects.</p>
        <p className="hint">Changed both copies? Compare them before editing. <code>phd docs pull</code> downloads safe changes. Review removals before running <code>phd docs sync --delete</code>.</p>
      </div>
    </details>
  </section>;
}
