"use client";
import { useEffect, useState } from "react";
import { KeyRound, ChevronRight, ChevronDown, Copy, Check, TriangleAlert, Terminal, Database } from "lucide-react";
import { toast } from "./Toaster";

/*
  "Forgot the MariaDB root password?" — a copy-paste RESET guide, detected for this machine.

  >>> It never RUNS anything: a reset needs sudo, stops the DB, and starts it with auth OFF. We show
  the exact steps for the detected install (Homebrew / systemd / generic) and the user runs them in
  their own terminal. Pairs with the Restore panel's DB-root-password field.
*/

interface ResetStep { n: number; title: string; cmd?: string; sql?: string; note?: string }
interface Guide { platform: string; manager: string; steps: ResetStep[]; caution: string }

function CopyLine({ text, mono }: { text: string; mono: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(text)
    .then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); })
    .catch(() => toast("Could not reach the clipboard — select and copy manually", "error"));
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: ".4rem", background: "var(--bg)", borderRadius: 6, padding: ".35rem .5rem" }}>
      <pre style={{ margin: 0, flex: 1, minWidth: 0, fontSize: ".72rem", fontFamily: mono ? "ui-monospace, monospace" : undefined, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{text}</pre>
      <button className="btn btn-ghost" onClick={copy} title="Copy" style={{ padding: ".1rem .35rem", fontSize: ".7rem", flexShrink: 0 }}>
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
    </div>
  );
}

export function DbRootResetHelp() {
  const [open, setOpen] = useState(false);
  const [guide, setGuide] = useState<Guide | null>(null);
  useEffect(() => {
    if (!open || guide) return;
    fetch("/api/system/db-reset-guide").then((r) => (r.ok ? r.json() : null)).then(setGuide).catch(() => {});
  }, [open, guide]);

  return (
    <div className="card" style={{ padding: ".6rem .75rem", display: "grid", gap: ".5rem" }}>
      <button onClick={() => setOpen((v) => !v)}
        style={{ display: "flex", alignItems: "center", gap: ".45rem", width: "100%", padding: 0, border: "none", background: "transparent", cursor: "pointer", textAlign: "left", color: "var(--ink)" }}>
        {open ? <ChevronDown size={14} className="muted" /> : <ChevronRight size={14} className="muted" />}
        <KeyRound size={14} color="var(--accent)" />
        <span style={{ fontSize: ".8rem", fontWeight: 550 }}>Forgot the MariaDB root password?</span>
        <span className="muted" style={{ fontSize: ".72rem", marginLeft: "auto" }}>reset it — terminal steps</span>
      </button>

      {open && (
        <div className="phd-fade-in" style={{ display: "grid", gap: ".5rem" }}>
          {!guide ? <span className="muted" style={{ fontSize: ".75rem" }}>Detecting your database install…</span> : (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: ".35rem", fontSize: ".72rem" }}>
                <Database size={12} className="muted" /><span className="muted">Detected: <strong>{guide.platform}</strong> ({guide.manager}). Run these in a terminal — the dashboard won&apos;t (it needs sudo).</span>
              </div>
              <div style={{ display: "flex", gap: ".4rem", alignItems: "flex-start", fontSize: ".72rem", color: "#d97706", background: "color-mix(in srgb,#d97706 8%,transparent)", border: "1px solid color-mix(in srgb,#d97706 35%,var(--line))", borderRadius: 6, padding: ".4rem .5rem" }}>
                <TriangleAlert size={13} style={{ flexShrink: 0, marginTop: 1 }} /><span>{guide.caution}</span>
              </div>
              {guide.steps.map((s) => (
                <div key={s.n} style={{ display: "grid", gap: ".25rem" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: ".35rem", fontSize: ".76rem", fontWeight: 550 }}>
                    <span style={{ minWidth: 18, height: 18, borderRadius: 999, background: "var(--sunken)", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: ".68rem", flexShrink: 0 }}>{s.n}</span>
                    {s.title}
                  </div>
                  {s.cmd && <div style={{ paddingLeft: "1.5rem" }}><CopyLine text={s.cmd} mono /></div>}
                  {s.sql && (
                    <div style={{ paddingLeft: "1.5rem" }}>
                      <div className="muted" style={{ fontSize: ".68rem", display: "inline-flex", alignItems: "center", gap: ".25rem", marginBottom: ".15rem" }}><Terminal size={11} /> at the <code>mysql&gt;</code> prompt (replace <code>YOUR_NEW_PASSWORD</code>):</div>
                      <CopyLine text={s.sql} mono />
                    </div>
                  )}
                  {s.note && <div className="muted" style={{ fontSize: ".68rem", paddingLeft: "1.5rem" }}>{s.note}</div>}
                </div>
              ))}
              <span className="muted" style={{ fontSize: ".7rem" }}>Then use the new password in the <strong>MariaDB root password</strong> field above (and <strong>Remember for this project</strong> to save it).</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
