"use client";
import { useEffect, useState } from "react";
import { Boxes, GitBranch, ExternalLink, Link2, RefreshCw, Loader2, Lock, ChevronRight, ChevronDown, ArrowDownToLine, Globe, PackagePlus } from "lucide-react";
import { toast } from "./Toaster";
import { RunJob } from "./RunJob";
import { Dropdown } from "./Dropdown";

/*
  Bench-wide "update your apps" panel (in the Git tab), modelled on Frappe Cloud.

  Each app has a clear UPDATE button (native `bench update --apps <app>` — pull + patches + build +
  migrate) and an INSTALL-ON-<site> button (`bench --site <site> install-app <app>`), both run
  through the gated RunJob so the exact command previews first. "Check for updates" fetches each
  remote and shows how far behind + the incoming commits ("dive into the changes"). Frappe core
  apps update from Frappe's own remotes; YOUR apps need a git URL assigned. Updating ALL at once is
  `bench update`. Self-hides for non-bench projects.
*/

interface App {
  name: string; core: boolean; isRepo: boolean; branch?: string;
  remoteName?: string | null; host?: string | null; webUrl?: string | null;
  hasRemote: boolean; dirty?: boolean; behind?: number; ahead?: number; changelog?: string[];
}
type RunMode = { app: string; mode: "update" | "install" } | null;

