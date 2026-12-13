"use client";
import { useEffect, useState } from "react";
import {
  HardDrive, Laptop, Cloud, Check, FolderInput, Database, Box, Archive,
  RotateCcw, Trash2, Plug, CircleCheck, TriangleAlert, Upload, Power,
} from "lucide-react";
import { toast } from "./Toaster";
import { Dropdown } from "./Dropdown";
import { humanBytes, fmtTs } from "@/lib/fmt";

/*
  Storage & data — the setup wizard (kflow's stepper idea, simplified for a
  layman): pick WHERE it lives (one click for "this computer"), optionally move it
  onto an SSD, and keep backups. Cloud hosting is presented honestly — you can
  test a database connection today; the cloud adapters land in a follow-up.
*/

interface Volume { name: string; path: string; freeBytes: number; totalBytes: number; external: boolean }
interface Status { dataDir: string; dbBackend: string; objectBackend: string; sizeBytes: number; free: { freeBytes: number; totalBytes: number } | null; volumes: Volume[]; setupComplete: boolean }
interface Backup { name: string; path: string; createdAt: string; sizeBytes: number; note?: string; complete?: boolean; warning?: string }

const DB_NAMES: Record<string, string> = { sqlite: "SQLite (one portable file)", postgres: "PostgreSQL", mysql: "MySQL", mariadb: "MariaDB", mongodb: "MongoDB" };
const OBJ_NAMES: Record<string, string> = { fs: "This computer's disk", minio: "MinIO", gcs: "Google Cloud Storage" };

