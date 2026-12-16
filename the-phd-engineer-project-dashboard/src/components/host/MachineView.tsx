"use client";
import Link from "next/link";
import { useEffect, useReducer, useRef } from "react";
import { humanBytes, plural } from "@/lib/fmt";
import type { HostPort, HostProgram, HostSnapshot } from "@/lib/host/types";
import {
  POLL_MS, START, arrive, claudeRows, duration, historySpan, isHostAnswer, keepsAsking, levelOf, levelWord, loadLevel, networkPorts,
  share, sparkPoints, systemName, worst, type ClaudeRow, type Level,
} from "@/lib/host/view";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Spinner } from "@/components/ui/Spinner";
import { StatusDot } from "@/components/ui/StatusDot";

/*
  The machine this dashboard runs on, laid out for a phone first: what is the machine doing, and
  what is Claude doing on it. The owner opens it while travelling, over a private network or a
  tunnel (docs/designs/macmini-remote.md).

  >>> WHY every rule is in `lib/host/view.ts`: this file only draws. When to keep a reading, when
  to clear it, when to stop asking and what counts as high are pure functions with tests; no
  browser is needed to check them.
  >>> RULE: it asks only while the tab is in view. A phone in a pocket must not keep a Mac busy.
  >>> RULE: one request at a time. On a slow connection the next tick waits for the answer that is
  on its way instead of piling a second request on top.
  >>> RESTRICTION: nothing here decides who may look. `GET /api/host` does (a signed-in admin, and
  only where sign-in is required); this screen shows the refusal in words.
*/

const SPARK_W = 120;
const SPARK_H = 28;

