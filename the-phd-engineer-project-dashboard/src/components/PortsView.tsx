"use client";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Zap, ShieldCheck, Server, Search, Loader2, Copy, ExternalLink } from "lucide-react";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";

/** The localhost URL for a port, and a one-click copy — so you can open it in the browser. */
const urlFor = (port: number) => `http://127.0.0.1:${port}`;
async function copyUrl(port: number) {
  const url = urlFor(port);
  try { await navigator.clipboard.writeText(url); toast(`Copied ${url}`, "success"); }
  catch { toast(`Copy it manually: ${url}`, "warning"); }
}

/*
  The Ports tool — a machine-wide inventory of listening localhost ports, so a stray dev server
  can be spotted and killed without a terminal.

  >>> RULE (user directive): SYSTEM ports are clearly labelled and their kill control is DISABLED —
  only a server the user HOSTS shows a Kill button. The server decides `protected` (lib/system/ports)
  and the kill endpoint re-checks it, so this UI only REFLECTS the rule; it doesn't enforce it alone.
*/

interface Port { port: number; pid: number; command: string; user: string; cwd: string | null; purpose: string; protected: boolean; reason: string }

/** A port typed directly, or pulled from a `http://127.0.0.1:PORT/…` URL. */
function extractPort(input: string): number | null {
  const s = input.trim();
  const url = s.match(/:(\d{2,5})(?:[/?#]|$)/);
  if (url) return Number(url[1]);
  if (/^\d{2,5}$/.test(s)) return Number(s);
  return null;
}

export function PortsView() {
  const [ports, setPorts] = useState<Port[] | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(() => fetch("/api/ports").then((r) => r.json()).then((d) => setPorts(d.ports ?? [])).catch(() => setPorts([])), []);
  useEffect(() => { load(); }, [load]);

  async function kill(port: number) {
    setBusy(port);
    const res = await fetch("/api/ports/kill", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ port }) });
    setBusy(null);
    const d = await res.json().catch(() => ({}));
    if (res.ok) { toast(`Freed port ${port} — stopped ${d.killed?.command ?? "the process"}.`, "success"); load(); }
    else toast(d.error ?? "Could not free that port.", "error");
  }

  // The paste-a-port/URL box: find that port's row; kill if it's yours, explain if it's a system one.
  function act() {
    const port = extractPort(q);
    if (!port) { toast("Enter a port number or a http://127.0.0.1:PORT/… URL.", "error"); return; }
    const row = (ports ?? []).find((p) => p.port === port);
    if (!row) { toast(`Nothing is listening on port ${port}.`, "warning"); return; }
    if (row.protected) { toast(`Port ${port} is a system port (${row.reason || row.purpose}) — it can't be killed.`, "warning"); return; }
    kill(port);
    setQ("");
  }

  const mine = (ports ?? []).filter((p) => !p.protected);
  const system = (ports ?? []).filter((p) => p.protected);

  return (
    <div>
      <header style={{ marginBottom: "1rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Ports</h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>Every service listening on this computer. You can stop the dev servers <strong>you host</strong>; system services are protected and can&apos;t be killed here.</p>
      </header>

      {/* Paste a port or a localhost URL to free it. */}
      <div className="card" style={{ padding: ".7rem .85rem", marginBottom: "1.25rem", display: "flex", gap: ".5rem", alignItems: "center", flexWrap: "wrap" }}>
        <Search size={16} className="muted" />
        <input className="input" placeholder="Port or URL — e.g. 4319 or http://127.0.0.1:4319/projects/…" value={q}
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") act(); }}
          style={{ flex: "1 1 320px", minWidth: 0, fontSize: ".85rem" }} />
        <button className="btn" onClick={act}><Zap size={15} /> Free this port</button>
        <button className="btn btn-ghost" onClick={load} title="Refresh"><RefreshCw size={15} /></button>
      </div>

      {ports === null ? <p className="muted" style={{ fontSize: ".85rem" }}><Loader2 size={14} className="spin" /> Scanning ports…</p> : (
        <>
          <Group title="Your dev servers" sub="Started by you, from your home folder — safe to stop." icon={<Server size={15} color="var(--accent)" />} rows={mine}
            action={(p) => (
              <ConfirmButton className="btn btn-ghost" style={{ padding: ".2rem .5rem", fontSize: ".74rem", color: "var(--danger)" }}
                question={`Stop port ${p.port}?`} confirmLabel={busy === p.port ? "…" : "Kill"} onConfirm={() => kill(p.port)}>
                <Zap size={13} /> Kill
              </ConfirmButton>
            )}
            empty="No dev servers of yours are listening right now." />

          <Group title="System &amp; infrastructure" sub="Databases, caches and OS services — protected, can't be killed here." icon={<ShieldCheck size={15} className="muted" />} rows={system}
            action={(p) => (
              <span className="chip" title={p.reason || "System service"} style={{ fontSize: ".64rem", background: "color-mix(in srgb, var(--muted) 14%, transparent)", color: "var(--muted)" }}>
                <ShieldCheck size={11} /> System
              </span>
            )}
            empty="" />
        </>
      )}
    </div>
  );
}

function Group({ title, sub, icon, rows, action, empty }: {
  title: string; sub: string; icon: React.ReactNode; rows: Port[]; action: (p: Port) => React.ReactNode; empty: string;
}) {
  if (rows.length === 0 && !empty) return null;
  return (
    <section style={{ marginBottom: "1.5rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".45rem", marginBottom: ".1rem" }}>
        {icon} <h2 style={{ fontSize: "1rem", fontWeight: 650 }} dangerouslySetInnerHTML={{ __html: title }} />
        <span className="chip" style={{ fontSize: ".64rem" }}>{rows.length}</span>
      </div>
      <p className="muted" style={{ fontSize: ".76rem", marginBottom: ".6rem" }}>{sub}</p>
      {rows.length === 0 ? <p className="muted" style={{ fontSize: ".8rem" }}>{empty}</p> : (
        <div className="phd-drive-list">
          {rows.map((p) => (
            <div key={`${p.port}-${p.pid}`} className="phd-drive-row" style={{ display: "flex", alignItems: "center", gap: ".7rem", padding: ".6rem .8rem", borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontFamily: "ui-monospace, monospace", fontWeight: 700, minWidth: 56 }}>:{p.port}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: ".85rem", fontWeight: 550 }}>{p.purpose} <span className="muted" style={{ fontWeight: 400, fontSize: ".78rem" }}>· {p.command} · pid {p.pid}</span></div>
                {p.cwd && <div className="muted" style={{ fontSize: ".72rem", fontFamily: "ui-monospace, monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={p.cwd}>{p.cwd}</div>}
              </div>
              {/* Reach the service in the browser — copy its localhost URL, or open it. Available
                  on every row (system or yours): visiting a URL is harmless, it's only killing that's gated. */}
              <div style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: ".2rem" }}>
                <button className="btn btn-ghost" style={{ padding: ".2rem .4rem" }} title={`Copy ${urlFor(p.port)}`} onClick={() => copyUrl(p.port)}><Copy size={13} /></button>
                <a className="btn btn-ghost" style={{ padding: ".2rem .4rem" }} title={`Open ${urlFor(p.port)}`} href={urlFor(p.port)} target="_blank" rel="noreferrer"><ExternalLink size={13} /></a>
              </div>
              <div style={{ flexShrink: 0, minWidth: 64, display: "flex", justifyContent: "flex-end" }}>{action(p)}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
