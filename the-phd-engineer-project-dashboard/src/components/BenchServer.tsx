"use client";
import { useEffect, useRef, useState } from "react";
import { Play, Square, RotateCw, Loader2, Circle, Terminal, Copy, Check } from "lucide-react";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";

/*
  Start / restart / stop the project's dev server, supervised (see lib/benchProcess).

  >>> These are real: start actually runs `bench start` and keeps it up; stop kills the whole
  process group so the port is freed. Because a real process is touched, stop and restart go
  through a confirm — a mis-click here interrupts a running server. Start streams the live log.
*/

type State = {
  status: "running" | "stopped" | "exited" | "idle" | "conflict";
  pid?: number; startedAt?: string; exitCode?: number | null; lines?: string[];
  conflicts?: { port: number; pids: number[] }[]; message?: string; freeCommand?: string;
};

export function BenchServer({ projectId }: { projectId: string }) {
  const [st, setSt] = useState<State>({ status: "idle" });
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  function copyFree() {
    if (!st.freeCommand) return;
    navigator.clipboard.writeText(st.freeCommand)
      .then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })
      .catch(() => toast("Could not reach the clipboard — select and copy manually", "error"));
  }

  const load = () => fetch(`/api/projects/${projectId}/serve`).then((r) => r.json()).then(setSt).catch(() => {});
  useEffect(() => {
    load();
    poll.current = setInterval(load, 1500);
    return () => { if (poll.current) clearInterval(poll.current); };
  }, [projectId]);

  async function act(action: "start" | "free-start" | "restart" | "stop") {
    setBusy(true);
    const r = await fetch(`/api/projects/${projectId}/serve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) {
      setSt(d);
      if (d.status === "conflict") toast(d.message || "A bench is already running here.", "warning");
      else toast(action === "stop" ? "Server stopped." : action === "restart" ? "Restarting…" : "Starting…", "success");
    } else toast(d.error || "Could not do that", "error");
  }

  const running = st.status === "running";
  const conflict = st.status === "conflict";
  const dot = running ? "var(--ok)" : st.status === "exited" || conflict ? "var(--danger)" : "var(--muted)";
  return (
    <div style={{ display: "grid", gap: ".45rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
        <Circle size={10} fill={dot} color={dot} />
        <span style={{ fontSize: ".8rem", fontWeight: 550 }}>
          {running ? `Running (pid ${st.pid})` : conflict ? "A bench is already running here" : st.status === "exited" ? `Exited${st.exitCode != null ? ` (code ${st.exitCode})` : ""}` : st.status === "stopped" ? "Stopped" : "Not running"}
        </span>
        {!running && !conflict && (
          <button className="btn" disabled={busy} onClick={() => act("start")} style={{ padding: ".25rem .6rem", fontSize: ".78rem" }}>
            {busy ? <Loader2 size={13} className="spin" /> : <Play size={13} />} Start
          </button>
        )}
        {conflict && (
          <ConfirmButton className="btn" style={{ padding: ".25rem .55rem", fontSize: ".78rem", color: "var(--danger)" }}
            question={`Free the ports and start? This kills whatever holds ${(st.conflicts ?? []).map((c) => c.port).join(", ")} (pids ${(st.conflicts ?? []).flatMap((c) => c.pids).join(", ")}) — including a bench you started elsewhere.`}
            confirmLabel="Free & start" onConfirm={() => act("free-start")}>
            <Play size={13} /> Free the ports &amp; start
          </ConfirmButton>
        )}
        {running && (
          <>
            <ConfirmButton className="btn btn-ghost" style={{ padding: ".25rem .55rem", fontSize: ".78rem" }}
              question="Restart the dev server? It stops, then starts again." confirmLabel="Restart" onConfirm={() => act("restart")}>
              <RotateCw size={13} /> Restart
            </ConfirmButton>
            <ConfirmButton className="btn btn-ghost" style={{ padding: ".25rem .55rem", fontSize: ".78rem", color: "var(--danger)" }}
              question="Stop the dev server? It kills the process and frees the port." confirmLabel="Stop" onConfirm={() => act("stop")}>
              <Square size={13} /> Stop
            </ConfirmButton>
          </>
        )}
      </div>
      {conflict && st.message && <span className="muted" style={{ fontSize: ".72rem" }}>{st.message}</span>}
      {conflict && st.freeCommand && (
        <div className="card" style={{ padding: ".5rem .65rem", display: "grid", gap: ".35rem" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: ".5rem" }}>
            <span className="muted" style={{ fontSize: ".72rem", fontWeight: 550, display: "inline-flex", alignItems: "center", gap: ".3rem" }}>
              <Terminal size={12} /> Prefer to do it in a terminal? Run:
            </span>
            <button className="btn btn-ghost" onClick={copyFree} style={{ padding: ".15rem .45rem", fontSize: ".72rem" }} title="Copy this command">
              {copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
            </button>
          </div>
          <pre style={{ margin: 0, fontSize: ".72rem", fontFamily: "ui-monospace, monospace", whiteSpace: "pre-wrap", wordBreak: "break-word", background: "var(--bg)", padding: ".4rem .5rem", borderRadius: 6 }}>
            {`$ ${st.freeCommand}`}
          </pre>
          <span className="muted" style={{ fontSize: ".7rem" }}>Frees the ports by stopping whatever holds them. If one won’t quit, add <code>-9</code> before the pipe target: <code>… | xargs kill -9</code>.</span>
        </div>
      )}
      {!!st.lines?.length && (
        <pre style={{ margin: 0, maxHeight: 200, overflowY: "auto", overscrollBehavior: "contain", fontSize: ".7rem", fontFamily: "ui-monospace, monospace", whiteSpace: "pre-wrap", background: "var(--bg)", padding: ".4rem .5rem", borderRadius: 6 }}>
          {st.lines.slice(-60).join("\n")}
        </pre>
      )}
    </div>
  );
}