export function StorageSettings() {
  const [st, setSt] = useState<Status | null>(null);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [backupDir, setBackupDir] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<"local" | "cloud">("local");
  const [moveTo, setMoveTo] = useState("");
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);
  const [db, setDb] = useState({ backend: "mariadb", host: "127.0.0.1", port: "" });
  const [probe, setProbe] = useState<{ ok: boolean; detail: string; proof?: string } | null>(null);
  const [extPath, setExtPath] = useState("");
  const [reset, setReset] = useState<{ typed: string; backupFirst: boolean } | null>(null);

  const loadStatus = () => fetch("/api/settings/storage").then((r) => r.json()).then(setSt).catch(() => {});
  const loadBackups = () => fetch("/api/settings/backup").then((r) => r.json()).then((d) => { setBackups(d.backups || []); setBackupDir(d.backupDir || ""); }).catch(() => {});
  useEffect(() => { loadStatus(); loadBackups(); }, []);

  async function post(url: string, body: Record<string, unknown>) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, data: await r.json().catch(() => ({})) };
  }
  async function useLocal() {
    setBusy("local");
    const { data } = await post("/api/settings/storage", { action: "use-local" });
    setBusy(null); if (data.status) setSt(data.status);
    toast(data.message || "Set up on this computer.", "success");
  }
  async function relocate() {
    if (!moveTo.trim()) { toast("Choose where to move it.", "error"); return; }
    setBusy("move");
    const { data } = await post("/api/settings/storage", { action: "relocate", dir: moveTo.trim() });
    setBusy(null); if (data.status) setSt(data.status);
    if (data.ok) { setMoveTo(""); loadBackups(); toast(data.message, "success"); } else toast(data.message || "Could not move it.", "error");
  }
  async function backupNow() {
    setBusy("backup");
    const { data } = await post("/api/settings/backup", { action: "create" });
    setBusy(null);
    if (data.ok) { setBackups(data.backups || []); toast("Backup created.", "success"); } else toast("Backup failed.", "error");
  }
  async function doRestore(name: string) {
    setBusy("restore"); setConfirmRestore(null);
    const { data } = await post("/api/settings/backup", { action: "restore", name });
    setBusy(null);
    if (data.ok) { setBackups(data.backups || []); loadStatus(); toast(`${data.message} Reload to see it.`, "success"); }
    else toast(data.message || "Restore failed.", "error");
  }
  async function delBackup(name: string) {
    const { data } = await post("/api/settings/backup", { action: "delete", name });
    if (data.ok) setBackups(data.backups || []);
  }
  async function restoreExternal() {
    if (!extPath.trim()) { toast("Enter the backup folder's path.", "error"); return; }
    setBusy("ext");
    const { data } = await post("/api/settings/backup", { action: "restore-external", path: extPath.trim() });
    setBusy(null);
    if (data.ok) { setExtPath(""); setBackups(data.backups || []); loadStatus(); toast(`${data.message} Reload to see it.`, "success"); }
    else toast(data.message || "Restore failed.", "error");
  }
  async function doReset() {
    setBusy("reset");
    const { data } = await post("/api/settings/storage", { action: "reset", confirm: "RESET", backupFirst: reset?.backupFirst });
    setBusy(null); setReset(null);
    if (data.ok) { if (data.status) setSt(data.status); loadBackups(); toast(`${data.message} Reload to start fresh.`, "success"); }
    else toast(data.message || "Reset failed.", "error");
  }
  async function testDb() {
    setBusy("probe"); setProbe(null);
    const { data } = await post("/api/settings/storage", { action: "test-db", backend: db.backend, host: db.host, port: db.port ? Number(db.port) : undefined });
    setBusy(null); setProbe(data);
  }

  if (!st) return <p className="muted" style={{ fontSize: ".85rem" }}>Checking your storage…</p>;

  return (
    <div style={{ display: "grid", gap: "1.4rem", maxWidth: 720 }}>
      {/* 1 — where should this live */}
      <section style={{ display: "grid", gap: ".6rem" }}>
        <h3 style={{ fontSize: ".95rem", fontWeight: 650 }}>1. Where should your workspace live?</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: ".7rem" }}>
          <button className="card phd-drive-card" onClick={() => setMode("local")}
            style={{ padding: "1rem", textAlign: "left", border: `1px solid ${mode === "local" ? "var(--accent)" : "var(--line)"}` }}>
            <Laptop size={20} color="var(--accent)" />
            <div style={{ fontWeight: 650, marginTop: ".4rem" }}>On this computer <span className="chip" style={{ fontSize: ".6rem" }}>recommended</span></div>
            <div className="muted" style={{ fontSize: ".78rem", marginTop: ".2rem" }}>Nothing to install or sign up for — a <strong>file-based</strong> database and a folder for uploads, all in one folder you can copy or move to an SSD.</div>
          </button>
          <button className="card phd-drive-card" onClick={() => setMode("cloud")}
            style={{ padding: "1rem", textAlign: "left", border: `1px solid ${mode === "cloud" ? "var(--accent)" : "var(--line)"}` }}>
            <Cloud size={20} color="var(--accent)" />
            <div style={{ fontWeight: 650, marginTop: ".4rem" }}>On a cloud server</div>
            <div className="muted" style={{ fontSize: ".78rem", marginTop: ".2rem" }}>Use a hosted database (MongoDB, or Google Cloud SQL) so several people or machines share one workspace.</div>
          </button>
        </div>

        {mode === "local" ? (
          <div className="card" style={{ padding: "1rem", display: "flex", gap: ".8rem", alignItems: "center", flexWrap: "wrap" }}>
            <CircleCheck size={18} color="var(--accent)" />
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontWeight: 600, fontSize: ".88rem" }}>{st.setupComplete ? "You're set up on this computer" : "One click and you're ready"}</div>
              <div className="muted" style={{ fontSize: ".78rem" }}>Uses a single portable file for your data and a folder for your uploads.</div>
            </div>
            <button className="btn btn-accent" disabled={busy !== null} onClick={useLocal}><Check size={14} /> {st.setupComplete ? "Re-apply" : "Set up on this computer"}</button>
          </div>
        ) : (
          <div className="card" style={{ padding: "1rem", display: "grid", gap: ".6rem" }}>
            <div className="muted" style={{ fontSize: ".8rem" }}>Enter your database server and test the connection. <strong>Note:</strong> connecting is verified today; moving your data onto a cloud database arrives in the next update — until then the app keeps running on this computer.</div>
            <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap", alignItems: "flex-end" }}>
              <label style={{ display: "grid", gap: ".2rem" }}>
                <span style={{ fontSize: ".76rem", fontWeight: 550 }}>Database</span>
                <Dropdown size="sm" width={150} ariaLabel="Database type" value={db.backend} onChange={(v) => { setDb({ ...db, backend: v }); setProbe(null); }}
                  options={[{ value: "mariadb", label: "MariaDB" }, { value: "mysql", label: "MySQL" }, { value: "postgres", label: "PostgreSQL" }, { value: "mongodb", label: "MongoDB" }]} />
              </label>
              <label style={{ display: "grid", gap: ".2rem", flex: "1 1 160px" }}>
                <span style={{ fontSize: ".76rem", fontWeight: 550 }}>Server address</span>
                <input className="input" placeholder="127.0.0.1 or db.example.com" value={db.host} onChange={(e) => setDb({ ...db, host: e.target.value })} />
              </label>
              <label style={{ display: "grid", gap: ".2rem", width: 110 }}>
                <span style={{ fontSize: ".76rem", fontWeight: 550 }}>Port</span>
                <input className="input" placeholder="default" value={db.port} onChange={(e) => setDb({ ...db, port: e.target.value })} />
              </label>
              <button className="btn" disabled={busy !== null} onClick={testDb}><Plug size={14} /> Test connection</button>
            </div>
            {probe && (
              <div style={{ display: "flex", gap: ".45rem", alignItems: "center", fontSize: ".82rem", color: probe.ok ? "var(--accent)" : "var(--danger)" }}>
                {probe.ok ? <CircleCheck size={15} /> : <TriangleAlert size={15} />} {probe.detail}
              </div>
            )}
            <div className="muted" style={{ fontSize: ".74rem", borderTop: "1px solid var(--line)", paddingTop: ".5rem" }}>
              <strong>Google Cloud:</strong> point this at a Cloud SQL instance (its public IP, or the proxy on 127.0.0.1) — uploads will move to Google Cloud Storage in the same update. Claude already talks to this dashboard natively through the <code>the-phd-engineer</code> skill + MCP, wherever you host it.
            </div>
          </div>
        )}
      </section>

      {/* 2 — current location + move */}
      <section style={{ display: "grid", gap: ".6rem" }}>
        <h3 style={{ fontSize: ".95rem", fontWeight: 650 }}>2. Your workspace folder</h3>
        <div className="card" style={{ padding: "1rem", display: "grid", gap: ".5rem" }}>
          <div style={{ display: "flex", gap: ".6rem", alignItems: "center", flexWrap: "wrap" }}>
            <HardDrive size={17} color="var(--accent)" />
            <code style={{ fontSize: ".78rem", flex: 1, minWidth: 200, wordBreak: "break-all" }}>{st.dataDir}</code>
            <span className="chip">{humanBytes(st.sizeBytes)}</span>
            {st.free && <span className="muted" style={{ fontSize: ".74rem" }}>{humanBytes(st.free.freeBytes)} free</span>}
          </div>
          <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap", fontSize: ".78rem" }}>
            <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: ".3rem" }}><Database size={13} /> {DB_NAMES[st.dbBackend] || st.dbBackend}</span>
            <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: ".3rem" }}><Box size={13} /> {OBJ_NAMES[st.objectBackend] || st.objectBackend}</span>
          </div>
        </div>

        <div className="card" style={{ padding: "1rem", display: "grid", gap: ".5rem" }}>
          <div style={{ fontWeight: 600, fontSize: ".88rem" }}>Move it somewhere else</div>
          <div className="muted" style={{ fontSize: ".78rem" }}>Pick a drive (an external SSD is ideal if your Mac is short on space). Your data is copied and checked before anything is removed.</div>
          <div style={{ display: "flex", gap: ".45rem", flexWrap: "wrap" }}>
            {st.volumes.map((v) => (
              <button key={v.path} className="btn" style={{ fontSize: ".76rem", borderColor: moveTo.startsWith(v.path) ? "var(--accent)" : undefined }}
                onClick={() => setMoveTo(`${v.path}/phd-engineer-data`)}>
                {v.external ? <HardDrive size={13} /> : <Laptop size={13} />} {v.name} <span className="muted">({humanBytes(v.freeBytes)} free)</span>
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: ".45rem", flexWrap: "wrap" }}>
            <input className="input" style={{ flex: "1 1 260px" }} placeholder="/Volumes/My SSD/phd-engineer-data" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} />
            <button className="btn btn-accent" disabled={busy !== null || !moveTo.trim()} onClick={relocate}><FolderInput size={14} /> {busy === "move" ? "Moving…" : "Move here"}</button>
          </div>
        </div>
      </section>

      {/* 3 — backups */}
      <section style={{ display: "grid", gap: ".6rem" }}>
        <h3 style={{ fontSize: ".95rem", fontWeight: 650 }}>3. Backups</h3>
        <div className="card" style={{ padding: "1rem", display: "grid", gap: ".6rem" }}>
          <div style={{ display: "flex", gap: ".7rem", alignItems: "center", flexWrap: "wrap" }}>
            <Archive size={17} color="var(--accent)" />
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontWeight: 600, fontSize: ".88rem" }}>Snapshots of everything</div>
              <div className="muted" style={{ fontSize: ".76rem", wordBreak: "break-all" }}>
                {st.dbBackend === "sqlite" && st.objectBackend === "fs"
                  ? "Your database and every file live in one folder, so a snapshot is a complete, lossless copy — carry it to any drive."
                  : "Snapshots capture your files here; your database is on a server — back that up separately."}
                {backupDir ? ` Kept in ${backupDir}.` : ""}
              </div>
            </div>
            <button className="btn btn-accent" disabled={busy !== null} onClick={backupNow}><Archive size={14} /> {busy === "backup" ? "Backing up…" : "Back up now"}</button>
          </div>
          {backups.length === 0 ? <p className="muted" style={{ fontSize: ".8rem" }}>No backups yet.</p> : (
            <div style={{ display: "grid", gap: ".25rem" }}>
              {backups.map((b) => (
                <div key={b.name} className="phd-drive-row" style={{ display: "flex", gap: ".5rem", alignItems: "center", padding: ".4rem .5rem", borderRadius: 7, fontSize: ".8rem" }}>
                  <span style={{ flex: 1, minWidth: 0, display: "inline-flex", alignItems: "center", gap: ".3rem" }}>
                    {b.complete === false && <TriangleAlert size={12} color="#d97706" />}
                    <span style={{ fontWeight: 550 }}>{fmtTs(b.createdAt)}</span>
                    {b.note && <span className="muted" style={{ fontSize: ".72rem" }}> · {b.note}</span>}
                    {b.warning && <span className="muted" style={{ fontSize: ".7rem", color: "#d97706" }} title={b.warning}> · files only</span>}
                  </span>
                  <span className="muted" style={{ fontSize: ".72rem" }}>{humanBytes(b.sizeBytes)}</span>
                  {confirmRestore === b.name ? (
                    <>
                      <button className="btn btn-accent" style={{ padding: "1px 7px", fontSize: ".68rem" }} disabled={busy !== null} onClick={() => doRestore(b.name)}>Replace everything?</button>
                      <button className="btn btn-ghost" style={{ padding: "1px 5px", fontSize: ".68rem" }} onClick={() => setConfirmRestore(null)}>×</button>
                    </>
                  ) : (
                    <button className="btn btn-ghost" style={{ padding: "1px 7px", fontSize: ".7rem" }} disabled={busy !== null} onClick={() => setConfirmRestore(b.name)}><RotateCcw size={12} /> Restore</button>
                  )}
                  <button className="btn btn-ghost" style={{ padding: 3 }} title="Delete" onClick={() => delBackup(b.name)}><Trash2 size={12} color="var(--danger)" /></button>
                </div>
              ))}
            </div>
          )}
          <p className="muted" style={{ fontSize: ".74rem" }}>Restoring replaces your current workspace — a safety snapshot is taken first, so you can undo it.</p>

          {/* restore from ANOTHER location (external SSD, a copy from another machine) */}
          <div style={{ borderTop: "1px solid var(--line)", paddingTop: ".7rem", display: "grid", gap: ".4rem" }}>
            <div style={{ fontWeight: 600, fontSize: ".84rem", display: "inline-flex", alignItems: "center", gap: ".35rem" }}><Upload size={14} /> Restore from another location</div>
            <div className="muted" style={{ fontSize: ".76rem" }}>Point at a backup folder from an external drive or another computer (the folder with a <code>data</code> subfolder, or a data folder with <code>phd.db</code>).</div>
            <div style={{ display: "flex", gap: ".45rem", flexWrap: "wrap" }}>
              <input className="input" style={{ flex: "1 1 260px" }} placeholder="/Volumes/My SSD/phd-backups/phd-backup-…" value={extPath} onChange={(e) => setExtPath(e.target.value)} />
              <button className="btn" disabled={busy !== null || !extPath.trim()} onClick={restoreExternal}><RotateCcw size={14} /> {busy === "ext" ? "Restoring…" : "Restore this"}</button>
            </div>
          </div>
        </div>
      </section>

      {/* 4 — danger zone: reset the app */}
      <section style={{ display: "grid", gap: ".6rem" }}>
        <h3 style={{ fontSize: ".95rem", fontWeight: 650, color: "var(--danger)" }}>Danger zone</h3>
        <div className="card" style={{ padding: "1rem", border: "1px solid color-mix(in srgb, var(--danger) 40%, var(--line))", display: "grid", gap: ".6rem" }}>
          <div style={{ display: "flex", gap: ".7rem", alignItems: "center", flexWrap: "wrap" }}>
            <Power size={17} color="var(--danger)" />
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontWeight: 600, fontSize: ".88rem" }}>Reset the application</div>
              <div className="muted" style={{ fontSize: ".78rem" }}>Erase everything — projects, boards, files, settings — and start the setup fresh.</div>
            </div>
            {!reset && <button className="btn" style={{ borderColor: "var(--danger)", color: "var(--danger)" }} disabled={busy !== null} onClick={() => setReset({ typed: "", backupFirst: true })}><Power size={14} /> Reset app</button>}
          </div>
          {reset && (
            <div style={{ display: "grid", gap: ".5rem", borderTop: "1px solid var(--line)", paddingTop: ".6rem" }}>
              <div style={{ display: "flex", gap: ".55rem", alignItems: "flex-start" }}>
                <TriangleAlert size={16} color="var(--danger)" style={{ marginTop: 2, flexShrink: 0 }} />
                <div className="muted" style={{ fontSize: ".8rem" }}>This <strong>cannot be undone</strong>. Type <code>RESET</code> to confirm.</div>
              </div>
              <label style={{ display: "inline-flex", alignItems: "center", gap: ".4rem", fontSize: ".8rem" }}>
                <input type="checkbox" checked={reset.backupFirst} onChange={(e) => setReset({ ...reset, backupFirst: e.target.checked })} />
                Back everything up first (recommended)
              </label>
              <div style={{ display: "flex", gap: ".45rem", flexWrap: "wrap" }}>
                <input className="input" style={{ width: 160 }} placeholder="type RESET" value={reset.typed} onChange={(e) => setReset({ ...reset, typed: e.target.value })} />
                <button className="btn btn-accent" style={{ background: "var(--danger)" }} disabled={busy !== null || reset.typed !== "RESET"} onClick={doReset}><Power size={14} /> {busy === "reset" ? "Resetting…" : "Erase & start fresh"}</button>
                <button className="btn btn-ghost" onClick={() => setReset(null)}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
