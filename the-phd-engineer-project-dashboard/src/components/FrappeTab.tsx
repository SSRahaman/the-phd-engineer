"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Package, Globe, GitBranch, Boxes, Server, Check, Star, Lock, PackagePlus, RefreshCw, Eye, EyeOff, Save } from "lucide-react";
import { suggestedApps } from "@/lib/frappeApps";
import { RunJob } from "./RunJob";
import { AppConnectionsPanel } from "./AppConnectionsPanel";
import { BenchServer } from "./BenchServer";
import { Dropdown } from "./Dropdown";
import { FolderPicker } from "./FolderPicker";
import { DbRootResetHelp } from "./DbRootResetHelp";

/*
  Native local-Frappe view for a project: if its folder is a Frappe **bench**, show the
  installed **apps** (version + branch) and **sites**; if it's a single app, say so; else a
  gentle "not a Frappe bench". Read-only, on-disk (see lib/frappeScan.ts) — no `bench` CLI.

  >>> The bench is just supporting infra to host + run apps; the ACTUAL project is one app
  under apps/. Pick it here ("the project app") — that's stored as project.frappeApp so git,
  history, PRs and reindexing all run inside <bench>/apps/<app>, its real repo.
*/

type App = { name: string; version: string | null; branch: string | null; core?: boolean };
type Scan = { path: string; isBench: boolean; isApp: boolean; appName?: string; apps: App[]; sites: string[] };

