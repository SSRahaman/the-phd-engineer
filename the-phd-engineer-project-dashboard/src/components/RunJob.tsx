"use client";
import { useEffect, useRef, useState } from "react";
import { Play, TriangleAlert, Check, X, Loader2, Eye, Terminal, Copy } from "lucide-react";
import { toast } from "./Toaster";

/*
  Runs one machine-changing job and streams it — the UI half of lib/commandJob + /api/…/run.

  >>> RULE: the destructive step is the USER'S to trigger. This never fires a real run on its
  own: pressing the button does a DRY RUN first, which executes nothing and prints the exact
  commands. Only an explicit second press ("Yes, run it") sends `confirm: "RUN"`. That mirrors
  the API, which refuses an unconfirmed run with 409 — belt and braces, because a mistaken
  `bench update` or restore on someone's real bench is not undoable.

  >>> AWARENESS: before anything is pressed, we ask the server for the PLAN (`{ plan: true }`,
  which runs nothing) and show the EXACT command up-front. Because the plan and the real run
  share the same server-side builder, what's displayed is byte-identical to what executes — so
  a layman always knows precisely what will run, and can copy a paste-ready version.

  >>> Steps needing root are never executed; they come back in `manualSteps` for the user to run.
*/

type Job = {
  status: "running" | "done" | "failed" | "skipped" | "idle";
  phase?: string; stepIndex?: number; totalSteps?: number;
  lines?: string[]; manualSteps?: { title: string; cmd: string; args: string[] }[];
  dryRun?: boolean; error?: string;
  signature?: string; label?: string; startedAt?: string;
};

type PlanStep = { title: string; argv: string[]; cwd: string | null; needsSudo: boolean };

/** Quote a token so the displayed/copied command is unambiguous and safe to paste into a shell.
 *  (The app itself runs via argv with shell:false, so quoting only matters for the human's copy.) */