export function BenchApps({ projectId }: { projectId: string }) {
  const [apps, setApps] = useState<App[] | null>(null);
  const [bench, setBench] = useState<string | null>(null);
  const [sites, setSites] = useState<string[]>([]);
  const [site, setSite] = useState("");
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [urlDraft, setUrlDraft] = useState<Record<string, string>>({});
  const [busyApp, setBusyApp] = useState<string | null>(null);
  const [run, setRun] = useState<RunMode>(null);        // which app's Update/Install RunJob is open
  const [openLog, setOpenLog] = useState<Set<string>>(new Set());
  const [resetOn, setResetOn] = useState(false);        // --reset for the open update (dirty apps)
  const [benchUpd, setBenchUpd] = useState(false);      // the "update the bench CLI" RunJob
  const [benchCli, setBenchCli] = useState<{ current: string | null; latest: string | null; updateAvailable: boolean } | null>(null);
  const [sync, setSync] = useState<"migrate" | "build" | "clearcache" | null>(null);  // which sync action is open

  const load = (check = false) =>
    fetch(`/api/projects/${projectId}/apps${check ? "?check=1" : ""}`)
      .then((r) => r.json()).then((d) => {
        setBench(d.bench ?? null); setApps(d.apps || []); setSites(d.sites || []);
        setSite((s) => s || d.sites?.[0] || "");
        if (d.benchCli) setBenchCli(d.benchCli);
        return d.apps as App[] | undefined;
      }).catch(() => { setApps([]); return undefined; });

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [projectId]);

  async function check() {
    setChecking(true);
    const list = await load(true);
    setChecking(false); setChecked(true);
    const n = (list ?? []).filter((a) => (a.behind ?? 0) > 0).length;
    toast(n ? `${n} app${n === 1 ? "" : "s"} ${n === 1 ? "has" : "have"} updates available.` : "All apps are up to date.", n ? "info" : "success");
  }

  async function assign(app: string) {
    const url = (urlDraft[app] || "").trim();
    if (!url) { toast("Paste the app's git URL first.", "warning"); return; }
    setBusyApp(app);
    const r = await fetch(`/api/projects/${projectId}/apps`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "set-remote", app, url }) });
    const d = await r.json().catch(() => ({}));
    setBusyApp(null);
    toast(d.ok ? `Remote set for ${app}.` : (d.output || d.error || "Could not set remote").slice(0, 160), d.ok ? "success" : "error");
    if (d.ok) { setUrlDraft((s) => ({ ...s, [app]: "" })); setChecked(false); load(); }
  }

  const toggleRun = (app: string, mode: "update" | "install") => {
    setResetOn(false);   // each freshly-opened update starts without --reset
    setRun((r) => (r && r.app === app && r.mode === mode ? null : { app, mode }));
  };
  const toggleLog = (name: string) => setOpenLog((s) => { const n = new Set(s); n.has(name) ? n.delete(name) : n.add(name); return n; });

  if (apps === null) return null;                // still loading
  if (!bench || apps.length === 0) return null;  // not a bench — nothing to show

  const updatable = apps.filter((a) => a.hasRemote && a.isRepo);
  const behindCount = apps.filter((a) => (a.behind ?? 0) > 0).length;

  return (
    <div className="card" style={{ padding: ".9rem 1rem", display: "grid", gap: ".7rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
        <Boxes size={16} color="var(--accent)" />
        <strong style={{ fontSize: ".9rem" }}>Bench apps</strong>
        <span className="muted" style={{ fontSize: ".74rem" }}>native <code>bench update</code> per app · install to a site</span>
        {sites.length > 0 && (
          <label style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", marginLeft: ".3rem" }}>
            <Globe size={13} className="muted" />
            <Dropdown size="sm" width={170} ariaLabel="Site to install onto" value={site} onChange={setSite}
              options={sites.map((s) => ({ value: s, label: s }))} />
          </label>
        )}
        {benchCli?.current && (
          <span className="muted" style={{ fontSize: ".72rem", marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: ".3rem" }}>
            bench CLI <code>{benchCli.current}</code>
            {benchCli.updateAvailable && <span className="chip" style={{ fontSize: ".62rem", color: "#d97706", background: "color-mix(in srgb,#d97706 12%,transparent)" }}>→ {benchCli.latest} available</span>}
          </span>
        )}
        <button className="btn btn-ghost" style={{ marginLeft: benchCli?.current ? undefined : "auto", padding: ".3rem .6rem", fontSize: ".78rem", ...(benchCli?.updateAvailable ? { color: "#d97706", borderColor: "#d97706" } : {}) }} onClick={() => setBenchUpd((v) => !v)} title="Update the bench command-line TOOL itself (frappe-bench), not the apps">
          <RefreshCw size={13} /> Update bench CLI
        </button>
        <button className="btn btn-ghost" style={{ padding: ".3rem .6rem", fontSize: ".78rem" }} disabled={checking} onClick={check}>
          {checking ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} Check for updates
        </button>
      </div>

      {/* Update the bench CLI (the tool), not the apps — uv tool upgrade frappe-bench. */}
      {benchUpd && (
        <RunJob projectId={projectId} kind="bench-self-update" label="Update bench CLI"
          danger="upgrades the bench command-line tool itself (uv tool upgrade frappe-bench) — not your apps" />
      )}

      {checked && (
        <div className="card" style={{ padding: ".55rem .7rem", background: behindCount ? "color-mix(in srgb,#d97706 10%,transparent)" : "var(--surface)", border: behindCount ? "1px solid color-mix(in srgb,#d97706 45%,var(--line))" : undefined, display: "flex", alignItems: "center", gap: ".5rem" }}>
          <ArrowDownToLine size={14} color={behindCount ? "#d97706" : "var(--ok)"} />
          <span style={{ fontSize: ".82rem", fontWeight: 550 }}>
            {behindCount ? `${behindCount} app${behindCount === 1 ? "" : "s"} ${behindCount === 1 ? "has" : "have"} updates available` : "All apps are up to date"}
          </span>
        </div>
      )}

      <div style={{ display: "grid", gap: ".35rem" }}>
        {apps.map((a) => {
          const behind = a.behind ?? 0;
          const runOpen = run?.app === a.name ? run.mode : null;
          return (
            <div key={a.name} style={{ display: "grid", gap: ".35rem", padding: ".5rem .55rem", borderRadius: 8, border: "1px solid var(--line)", background: runOpen ? "color-mix(in srgb,var(--accent) 4%,transparent)" : undefined }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 600, fontSize: ".82rem", fontFamily: "ui-monospace, monospace" }}>{a.name}</span>
                <span className="chip" style={{ fontSize: ".62rem" }}>{a.core ? "Frappe app" : "your app"}</span>
                {a.branch && <span className="muted" style={{ fontSize: ".72rem", display: "inline-flex", alignItems: "center", gap: ".2rem" }}><GitBranch size={11} /> {a.branch}</span>}
                {a.webUrl && <a href={a.webUrl} target="_blank" rel="noreferrer" className="muted" style={{ fontSize: ".7rem", display: "inline-flex", alignItems: "center", gap: ".2rem" }}>{a.host || "remote"} <ExternalLink size={10} /></a>}
                {a.dirty && <span className="chip" style={{ fontSize: ".62rem", color: "#d97706" }}>uncommitted</span>}
                {checked && behind > 0 && (
                  <button className="btn btn-ghost" style={{ padding: ".1rem .35rem", fontSize: ".68rem", color: "#d97706" }} onClick={() => toggleLog(a.name)} title="Dive into the changes">
                    {openLog.has(a.name) ? <ChevronDown size={11} /> : <ChevronRight size={11} />} {behind} to pull
                  </button>
                )}
                {checked && behind === 0 && a.hasRemote && <span className="chip" style={{ fontSize: ".62rem", color: "var(--ok)" }}>up to date</span>}

                <span style={{ marginLeft: "auto", display: "inline-flex", gap: ".3rem", alignItems: "center" }}>
                  {a.hasRemote
                    ? <button className="btn btn-ghost" style={{ padding: ".2rem .5rem", fontSize: ".74rem", ...(runOpen === "update" ? { color: "var(--accent)", borderColor: "var(--accent)" } : {}) }} onClick={() => toggleRun(a.name, "update")} title={`bench update --apps ${a.name}`}>
                        <ArrowDownToLine size={13} /> Update
                      </button>
                    : <span style={{ fontSize: ".7rem", display: "inline-flex", alignItems: "center", gap: ".25rem", color: "#d97706" }}><Lock size={11} /> no remote</span>}
                  {site && (
                    <button className="btn btn-ghost" style={{ padding: ".2rem .5rem", fontSize: ".74rem", ...(runOpen === "install" ? { color: "var(--accent)", borderColor: "var(--accent)" } : {}) }} onClick={() => toggleRun(a.name, "install")} title={`bench --site ${site} install-app ${a.name}`}>
                      <PackagePlus size={13} /> Install
                    </button>
                  )}
                </span>
              </div>

              {/* incoming commits — "dive into the changes" */}
              {openLog.has(a.name) && a.changelog && a.changelog.length > 0 && (
                <div style={{ borderLeft: "2px solid var(--line)", paddingLeft: ".6rem", display: "grid", gap: ".15rem" }}>
                  {a.changelog.map((c, i) => <div key={i} style={{ fontSize: ".72rem", fontFamily: "ui-monospace, monospace", color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c}</div>)}
                </div>
              )}

              {/* the gated, previewed command for THIS app's chosen action */}
              {runOpen === "update" && (
                <>
                  {a.dirty && (
                    <label style={{ display: "flex", alignItems: "flex-start", gap: ".4rem", fontSize: ".74rem", color: "#d97706", padding: ".2rem 0" }}>
                      <input type="checkbox" checked={resetOn} onChange={(e) => setResetOn(e.target.checked)} style={{ marginTop: 2 }} />
                      <span>
                        <strong>{a.name}</strong> has uncommitted changes — <code>bench update</code> will ABORT unless you reset. Tick to add <code>--reset</code> (<code>git reset --hard</code>).{" "}
                        {a.core
                          ? <>Safe here: it&apos;s a read-only Frappe app, so the changes are just build artifacts (e.g. <code>yarn.lock</code>).</>
                          : <><strong>⚠ This is YOUR app — --reset DELETES your uncommitted work.</strong> Commit or stash it first.</>}
                      </span>
                    </label>
                  )}
                  <RunJob projectId={projectId} kind="frappe-update" label={`Update ${a.name}`}
                    opts={{ apps: [a.name], reset: resetOn }}
                    danger={resetOn
                      ? `HARD-RESETS ${a.name} (discards local changes), then pulls + builds + migrates — take a backup first`
                      : `pulls ${a.name}, runs its patches, rebuilds assets + migrates your sites — take a backup first`} />
                </>
              )}
              {runOpen === "install" && site && (
                <RunJob projectId={projectId} kind="frappe-install-app" label={`Install ${a.name} on ${site}`}
                  opts={{ app: a.name, siteName: site, skipDownload: true }}
                  danger={`installs ${a.name} onto ${site} (the app is already downloaded)`} />
              )}

              {!a.hasRemote && a.isRepo && (
                <div style={{ display: "flex", gap: ".35rem", alignItems: "center" }}>
                  <Link2 size={13} className="muted" style={{ flexShrink: 0 }} />
                  <input className="input" placeholder="assign a git URL — https://… or git@…" value={urlDraft[a.name] || ""}
                    onChange={(e) => setUrlDraft((s) => ({ ...s, [a.name]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === "Enter" && (urlDraft[a.name] || "").trim()) assign(a.name); }}
                    style={{ flex: 1, minWidth: 0, fontSize: ".76rem", fontFamily: "ui-monospace, monospace", padding: ".25rem .4rem" }} />
                  <button className="btn" style={{ padding: ".25rem .55rem", fontSize: ".74rem" }} disabled={busyApp === a.name || !(urlDraft[a.name] || "").trim()} onClick={() => assign(a.name)}>Assign</button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ display: "grid", gap: ".35rem", paddingTop: ".3rem", borderTop: "1px solid var(--line)" }}>
        <span className="muted" style={{ fontSize: ".74rem", fontWeight: 550 }}>Update ALL apps ({updatable.length})</span>
        <RunJob projectId={projectId} kind="frappe-update" label="bench update"
          danger="pulls every app, runs patches, rebuilds assets + migrates your sites — take a backup first" />
      </div>

      {/* Sync the site after an update — a dev bench doesn't auto-apply an update to the running site. */}
      <div style={{ display: "grid", gap: ".4rem", paddingTop: ".3rem", borderTop: "1px solid var(--line)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
          <span className="muted" style={{ fontSize: ".74rem", fontWeight: 550 }}>Sync after an update{site ? <> · site <code>{site}</code></> : ""}</span>
          <button className="btn btn-ghost" style={{ padding: ".22rem .5rem", fontSize: ".74rem", ...(sync === "migrate" ? { color: "var(--accent)", borderColor: "var(--accent)" } : {}) }} onClick={() => setSync((s) => (s === "migrate" ? null : "migrate"))} title={`bench --site ${site || "<site>"} migrate`}>Migrate</button>
          <button className="btn btn-ghost" style={{ padding: ".22rem .5rem", fontSize: ".74rem", ...(sync === "build" ? { color: "var(--accent)", borderColor: "var(--accent)" } : {}) }} onClick={() => setSync((s) => (s === "build" ? null : "build"))} title="bench build">Build assets</button>
          <button className="btn btn-ghost" style={{ padding: ".22rem .5rem", fontSize: ".74rem", ...(sync === "clearcache" ? { color: "var(--accent)", borderColor: "var(--accent)" } : {}) }} onClick={() => setSync((s) => (s === "clearcache" ? null : "clearcache"))} title={`bench --site ${site || "<site>"} clear-cache`}>Clear cache</button>
        </div>
        <span className="muted" style={{ fontSize: ".7rem" }}>Run these after updating, then <strong>Restart the dev server</strong> (Frappe tab) and hard-refresh (⌘⇧R) — a dev bench won&apos;t show the new version until you do. (Build assets are bench-wide, shared by every site.)</span>
        {sync === "migrate" && <RunJob projectId={projectId} kind="frappe-migrate" label={`Migrate ${site}`} opts={{ siteName: site }} danger={`applies pending DB patches + schema changes to ${site || "the site"}`} />}
        {sync === "build" && <RunJob projectId={projectId} kind="frappe-build" label="Build assets" danger="rebuilds every app's JS/CSS bundles for the whole bench" />}
        {sync === "clearcache" && <RunJob projectId={projectId} kind="frappe-clear-cache" label={`Clear cache ${site}`} opts={{ siteName: site }} danger={`clears ${site || "the site"}'s cached bootinfo + assets`} />}
      </div>
    </div>
  );
}
