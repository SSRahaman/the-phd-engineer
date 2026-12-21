"use client";
import { useEffect, useState } from "react";
import { Cloud, Laptop, RefreshCw } from "lucide-react";
import { CopyButton } from "../ui/CopyButton";
import { canManageDevice } from "../devices/canManage";
import { useRuntime } from "../RuntimeProvider";
import { toast } from "../Toaster";
import { useFetched } from "../ui/useFetched";

type DeviceReport = {
  recent?:boolean; id:string; name:string; userId:string|null; hostname:string|null; root:string;
  status:string; detail?:string; offline?:boolean; branch?:string; commit?:string;
  checkedAt?:string; localAt?:string; contextAt?:string; count?:number;
  contextVersion?:string; version?:string;
};
type Status = {devices:DeviceReport[]; latest:string|null; files:unknown[]; ref:string; version:string; contextVersion:string};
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
      <div className="hint">Local docs · {date(d.localAt)} · {d.count ?? 0} files</div>
      <div className="hint">Context · {d.contextVersion === data.contextVersion ? "Matches cloud" : "Waiting for update"} · {date(d.contextAt)}</div>
      <div className="hint">Last check · {date(d.checkedAt)}</div>
      {d.detail && <p className="error-text sync-path">{d.detail}</p>}
    </div>
    {manage && <button type="button" className="btn btn-sm" disabled={busy} title="Affects this computer across all projects" onClick={()=>void toggle()}>{d.offline ? "Resume device" : "Mark offline"}</button>}
  </li>;
}

export function ProjectSyncPanel({id,onRefresh}:{id:string;onRefresh:()=>void}) {
  const {data,reload} = useFetched<Status>("/api/projects/"+id+"/docs/sync");
  const refresh = () => {reload();onRefresh();};
  useEffect(()=>{
    const timer = setInterval(()=>{ if (!document.hidden) { reload();onRefresh(); } },60000);
    return ()=>clearInterval(timer);
  },[reload,onRefresh]);
  return <section className="panel stack-sm" aria-label="Project sync">
    <div className="toolbar">
      <h2 className="section-title">Project sync {data?.ref && <span className="meta">#{data.ref}</span>}</h2>
      <button type="button" className="btn btn-sm push-end" onClick={refresh}><RefreshCw size={14} aria-hidden/> Refresh status</button>
    </div>
    {data ? <>
      <div className="cluster"><Cloud size={16} aria-hidden/> Cloud docs · {date(data.latest)} · {data.files.length} files</div>
      {data.devices.length ? <ul className="list">{data.devices.map(d=><Device key={d.id} d={d} data={data} refresh={reload}/>)}</ul>
        : <p className="muted">Open each Git checkout and run <code>phd link --project {data.ref}</code> to connect it here.</p>}
    </> : <p role="status" className="hint">{data === null ? "Could not load device reports. Refresh to retry." : "Checking device reports…"}</p>}
    <details>
      <summary className="link">How to sync a computer</summary>
      <div className="stack-sm">
        <p>Run this in the linked Git folder to get project context and sync documentation.</p>
        <div className="cluster"><code>phd context sync</code><CopyButton text="phd context sync" label="Copy sync command"/></div>
        <p className="hint">Online agents check for cloud changes about once a minute. Run <code>phd context start</code> to restart downloads. Marking a computer offline pauses all its linked projects.</p>
        <p className="hint">Changed both copies? Compare them before editing. <code>phd docs pull</code> downloads safe changes. Review removals before running <code>phd docs sync --delete</code>.</p>
      </div>
    </details>
  </section>;
}