const shq = (s: string) => (/^[A-Za-z0-9_./:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** Opt keys that carry a SECRET — NEVER put these in the job signature. The signature is stored on
 *  the job and returned by GET /run on every poll, so a secret here would leak in plaintext (and the
 *  value isn't stable across a refresh anyway, e.g. a typed password isn't repopulated). */
const SECRET_OPT_KEYS = new Set(["dbRootPassword"]);
/** Stable, secret-free identity for an action — matches the server's stored signature (both capped). */
const signatureOf = (kind: string, opts?: Record<string, unknown>): string => {
  const clean = Object.fromEntries(Object.entries(opts ?? {}).filter(([k]) => !SECRET_OPT_KEYS.has(k)));
  return `${kind}:${JSON.stringify(clean)}`.slice(0, 300);
};

export function RunJob({ projectId, kind, label, opts, danger }: {
  projectId: string;
  kind: string;
  label: string;
  opts?: Record<string, unknown>;
  /** One line saying what this changes — shown before the confirm. */
  danger: string;
}) {
  const [job, setJob] = useState<Job | null>(null);
  const [armed, setArmed] = useState(false);   // dry run done → a real run is one press away
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<{ steps: PlanStep[]; bench?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const optsKey = JSON.stringify(opts ?? {});
  // A stable, SECRET-FREE identity for THIS action, so we can tell the project's in-flight job apart
  // from a different RunJob's (one job runs per project; the board has many RunJobs). Excludes secret
  // opts (a password would otherwise leak via the job's signature on GET /run) and matches the
  // server's 300-char cap so a long-path job still recognises itself.
  const sig = signatureOf(kind, opts);
  const toasted = useRef<string | null>(null);

  // Adopt any job already in flight for this project (survives a page refresh): a RUNNING job (so
  // we reflect/block correctly) or OUR action's last result. A finished job belonging to a DIFFERENT
  // action is ignored, so this RunJob doesn't show someone else's output.
  useEffect(() => {
    let alive = true;
    fetch(`/api/projects/${projectId}/run`).then((r) => (r.ok ? r.json() : null)).then((j: Job | null) => {
      // Adopt a RUNNING job (to reflect/block), or OUR action's last REAL result — never a stale dry run.
      if (!alive || !j || j.status === "idle") return;
      if (!(j.status === "running" || (j.signature === sig && !j.dryRun))) return;
      /*
        >>> A job that had ALREADY finished must not toast. Adopting it left the dedupe ref null, so
        the completion effect fired as if we had just watched it end — announcing "Update finished"
        on every page load, for a run from yesterday. Only transitions OBSERVED in this session are
        news; seed the ref with what we adopted.
      */
      if (j.status !== "running") toasted.current = `${j.status}:${j.startedAt ?? ""}`;
      setJob(j);
    }).catch(() => {});
    return () => { alive = false; };
  }, [projectId, sig]);

  // Poll while ANY job is running for this project (covers both start-initiated and refresh-adopted
  // jobs). When it stops, polling stops on its own.
  useEffect(() => {
    if (job?.status !== "running") return;
    const t = setTimeout(() => {
      fetch(`/api/projects/${projectId}/run`).then((r) => r.json()).then((j: Job) => setJob(j))
        .catch(() => setJob((p) => (p ? { ...p, status: "failed" } : p)));
    }, 700);
    return () => clearTimeout(t);
  }, [job, projectId]);

  // Toast once when OUR real run finishes (not a dry run, not another action's job).
  useEffect(() => {
    if (!job || job.status === "running" || job.dryRun || job.signature !== sig) return;
    const key = `${job.status}:${job.startedAt ?? ""}`;
    if (toasted.current === key) return;
    toasted.current = key;
    toast(job.status === "done" ? `${label} finished` : job.error || `${label} failed`, job.status === "done" ? "success" : "error");
  }, [job, sig, label]);

  // Ask the server what WOULD run (executes nothing) and show it up-front. Re-runs when the
  // options change (a different site, destination folder or backup file → a different command).
  useEffect(() => {
    let alive = true;
    fetch(`/api/projects/${projectId}/run`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, ...opts, plan: true }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setPlan(d?.plan ? { steps: d.steps, bench: d.bench } : null); })
      .catch(() => { if (alive) setPlan(null); });
    return () => { alive = false; };
  }, [projectId, kind, optsKey]);

  /** Copy a ready-to-paste version: cd into the bench, then the quoted command(s). */
  function copyCmd() {
    if (!plan?.steps.length) return;
    const text = plan.steps
      .map((st) => { const c = st.argv.map(shq).join(" "); return plan.bench ? `cd ${shq(plan.bench)} && ${c}` : c; })
      .join("\n");
    navigator.clipboard.writeText(text)
      .then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })
      .catch(() => toast("Could not reach the clipboard — select and copy manually", "error"));
  }

  async function start(dryRun: boolean) {
    setBusy(true);
    const res = await fetch(`/api/projects/${projectId}/run`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, ...opts, dryRun, sig, ...(dryRun ? {} : { confirm: "RUN" }) }),
    });
    setBusy(false);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { toast(d.error || d.hint || "Could not start", "error"); return; }
    setJob(d);                 // the poll effect above takes over from here
    if (dryRun) setArmed(true);
  }

  const running = job?.status === "running";
  // Is the running/last job THIS action's, or a different one sharing the project's single job slot?
  const mine = job?.signature === sig;
  const busyOther = !!running && !mine;   // another command is running on this bench — block + inform
  return (
    <div style={{ display: "grid", gap: ".45rem" }}>
      {!!plan?.steps.length && (
        <div className="card" style={{ padding: ".5rem .65rem", display: "grid", gap: ".35rem" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: ".5rem" }}>
            <span className="muted" style={{ fontSize: ".72rem", fontWeight: 550, display: "inline-flex", alignItems: "center", gap: ".3rem" }}>
              <Terminal size={12} /> This is the exact command that will run:
            </span>
            <button className="btn btn-ghost" onClick={copyCmd} style={{ padding: ".15rem .45rem", fontSize: ".72rem" }} title="Copy a ready-to-paste version (includes cd into the bench)">
              {copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
            </button>
          </div>
          <pre style={{ margin: 0, fontSize: ".72rem", fontFamily: "ui-monospace, monospace", whiteSpace: "pre-wrap", wordBreak: "break-word", background: "var(--bg)", padding: ".4rem .5rem", borderRadius: 6 }}>
            {plan.steps.map((st) => `$ ${st.argv.map(shq).join(" ")}`).join("\n")}
          </pre>
          {plan.bench && <span className="muted" style={{ fontSize: ".7rem" }}>Runs in {plan.bench}</span>}
          {plan.steps.some((s) => s.needsSudo) && (
            <span className="muted" style={{ fontSize: ".7rem" }}>Any step that needs your password is never run for you — you run those yourself.</span>
          )}
        </div>
      )}
      {busyOther ? (
        // A different command is already running on this bench — one runs at a time. Block re-starting
        // and say which, so a refresh + re-click can't collide with (or resurrect) a live job.
        <div className="card" style={{ padding: ".5rem .65rem", display: "flex", alignItems: "center", gap: ".45rem", fontSize: ".76rem" }}>
          <Loader2 size={13} className="spin" color="var(--accent)" />
          <span>A command is already running on this bench{job?.label ? <> — <strong>{job.label}</strong></> : ""}. Wait for it to finish.</span>
        </div>
      ) : (
        <div style={{ display: "flex", gap: ".4rem", alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn btn-ghost" disabled={busy || running} onClick={() => start(true)} style={{ padding: ".25rem .55rem", fontSize: ".76rem" }}
            title="Show exactly what would run — changes nothing">
            {running && job?.dryRun ? <Loader2 size={13} className="spin" /> : <Eye size={13} />} Preview
          </button>
          {armed && (
            <button className="btn" disabled={busy || running} onClick={() => { setArmed(false); start(false); }}
              style={{ padding: ".25rem .55rem", fontSize: ".76rem", color: "var(--danger)", borderColor: "var(--danger)" }}>
              {running && !job?.dryRun ? <Loader2 size={13} className="spin" /> : <Play size={13} />} Yes, run it
            </button>
          )}
          <span className="muted" style={{ fontSize: ".72rem", display: "inline-flex", alignItems: "center", gap: ".25rem" }}>
            <TriangleAlert size={11} /> {danger}
          </span>
        </div>
      )}

      {mine && job && job.status !== "idle" && (
        <div className="card" style={{ padding: ".5rem .65rem", display: "grid", gap: ".3rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontSize: ".76rem" }}>
            {job.status === "running" ? <Loader2 size={12} className="spin" color="var(--accent)" />
              : job.status === "done" ? <Check size={12} color="var(--ok)" /> : <X size={12} color="var(--danger)" />}
            <strong>{job.dryRun ? "Preview — nothing was changed" : label}</strong>
            <span className="muted">{job.phase}{job.totalSteps ? ` · step ${job.stepIndex}/${job.totalSteps}` : ""}</span>
          </div>
          {!!job.lines?.length && (
            <pre style={{ margin: 0, maxHeight: 220, overflowY: "auto", overscrollBehavior: "contain", fontSize: ".7rem", fontFamily: "ui-monospace, monospace", whiteSpace: "pre-wrap", background: "var(--bg)", padding: ".4rem .5rem", borderRadius: 6 }}>
              {job.lines.join("\n")}
            </pre>
          )}
          {!!job.manualSteps?.length && (
            <div className="muted" style={{ fontSize: ".72rem" }}>
              Needs your password — run these yourself: {job.manualSteps.map((m) => <code key={m.title} style={{ marginRight: ".4rem" }}>{m.cmd} {m.args.join(" ")}</code>)}
            </div>
          )}
          {job.dryRun && job.status === "done" && <span className="muted" style={{ fontSize: ".72rem" }}>Looks right? Press <strong>Yes, run it</strong> to do it for real.</span>}
        </div>
      )}
    </div>
  );
}
