"use client";
import { useState } from "react";
import { ExternalLink, Pencil } from "lucide-react";
import type { Project } from "@/lib/store/types";
import { frameworkLabel, hasFramework } from "@/lib/frameworks";
import { humanBytes } from "@/lib/fmt";
import { normalizeRepoUrl } from "@/lib/repoUrl";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { ConnectionsPanel } from "../ConnectionsPanel";
import { LoadFailed } from "../ui/LoadFailed";
import { CopyButton } from "../ui/CopyButton";
import { RelativeTime } from "../ui/RelativeTime";
import { Swatch } from "../ui/Swatch";
import { useProjectApps } from "./Connect";
import type { IndexInfo } from "./ProjectPage";
import { Languages } from "./Languages";
import { ProjectForm } from "./ProjectForm";

/*
  Overview — what the project is and where it lives: repository and setup facts, the description,
  how Claude should work in it, what it is connected to, its tech stack and its key numbers.

  >>> Size, files, tech and features are what a device last pushed. The numbers always carry which
  device and how long ago — without that a snapshot reads as live truth.
*/

const isHex = (v: string | null | undefined): v is string => !!v && /^#[0-9a-f]{3,8}$/i.test(v);

/** An address that was copied for SSH (`git@…`) opens its page on the web. One that no browser can open is only text. */
function Out({ href }: { href: string }) {
  const web = /^https?:\/\//i.test(href) ? href : normalizeRepoUrl(href).webUrl;
  if (!web) return <span>{href}</span>;
  return <a className="link" href={web} target="_blank" rel="noreferrer">{href.replace(/^https?:\/\//, "")} <ExternalLink size={12} aria-label="opens in a new tab" /></a>;
}

export function OverviewTab({ project: p, canAssignAccounts, index, openCards, onChanged }: { project: Project; canAssignAccounts?: boolean; index: IndexInfo | null; openCards: number; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const framework = frameworkLabel(p.framework);
  const palette = p.palette.filter((c) => isHex(c.color));
  const bench = useProjectApps(hasFramework(p.framework, "frappe") ? p.id : null);

  return (
    <div className="stack">
      <div className="split">
        <section className="panel" aria-labelledby="ov-repo">
          <header className="panel-header">
            <h2 id="ov-repo" className="section-title">Repository and setup</h2>
            <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}><Pencil size={14} aria-hidden /> Edit</button>
          </header>
          <div className="stack">
            {p.description && <MarkdownViewer value={p.description} rich title="Description" />}
            <dl className="facts">
              <dt>Reference</dt>
              <dd className="row"><span className="ref">#{p.ref}</span><CopyButton text={`#${p.ref}`} name="Copy reference" /></dd>
              {framework && <><dt>Built on</dt><dd>{framework}</dd></>}
              <dt>Repository</dt>
              <dd>{p.repoUrl ? <Out href={p.repoUrl} /> : <span className="muted">Not set</span>}</dd>
              {p.githubUrl && <><dt>GitHub</dt><dd><Out href={p.githubUrl} /></dd></>}
              {p.gitlabUrl && <><dt>GitLab</dt><dd><Out href={p.gitlabUrl} /></dd></>}
              {p.homepage && <><dt>Website</dt><dd><Out href={p.homepage} /></dd></>}
              {p.frappeApp && <><dt>Project app</dt><dd className="mono">{p.frappeApp}</dd></>}
              {p.rootPath && <><dt>Folder</dt><dd className="mono">{p.rootPath}</dd></>}
              {p.benchPath && <><dt>Bench</dt><dd className="mono">{p.benchPath}</dd></>}
            </dl>
            {p.setupGuide && (
              <div className="stack-sm">
                <h3 className="label">Setup steps</h3>
                <MarkdownViewer value={p.setupGuide} rich />
              </div>
            )}
          </div>
        </section>

        <div className="stack">
          <section className="panel" aria-labelledby="ov-numbers">
            <header className="panel-header"><h2 id="ov-numbers" className="section-title">Key numbers</h2></header>
            <div className="stack">
              <ul className="stats">
                <li className="stat"><span className="stat-value">{openCards}</span><span className="stat-label">open cards</span></li>
                {p.fileCount != null && <li className="stat"><span className="stat-value">{p.fileCount.toLocaleString("en-US")}</span><span className="stat-label">files</span></li>}
                {p.sizeBytes != null && <li className="stat"><span className="stat-value">{humanBytes(p.sizeBytes)}</span><span className="stat-label">of code</span></li>}
                {p.features.length > 0 && <li className="stat"><span className="stat-value">{p.features.length}</span><span className="stat-label">features</span></li>}
                {p.libraries.length > 0 && <li className="stat"><span className="stat-value">{p.libraries.length}</span><span className="stat-label">dependencies</span></li>}
              </ul>
              {index
                ? <p className="meta">Indexed <RelativeTime iso={index.at} /> by {index.deviceName ?? "a device"}.</p>
                : <p className="meta">No device has indexed this project yet. Run <code className="code">{"phd\u00a0index"}</code> in the project folder.</p>}
            </div>
          </section>

          <Languages key={p.repoUrl} project={p} compact />
          {p.techStack.length > 0 && (
            <section className="panel" aria-labelledby="ov-tech">
              <header className="panel-header"><h2 id="ov-tech" className="section-title">Tech stack</h2></header>
              <ul className="cluster">
                {p.techStack.map((t) => (
                  <li key={t.name}>{t.url ? <a className="tag" href={t.url} target="_blank" rel="noreferrer">{t.name}</a> : <span className="tag">{t.name}</span>}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      {(p.aiPhilosophy || p.uiPhilosophy || isHex(p.brandColor) || palette.length > 0) && (
        <section className="panel" aria-labelledby="ov-rules">
          {/* A project with colours but no written philosophy has nothing to say about how Claude works. */}
          <header className="panel-header"><h2 id="ov-rules" className="section-title">{p.aiPhilosophy || p.uiPhilosophy ? "How Claude works here" : "Colours"}</h2></header>
          <div className="stack">
            {p.aiPhilosophy && <MarkdownViewer value={p.aiPhilosophy} rich />}
            {p.uiPhilosophy && (
              <div className="stack-sm">
                <h3 className="label">Look and feel</h3>
                <MarkdownViewer value={p.uiPhilosophy} rich />
              </div>
            )}
            {(isHex(p.brandColor) || palette.length > 0) && (
              <ul className="cluster" aria-label="Colours">
                {/* The project's own colours: the user's data, so the one place a colour is inline. */}
                {isHex(p.brandColor) && <li className="row"><Swatch color={p.brandColor} /><span className="meta">Brand <span className="mono">{p.brandColor}</span></span></li>}
                {palette.map((c) => (
                  <li key={c.name + c.color} className="row"><Swatch color={c.color} /><span className="meta">{c.name || "Unnamed"} <span className="mono">{c.color}</span></span></li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {/*
        >>> A bench does not get the project-level panel: its connections belong to each APP and live
        under Code → Frappe. Two panels answering overlapping questions is how they end up disagreeing.
        >>> But a Frappe project whose computers reported no apps is one app alone, a service like any other (#card1579).
        And a bench that somebody connected as a whole shows it: Claude is told, so a person must see it and can end it.
      */}
      {bench.failed && !p.groupId && <LoadFailed what="The connected projects" {...bench.failed} />}
      {(p.groupId || bench.apps?.length === 0) && (
        <ConnectionsPanel project={{ id: p.id, name: p.name, groupId: p.groupId, groupRole: p.groupRole }} onUpdate={onChanged} />
      )}

      {/* Mounted only while open: each opening starts from what is stored now and what was typed and not saved. */}
      {editing && <ProjectForm project={p} canAssignAccounts={canAssignAccounts} open onClose={() => setEditing(false)} onSaved={onChanged} />}
    </div>
  );
}