export function MachineView() {
  const [state, dispatch] = useReducer(arrive, START);
  // The timer reads the newest state without being restarted by it.
  const asking = useRef(true);
  useEffect(() => { asking.current = keepsAsking(state); }, [state]);

  useEffect(() => {
    let alive = true;
    let busy = false;
    const ctl = new AbortController();
    const ask = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const res = await fetch("/api/host", { cache: "no-store", signal: ctl.signal, headers: { accept: "application/json" } });
        if (!alive) return;
        if (res.status === 401 || res.status === 403) { dispatch({ kind: "refused", status: res.status }); return; }
        const body: unknown = res.ok ? await res.json().catch(() => null) : null;
        if (!alive) return;
        dispatch(isHostAnswer(body) ? { kind: "answer", answer: body } : { kind: "failed" });
      } catch {
        if (alive) dispatch({ kind: "failed" });
      } finally {
        busy = false;
      }
    };
    void ask();
    const timer = window.setInterval(() => { if (asking.current) void ask(); }, POLL_MS);
    // Coming back to the tab asks at once, also after a refusal: the person may have signed in.
    const onShow = () => { if (document.visibilityState === "visible") void ask(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { alive = false; ctl.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", onShow); };
  }, []);

  const { answer, refusal, failed } = state;

  if (refusal) {
    return (
      <>
        <PageHeader title="Machine" />
        <div className="panel"><EmptyState title={refusal.title} body={refusal.body} /></div>
      </>
    );
  }
  if (!answer) {
    return (
      <>
        <PageHeader title="Machine" />
        <div className="panel">
          {failed
            ? <EmptyState title="The machine could not be reached." body="This page tries again every few seconds while it is open." />
            : <div className="empty"><Spinner label="Reading the machine" /></div>}
        </div>
      </>
    );
  }
  if (!answer.available) {
    return (
      <>
        <PageHeader title="Machine" />
        <div className="panel">
          <EmptyState title={answer.reason === "sign-in" ? "Turn on sign-in to see this machine." : "There is no machine to show here."} body={answer.message} />
        </div>
      </>
    );
  }

  const snap = answer.snapshot;
  const claude = claudeRows(snap, answer.sessions);
  const open = networkPorts(snap.ports);

  return (
    <>
      <PageHeader title="Machine" meta={<><span>{snap.machine.hostname}</span><span>Read <RelativeTime iso={snap.at} /></span></>} />
      <div className="stack">
        {failed && (
          <p className="note note-warn" role="status">
            The machine did not answer just now. These figures were read <RelativeTime iso={snap.at} />; this page keeps trying.
          </p>
        )}
        {snap.unavailable.length > 0 && <p className="note">Could not be read on this machine: {snap.unavailable.join(", ")}.</p>}
        <NowPanel snap={snap} />
        <HistoryPanel snap={snap} />
        <ClaudePanel rows={claude} />
        <PortsPanel ports={snap.ports} open={open.length} />
        <ProgramsPanel programs={snap.programs} total={snap.programCount} />
      </div>
    </>
  );
}

function Gauge({ label, percent, detail, level }: { label: string; percent: number | null; detail: string; level: Level }) {
  const word = levelWord(level);
  return (
    <li className="gauge">
      <div className="gauge-head">
        <span className="gauge-label">{label}</span>
        {/* The word carries the warning; the bar's colour only repeats it. */}
        {word && <Badge tone={level === "danger" ? "danger" : "warn"}>{word}</Badge>}
        <span className="gauge-value">{percent === null ? "No figure yet" : `${percent}%`}</span>
      </div>
      <progress className={`meter gauge-meter is-${level}`} max={100} value={percent ?? 0} aria-label={`${label} in use`} />
      <span className="meta">{detail}</span>
    </li>
  );
}

function NowPanel({ snap }: { snap: HostSnapshot }) {
  const { machine, cpu, memory, disks } = snap;
  const load = cpu.load[0];
  const cpuPct = cpu.percent === null ? null : Math.round(cpu.percent);
  const memPct = memory ? share(memory.usedBytes, memory.totalBytes) : null;
  // The processor is called busy when EITHER figure says so: a queue of waiting programs can be
  // long while the share in use over the last few seconds still looks moderate.
  const cpuLevel = worst(levelOf(cpuPct), loadLevel(load, machine.cores));
  return (
    <section className="panel" aria-labelledby="mc-now">
      <header className="panel-header"><h2 id="mc-now" className="section-title">Now</h2></header>
      <div className="stack">
        <ul className="gauges">
          <Gauge label="Processor" percent={cpuPct} level={cpuLevel}
            detail={`Load ${load.toFixed(2)} on ${plural(machine.cores, "core")}`} />
          <Gauge label="Memory" percent={memPct} level={levelOf(memPct)}
            detail={memory ? `${humanBytes(memory.usedBytes)} in use of ${humanBytes(memory.totalBytes)}` : "The system's memory figures could not be read"} />
          {disks.map((d) => {
            const used = share(d.totalBytes - d.freeBytes, d.totalBytes);
            return (
              <Gauge key={d.what} label={d.what === "Dashboard data" ? "Disk with the dashboard's data" : "Disk with the home folder"}
                percent={used} level={levelOf(used)} detail={`${humanBytes(d.freeBytes)} free of ${humanBytes(d.totalBytes)}`} />
            );
          })}
        </ul>
        <dl className="facts">
          <dt>System</dt><dd>{systemName(machine.platform)} <span className="muted">{machine.release} · {machine.arch}</span></dd>
          <dt>Running for</dt><dd>{duration(machine.uptimeSec)}</dd>
          <dt>Programs</dt><dd>{snap.programCount.toLocaleString("en")}</dd>
        </dl>
      </div>
    </section>
  );
}

function Spark({ label, values, top, latest }: { label: string; values: (number | null)[]; top?: number; latest: string }) {
  const points = sparkPoints(values, SPARK_W, SPARK_H, top);
  if (!points) return null;
  return (
    <li className="spark-item">
      <span className="spark-head"><span className="stat-label">{label}</span><span className="spark-latest">{latest}</span></span>
      <svg className="spark" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" role="img" aria-label={`${label}: now ${latest}`}>
        <polyline points={points} />
      </svg>
    </li>
  );
}

function HistoryPanel({ snap }: { snap: HostSnapshot }) {
  const span = historySpan(snap.history);
  const last = snap.history[snap.history.length - 1];
  return (
    <section className="panel" aria-labelledby="mc-history">
      <header className="panel-header">
        <h2 id="mc-history" className="section-title">History</h2>
        {span && <span className="meta">the last {span}</span>}
      </header>
      {!span || !last ? (
        <p className="meta">The history fills while the dashboard runs: one point every 30 seconds, kept for two hours. It starts again when the dashboard restarts.</p>
      ) : (
        <ul className="sparks">
          <Spark label="Processor" values={snap.history.map((p) => p.cpu)} top={100} latest={last.cpu === null ? "no figure" : `${Math.round(last.cpu)}%`} />
          <Spark label="Memory" values={snap.history.map((p) => p.mem)} top={100} latest={last.mem === null ? "no figure" : `${Math.round(last.mem)}%`} />
          <Spark label="Load" values={snap.history.map((p) => p.load)} top={snap.machine.cores} latest={last.load.toFixed(2)} />
          <Spark label="Claude programs" values={snap.history.map((p) => p.claude)} latest={String(last.claude)} />
        </ul>
      )}
    </section>
  );
}

function ClaudePanel({ rows }: { rows: ClaudeRow[] }) {
  return (
    <section className="panel" aria-labelledby="mc-claude">
      <header className="panel-header">
        <h2 id="mc-claude" className="section-title">Claude Code</h2>
        <span className="meta">{rows.length === 0 ? "not running" : `${plural(rows.length, "program")} running`}</span>
      </header>
      {rows.length === 0 ? (
        <EmptyState title="No Claude Code program is running on this machine." body="When one starts, it is listed here with the folder it works in." />
      ) : (
        <>
          <ul className="list">
            {rows.map((r) => (
              <li key={r.pid}>
                <div className="row is-top">
                  <div className="row-main">
                    <span className="row-title mono">{r.folder ?? "Folder could not be read"}</span>
                    <span className="row-meta">
                      <span>Running for {duration(r.elapsedSec)}</span>
                      <span>{Math.round(r.cpu)}% of one core</span>
                      <span>{humanBytes(r.rssBytes)} of memory</span>
                    </span>
                    {r.session ? (
                      <span className="row-meta">
                        <span>Latest session in this folder</span>
                        <Link className="row-link" href={`/sessions/${encodeURIComponent(r.session.id)}`}>{r.session.title}</Link>
                      </span>
                    ) : (
                      <span className="row-meta"><span>No session has been synced from this folder yet</span></span>
                    )}
                  </div>
                  {r.session && (
                    <div className="row-end">
                      <StatusDot tone={r.session.status === "active" ? "ok" : "muted"}
                        label={r.session.status === "active" ? "Syncing" : r.session.status === "ended" ? "Ended" : "Quiet"} />
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {/* Said plainly, because the link is by folder and not by program. */}
          <p className="meta machine-foot">A program is matched to a session by its folder, so two programs in one folder show the same session.</p>
        </>
      )}
    </section>
  );
}

function PortsPanel({ ports, open }: { ports: HostPort[]; open: number }) {
  return (
    <section className="panel" aria-labelledby="mc-ports">
      <header className="panel-header">
        <h2 id="mc-ports" className="section-title">Listening ports</h2>
        <span className="meta">{ports.length === 0 ? "none found" : plural(ports.length, "port")}</span>
      </header>
      {ports.length === 0 ? (
        <EmptyState title="No listening port was found." body="On a Mac, ports of programs started by another account may not be visible to the dashboard." />
      ) : (
        <>
          {open > 0 && (
            <p className="note note-warn machine-note">
              {open === 1 ? "One port accepts" : `${open} ports accept`} connections from other devices on the network. Check that each one is meant to.
            </p>
          )}
          <ul className="list">
            {ports.map((p) => (
              <li key={`${p.port}-${p.pid}-${p.reach}`}>
                <div className="row">
                  <div className="row-main">
                    <span className="row-title"><span className="mono">{p.port}</span> {p.label ?? p.name}</span>
                    {p.label && <span className="row-meta"><span>{p.name}</span></span>}
                  </div>
                  <div className="row-end">
                    {p.reach === "network" ? <Badge tone="warn">Open to the network</Badge> : <Badge>This machine only</Badge>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ProgramsPanel({ programs, total }: { programs: HostProgram[]; total: number }) {
  return (
    <section className="panel" aria-labelledby="mc-programs">
      <header className="panel-header">
        <h2 id="mc-programs" className="section-title">Busiest programs</h2>
        <span className="meta">{programs.length} of {total.toLocaleString("en")}</span>
      </header>
      {programs.length === 0 ? (
        <EmptyState title="The list of programs could not be read." />
      ) : (
        <>
          <ul className="list">
            {programs.map((p) => (
              <li key={p.pid}>
                <div className="row">
                  <div className="row-main">
                    <span className="row-title">{p.label ?? p.name}</span>
                    <span className="row-meta">
                      {p.label && <span>{p.name}</span>}
                      <span>running for {duration(p.elapsedSec)}</span>
                    </span>
                  </div>
                  <div className="row-end machine-figures">
                    <span>{Math.round(p.cpu)}%</span>
                    <span>{humanBytes(p.rssBytes)}</span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {/* Why nothing more is shown about a program: its arguments can hold passwords. */}
          <p className="meta machine-foot">Processor is a share of one core. A program is shown by its name only; its command line is never read out, since it can hold passwords.</p>
        </>
      )}
    </section>
  );
}
