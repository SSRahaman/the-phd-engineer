"use client";
import { MarkdownViewer } from "../MarkdownViewer";
import Link from "next/link";
import { useState } from "react";
import type { ClaudeFile } from "@/lib/claude/sync";
import type { Device } from "@/lib/devices";
import { humanBytes, plural } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Spinner } from "@/components/ui/Spinner";
import { useFetched } from "@/components/ui/useFetched";

/*
  What Claude Code has in `.claude` on each device that has this project linked: the memory files
  (readable here) and the installed skills (name and description — a device never sends a skill's
  body).

  >>> A device reports its whole picture at once; a file's `project` is the project it belongs to,
  or null for the person's own `~/.claude`. Shown here: this project's files and the personal
  ones, because both are in front of Claude when it works on this project on that machine.
  >>> Read-only. The files live on the machine; the dashboard only shows the last report.
*/

const Loading = () => (
  <ul className="list card" aria-busy="true" aria-label="Loading memory files">
    {[0, 1].map((i) => <li key={i} className="row"><span className="row-main"><span className="skeleton">Loading</span></span></li>)}
  </ul>
);

export function ClaudeFiles({ projectId }: { projectId: string }) {
  const { data, failed, reload } = useFetched<{ devices: Device[] }>("/api/devices");
  const [open, setOpen] = useState<ClaudeFile | null>(null);
  useLive({ areas: ["devices", "claude"], projectId }, reload);

  if (!data) return failed ? <LoadFailed what="The devices" {...failed} /> : <Loading />;
  const linked = data.devices.filter((d) => d.paths?.[projectId]);

  return (
    <div className="stack">
      {failed && <LoadFailed what="The devices" {...failed} />}
      {linked.length === 0 && (
        <div className="panel">
          <EmptyState title="No device has this project linked." body="Run phd link in the project's folder on a connected device."
            action={<Link className="btn" href="/connect">Connect a device</Link>} />
        </div>
      )}
      {linked.map((device) => <DeviceFiles key={device.id} device={device} projectId={projectId} onOpen={setOpen} />)}

      <Dialog open={open !== null} onClose={() => setOpen(null)} title={open?.name ?? ""} wide>
        {open && (
          <div className="stack-sm">
            <p className="meta"><span className="mono">{open.rel}</span> · {humanBytes(open.size)} · reported <RelativeTime iso={open.updatedAt} /></p>
            {/* A report over the size budget arrives without content or without its end; the device says so in `description`. */}
            {open.content && open.description && <p className="muted">{open.description}</p>}
            {open.content && /\.(md|markdown)$/i.test(open.rel) && <MarkdownViewer value={open.content} restricted="file" title={open.name} previewOnly />}
            {open.content ? <pre className="plain-text">{open.content}</pre> : <p className="muted">{open.description || "This file is empty."}</p>}
          </div>
        )}
      </Dialog>
    </div>
  );
}

/** What one device reported last. Each device is asked for by itself: one that fails still stands in the list and says so. */
function DeviceFiles({ device, projectId, onOpen }: { device: Device; projectId: string; onOpen: (f: ClaudeFile) => void }) {
  const { data, failed, reload } = useFetched<{ files?: ClaudeFile[] }>(`/api/devices/${device.id}`);
  useLive({ areas: ["devices", "claude"], projectId }, reload);
  const files = (data?.files ?? []).filter((f) => f.project === projectId || f.project === null);
  const memory = files.filter((f) => f.kind === "memory");
  const skills = files.filter((f) => f.kind === "skill");

  return (
    <section className="panel" aria-label={device.name}>
      <header className="panel-header">
        <h3 className="section-title truncate">{device.name}</h3>
        <span className="meta">Seen <RelativeTime iso={device.lastSeenAt} /></span>
      </header>
      <div className="stack">
        <p className="meta mono truncate">{device.paths[projectId]}</p>
        {failed && <LoadFailed what="The files of this device" line {...failed} />}
        {!data ? !failed && <Spinner label="Loading the files of this device" /> : files.length === 0 ? <p className="muted">This device has not reported its .claude files yet.</p> : (
          <div className="split">
            <div className="stack-sm">
              <h4 className="label">Memory · {plural(memory.length, "file")}</h4>
              {memory.length === 0 ? <p className="muted">No memory files.</p> : (
                <ul className="list">
                  {memory.map((f) => (
                    <li key={f.id}>
                      <button type="button" className="row list-row" onClick={() => onOpen(f)}>
                        <span className="row-main">
                          <span className="row-title truncate">{f.name}</span>
                          <span className="row-meta">
                            <span className="mono truncate">{f.rel}</span>
                            <span>{f.project ? "This project" : "All projects"}</span>
                          </span>
                        </span>
                        <span className="row-end is-inline">{humanBytes(f.size)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="stack-sm">
              <h4 className="label">Skills · {skills.length}</h4>
              {skills.length === 0 ? <p className="muted">No skills installed.</p> : (
                <ul className="list">
                  {skills.map((f) => (
                    <li key={f.id}>
                      <div className="row list-row">
                        <span className="row-main">
                          <span className="row-title truncate">{f.name}</span>
                          {f.description && <span className="meta clamp-2">{f.description}</span>}
                          <span className="row-meta"><span>{f.project ? "This project" : "All projects"}</span></span>
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