export function FrappeTab({ projectId, framework, frappeApp, benchPath }: { projectId: string; framework: string | null; frappeApp: string | null; benchPath?: string | null }) {
  const [scan, setScan] = useState<Scan | null>(null);
  const [err, setErr] = useState("");
  const [current, setCurrent] = useState<string | null>(frappeApp);
  const [saving, setSaving] = useState<string | null>(null);
  const router = useRouter();
  // Backup / restore inputs (a restore names its file explicitly — we never guess "latest").
  const [site, setSite] = useState("");
  const [destDir, setDestDir] = useState("");
  const [restoreFile, setRestoreFile] = useState("");
  // Restore runs non-interactively (no TTY), so we must supply the DB root creds up-front — else
  // `bench restore` hangs on its prompts. The password is a SECRET (masked in the command preview).
  // They are remembered per project (encrypted at rest) so the next restore just works.
  const [dbRootUser, setDbRootUser] = useState("root");
  const [dbRootPassword, setDbRootPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [savedHasPw, setSavedHasPw] = useState(false);
  const [savingCreds, setSavingCreds] = useState<"idle" | "saving" | "saved">("idle");

  // Revive the SAVED user + a "has a password" flag only — the cleartext password is NOT pulled to
  // the browser on load (the restore run injects it server-side). It's fetched lazily, only when
  // the user presses the eye to see it.
  useEffect(() => {
    fetch(`/api/projects/${projectId}/db-creds`).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d) return;
      if (d.user) setDbRootUser(d.user);
      setSavedHasPw(!!d.hasPassword);
    }).catch(() => {});
  }, [projectId]);

  // Show/hide the password. Revealing a SAVED-but-not-yet-loaded password fetches it on demand.
  async function toggleShowPw() {
    const next = !showPw;
    setShowPw(next);
    if (next && !dbRootPassword && savedHasPw) {
      try {
        const d = await fetch(`/api/projects/${projectId}/db-creds?reveal=1`).then((r) => (r.ok ? r.json() : null));
        if (d?.password) setDbRootPassword(d.password);
      } catch { /* leave it blank — the server still injects it on run */ }
    }
  }

  async function saveDbCredsNow() {
    setSavingCreds("saving");
    try {
      await fetch(`/api/projects/${projectId}/db-creds`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ user: dbRootUser.trim() || "root", password: dbRootPassword }) });
      setSavedHasPw(!!dbRootPassword.trim());
      setSavingCreds("saved"); setTimeout(() => setSavingCreds("idle"), 1500);
    } catch { setSavingCreds("idle"); }
  }

  useEffect(() => { setCurrent(frappeApp); }, [frappeApp]);
  useEffect(() => {
    setScan(null); setErr("");
    fetch(`/api/projects/${projectId}/frappe`).then((r) => r.ok ? r.json() : r.json().then((d) => Promise.reject(d.error)))
      .then(setScan).catch((e) => setErr(String(e)));
  }, [projectId]);

  /*
    Make an app THE project — the app selector for a Frappe bench.
    >>> RULE: this records WHICH app you're working on (`frappeApp`). The SERVER then re-syncs
    `rootPath` to that app's dir `<bench>/apps/<app>` (PATCH /api/projects), so every surface that
    reads rootPath — the Overview "Root", the copied prompt's header, the key file, the Edit form —
    shows the app you picked. `benchPath` keeps the bench, so moving rootPath never loses it.
    (Supersedes the earlier "must NOT move rootPath" rule, which assumed rootPath == the bench and
    left the shown root frozen at creation.)
  */
  async function makeProjectApp(name: string) {
    setSaving(name);
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          frappeApp: name,
          ...(framework === "frappe" ? {} : { framework: "frappe" }),
        }),
      });
      if (res.ok) { setCurrent(name); router.refresh(); }
    } finally { setSaving(null); }
  }

  if (err) return <p className="muted" style={{ fontSize: ".85rem" }}>{err}</p>;
  if (!scan) return <p className="muted" style={{ fontSize: ".85rem" }}>Looking for a Frappe bench…</p>;

  if (!scan.isBench) return (
    <div className="card" style={{ padding: "1.5rem", textAlign: "center" }}>
      <Server size={24} color="var(--muted)" />
      <p className="muted" style={{ marginTop: ".5rem", fontSize: ".85rem" }}>
        {scan.isApp
          ? <>This folder is a single Frappe <strong>app</strong> (<code>{scan.appName}</code>), not a whole bench — it&apos;s tracked directly.</>
          : <>This project&apos;s folder isn&apos;t a Frappe bench (no <code>apps/</code> + <code>sites/</code>).</>}
      </p>
    </div>
  );

  return (
    <div style={{ display: "grid", gap: "1.1rem" }}>
      <div className="card" style={{ padding: ".85rem 1rem", display: "flex", alignItems: "center", gap: ".7rem", flexWrap: "wrap", borderLeft: "3px solid var(--accent)" }}>
        <Boxes size={18} color="var(--accent)" />
        <div>
          <strong>Frappe bench</strong>
          {/* the bench is infra; the project is one app inside it */}
          <div className="muted" style={{ fontSize: ".78rem" }}>{scan.apps.length} app{scan.apps.length === 1 ? "" : "s"} · {scan.sites.length} site{scan.sites.length === 1 ? "" : "s"} · the bench hosts apps; your project is one app below</div>
          <div className="muted" style={{ fontSize: ".72rem", fontFamily: "ui-monospace, monospace" }}>{benchPath || scan.path}</div>
        </div>
      </div>

      {/* Update the framework + its apps. Destructive and long, so it is gated the same way. */}
      <section>
        <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".85rem", marginBottom: ".2rem" }}>
          <RefreshCw size={15} /> Update Frappe and its apps
        </div>
        <p className="muted" style={{ fontSize: ".73rem", margin: "0 0 .5rem" }}>
          Runs <code>bench update</code> — pulls the framework and every installed app, then migrates your sites.
          Default Frappe apps update this way; <strong>your own apps</strong> update from their own git remotes.
        </p>
        <RunJob projectId={projectId} kind="frappe-update" label="bench update"
          danger="updates the framework + all apps and migrates your sites — take a backup first" />
      </section>

      {current && (
        <div className="card" style={{ padding: ".7rem .9rem", display: "flex", alignItems: "center", gap: ".55rem", flexWrap: "wrap", background: "color-mix(in srgb, var(--accent) 8%, transparent)", borderLeft: "3px solid var(--accent)" }}>
          <Star size={15} color="var(--accent)" fill="var(--accent)" />
          <span style={{ fontSize: ".84rem" }}>Project app: <strong>{current}</strong></span>
          <span className="muted" style={{ fontSize: ".74rem", marginLeft: "auto", fontFamily: "ui-monospace, monospace" }}>git · history · reindex → <code>apps/{current}</code></span>
        </div>
      )}

      {/*
        APP-WISE CONNECTED PROJECTS. It lives here, on the Frappe tab, because it is a bench
        concept: a project group connects whole projects, and a bench's apps each need their own.
        Scoped to the project app by default — the one the rest of this tab is already about.
      */}
      <AppConnectionsPanel projectId={projectId} app={current ?? ""} />

      <section>
        <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".85rem", marginBottom: ".35rem" }}>
          <Package size={15} /> Apps <span className="muted" style={{ fontWeight: 400 }}>({scan.apps.length})</span>
          <span className="muted" style={{ fontWeight: 400, fontSize: ".74rem", marginLeft: ".3rem" }}>— pick which one is the actual project</span>
        </div>
        <p className="muted" style={{ fontSize: ".73rem", margin: "0 0 .55rem", display: "inline-flex", alignItems: "center", gap: ".3rem" }}>
          <Lock size={11} /> Default Frappe apps are <strong>read-only</strong> — Claude explores them to understand the platform, but only edits <strong>your</strong> apps.
        </p>
        <div style={{ display: "grid", gap: ".4rem" }}>
          {scan.apps.length === 0 ? <p className="muted" style={{ fontSize: ".8rem" }}>No apps found under <code>apps/</code>.</p> : scan.apps.map((a) => {
            const isCurrent = a.name === current;
            return (
              <div key={a.name} className="card" style={{ padding: ".55rem .75rem", display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap", borderLeft: isCurrent ? "3px solid var(--accent)" : "3px solid transparent", opacity: a.core ? 0.85 : 1 }}>
                {a.core ? <Lock size={13} color="var(--muted)" /> : <Package size={13} color={isCurrent ? "var(--accent)" : "var(--muted)"} />}
                <strong style={{ fontSize: ".86rem" }}>{a.name}</strong>
                {a.core
                  ? <span className="chip muted" style={{ fontSize: ".66rem", display: "inline-flex", alignItems: "center", gap: ".22rem" }} title="A default Frappe app — Claude explores it but never edits it."><Lock size={9} /> core · read-only</span>
                  : <span className="chip" style={{ fontSize: ".66rem", color: "var(--accent)" }}>your app</span>}
                {a.version && <span className="chip" style={{ fontSize: ".68rem" }}>v{a.version}</span>}
                {a.branch && <span className="chip muted" style={{ fontSize: ".68rem", display: "inline-flex", alignItems: "center", gap: ".25rem" }}><GitBranch size={10} /> {a.branch}</span>}
                <span style={{ marginLeft: "auto" }}>
                  {isCurrent ? (
                    <span className="chip" style={{ fontSize: ".68rem", display: "inline-flex", alignItems: "center", gap: ".25rem", color: "var(--accent)" }}><Check size={11} /> project app</span>
                  ) : a.core ? (
                    <span className="muted" style={{ fontSize: ".68rem" }}>explore only</span>
                  ) : (
                    <button type="button" className="btn btn-ghost" disabled={saving !== null} onClick={() => makeProjectApp(a.name)}
                      style={{ padding: ".22rem .5rem", fontSize: ".72rem" }}>
                      {saving === a.name ? "Setting…" : "Make this the project"}
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {(() => {
        const canAdd = suggestedApps(scan.apps.map((a) => a.name));
        if (canAdd.length === 0) return null;
        return (
          <section>
            <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".85rem", marginBottom: ".2rem" }}>
              <PackagePlus size={15} /> Apps you could add <span className="muted" style={{ fontWeight: 400 }}>({canAdd.length})</span>
            </div>
            <p className="muted" style={{ fontSize: ".73rem", margin: "0 0 .55rem" }}>Official Frappe apps not installed in this bench. <strong>Preview</strong> shows exactly what would run and changes nothing; installing only happens on a second, explicit press.</p>
            <div style={{ display: "grid", gap: ".4rem" }}>
              {canAdd.map((a) => (
                <div key={a.name} className="card" style={{ padding: ".55rem .75rem", display: "grid", gap: ".25rem" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: ".45rem", flexWrap: "wrap" }}>
                    <PackagePlus size={13} color="var(--accent)" />
                    <strong style={{ fontSize: ".84rem" }}>{a.title}</strong>
                    <a href={a.repo} target="_blank" rel="noreferrer" className="muted" style={{ fontSize: ".68rem", marginLeft: "auto" }}>{a.name}</a>
                  </div>
                  <span className="muted" style={{ fontSize: ".74rem" }}>{a.description}</span>
                  <code style={{ userSelect: "all", fontSize: ".72rem" }}>bench get-app {a.name}</code>
                  <RunJob projectId={projectId} kind="frappe-install-app" label={`Install ${a.name}`}
                    opts={{ app: a.name, siteName: scan.sites[0] || "dev.localhost" }}
                    danger={`downloads ${a.name} and installs it on ${scan.sites[0] || "your site"}`} />
                </div>
              ))}
            </div>
          </section>
        );
      })()}

      <section>
        <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".85rem", marginBottom: ".2rem" }}>
          <Server size={15} /> Run, back up and restore
        </div>
        <p className="muted" style={{ fontSize: ".73rem", margin: "0 0 .5rem" }}>
          Every action previews first and changes nothing until you press the red button.
        </p>
        <div className="card" style={{ padding: ".6rem .75rem", display: "grid", gap: ".55rem" }}>
          <label style={{ display: "grid", gap: ".2rem" }}>
            <span style={{ fontSize: ".78rem", fontWeight: 550 }}>Site</span>
            <Dropdown value={site || scan.sites[0] || ""} onChange={setSite}
              options={(scan.sites.length ? scan.sites : ["dev.localhost"]).map((x) => ({ value: x, label: x }))} />
          </label>
          <div>
            <span style={{ fontSize: ".78rem", fontWeight: 550 }}>Dev server</span>
            <span className="muted" style={{ fontSize: ".72rem", display: "block", marginBottom: ".3rem" }}>Start it, and stop or restart it later — it&apos;s supervised, so Stop actually frees the port.</span>
            <BenchServer projectId={projectId} />
          </div>
          <label style={{ display: "grid", gap: ".2rem" }}>
            <span style={{ fontSize: ".78rem", fontWeight: 550 }}>Back up — offsite folder (optional)</span>
            <span className="muted" style={{ fontSize: ".72rem" }}>Where to write the archive. Leave empty to keep it in the site&apos;s own backup folder.</span>
            <FolderPicker value={destDir} onChange={setDestDir} placeholder="e.g. /Volumes/BackupSSD/frappe" />
            <RunJob projectId={projectId} kind="frappe-backup" label="Backup"
              opts={{ siteName: site || scan.sites[0] || "dev.localhost", destDir: destDir || undefined }}
              danger="writes a database + files archive (safe: it only creates a backup)" />
          </label>
          <label style={{ display: "grid", gap: ".2rem" }}>
            <span style={{ fontSize: ".78rem", fontWeight: 550, color: "var(--danger)" }}>Restore from a backup file</span>
            <span className="muted" style={{ fontSize: ".72rem" }}>Drag the <code>.sql.gz</code> archive here, choose it, or type the path. <strong>This overwrites the site&apos;s database</strong> — the file must be named explicitly, never guessed.</span>
            <FolderPicker kind="file" value={restoreFile} onChange={setRestoreFile}
              hintDirs={[
                scan.path ? `${scan.path}/sites/${site || scan.sites[0] || "dev.localhost"}/private/backups` : "",
                destDir.trim(),
              ].filter(Boolean)}
              placeholder="e.g. /Volumes/BackupSSD/frappe/20260726_dev-localhost-database.sql.gz" />
            {restoreFile.trim() && (
              <div style={{ display: "grid", gap: ".4rem", marginTop: ".1rem" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1.3fr", gap: ".4rem" }}>
                  <label style={{ display: "grid", gap: ".15rem" }}>
                    <span className="muted" style={{ fontSize: ".7rem" }}>DB super-user</span>
                    <input className="input" value={dbRootUser} onChange={(e) => setDbRootUser(e.target.value)}
                      placeholder="root" style={{ padding: ".3rem .45rem", fontSize: ".8rem", fontFamily: "ui-monospace, monospace" }} />
                  </label>
                  <label style={{ display: "grid", gap: ".15rem" }}>
                    <span className="muted" style={{ fontSize: ".7rem" }}>MariaDB root password{savedHasPw && <span style={{ color: "var(--ok)" }}> · saved</span>}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: ".3rem" }}>
                      <input className="input" type={showPw ? "text" : "password"} value={dbRootPassword} onChange={(e) => setDbRootPassword(e.target.value)}
                        autoComplete="off" placeholder={savedHasPw ? "•••••• (saved — leave to reuse)" : "your DB root password"}
                        style={{ flex: 1, minWidth: 0, padding: ".3rem .45rem", fontSize: ".8rem", fontFamily: "ui-monospace, monospace" }} />
                      <button type="button" className="btn btn-ghost" onClick={toggleShowPw} title={showPw ? "Hide password" : "Show password"} style={{ padding: ".3rem .4rem" }}>
                        {showPw ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-ghost" onClick={saveDbCredsNow} disabled={savingCreds === "saving"} style={{ padding: ".25rem .55rem", fontSize: ".74rem" }}>
                    {savingCreds === "saved" ? <><Check size={13} /> Saved</> : <><Save size={13} /> Remember for this project</>}
                  </button>
                  <span className="muted" style={{ fontSize: ".68rem" }}>Encrypted on this machine · reused next time · always masked in the command.</span>
                </div>
              </div>
            )}
            {restoreFile.trim()
              ? (dbRootPassword.trim() || savedHasPw)
                ? <>
                    <span className="muted" style={{ fontSize: ".7rem" }}>
                      Runs non-interactively with <code>--force</code> (so it can&apos;t hang on prompts and any version-mismatch is bypassed). If the backup is a different Frappe version, run <code>bench migrate</code> after.
                    </span>
                    <RunJob projectId={projectId} kind="frappe-restore" label="Restore"
                      opts={{ siteName: site || scan.sites[0] || "dev.localhost", file: restoreFile.trim(), dbRootUser: dbRootUser.trim() || "root", dbRootPassword }}
                      danger="OVERWRITES this site database — take a backup first" />
                  </>
                : <span style={{ fontSize: ".72rem", color: "var(--warn)", display: "inline-flex", alignItems: "center", gap: ".3rem" }}><Lock size={12} /> Enter the MariaDB root password above to enable restore (it can&apos;t run without it).</span>
              : <span className="muted" style={{ fontSize: ".72rem" }}>Choose a backup file to enable restore.</span>}
          </label>
          <DbRootResetHelp />
        </div>
      </section>

      <section>
        <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".85rem", marginBottom: ".55rem" }}>
          <Globe size={15} /> Sites <span className="muted" style={{ fontWeight: 400 }}>({scan.sites.length})</span>
        </div>
        {scan.sites.length === 0 ? <p className="muted" style={{ fontSize: ".8rem" }}>No sites yet.</p> : (
          <div style={{ display: "flex", gap: ".4rem", flexWrap: "wrap" }}>
            {scan.sites.map((s) => <span key={s} className="chip" style={{ display: "inline-flex", alignItems: "center", gap: ".3rem" }}><Globe size={11} /> {s}</span>)}
          </div>
        )}
      </section>
    </div>
  );
}
