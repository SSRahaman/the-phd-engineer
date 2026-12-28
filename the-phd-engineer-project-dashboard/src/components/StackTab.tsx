"use client";
import { useMemo, useState } from "react";
import { ExternalLink, Pencil } from "lucide-react";
import { getBundledCheatsheet } from "@/lib/cheatsheets";
import { MarkdownEditor } from "./MarkdownEditor";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { recommendSkills } from "@/lib/stackSkills";
import { toast } from "./Toaster";
import { OtherText, Unsaved } from "./Unsaved";
import { failure, send } from "./board/api";
import { NoIndex } from "./project/NoIndex";
import { Badge } from "./ui/Badge";
import { LoadFailed } from "./ui/LoadFailed";
import { RelativeTime } from "./ui/RelativeTime";
import { useFetched } from "./ui/useFetched";
import { useFocusBack } from "./ui/useFocusBack";
import { useEdit } from "./useDraft";

/*
  Stack — every dependency the index found, with its version and a cheatsheet.

  >>> A cheatsheet written here overrides the bundled one for this project. It is tied to the
  version it was written for, because the advice that was right for v3 is often wrong for v4.
  >>> RULE: no editor before the project's own cheatsheets are here. It would open with the bundled text, and
  saving that would replace the stored one.
*/

interface Library { name: string; version: string; kind: string; url: string | null; source: string; dev: boolean }
interface Cheatsheet { id: string; library: string; content: string; version: string | null; updatedAt: string }
interface Tech { name: string; kind: string }

export function StackTab({ projectId, libraries, tech = [] }: { projectId: string; libraries: Library[]; tech?: Tech[] }) {
  const skills = useMemo(() => recommendSkills([...tech.map((t) => t.name), ...libraries.map((l) => l.name)]), [tech, libraries]);
  const { data: custom, failed, reload, setData } = useFetched<Cheatsheet[]>(`/api/projects/${projectId}/cheatsheets`);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const shown = libraries.filter((l) => !q || l.name.toLowerCase().includes(q));
  const groups: [string, Library[]][] = [
    ["Frameworks", shown.filter((l) => l.kind === "framework")],
    ["Libraries", shown.filter((l) => l.kind === "library" && !l.dev)],
    ["Tools", shown.filter((l) => l.kind === "tool" || (l.dev && l.kind !== "framework"))],
  ];

  return (
    <div className="stack">
      {skills.length > 0 && (
        <section className="panel" aria-labelledby="stack-skills">
          <header className="panel-header"><h2 id="stack-skills" className="section-title">Skills for this stack</h2></header>
          <ul className="list">
            {skills.map((s) => (
              <li key={s.skill} className="row">
                <span className="row-main">
                  <span className="row-title">{s.label}</span>
                  <span className="row-meta"><span className="mono">/{s.skill}</span><span>{s.purpose}</span></span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {libraries.length === 0 ? <NoIndex title="No dependencies have been reported yet." /> : (
        <>
          <div className="toolbar">
            <input className="input w-search" type="search" aria-label="Filter dependencies" placeholder="Filter dependencies" value={query} onChange={(e) => setQuery(e.target.value)} />
            <span className="meta">{shown.length} of {libraries.length}</span>
          </div>
          {failed && <LoadFailed what="The cheatsheets of this project" line {...failed} />}
          {groups.map(([label, libs]) => libs.length === 0 ? null : (
            <section key={label} className="stack-sm" aria-label={label}>
              <h2 className="section-title">{label} <span className="count">{libs.length}</span></h2>
              <ul className="list card">
                {libs.map((l) => {
                  const mine = custom?.find((c) => c.library === l.name) ?? null;
                  const isOpen = open === l.name;
                  return (
                    <li key={l.name + l.source}>
                      <div className="row">
                        <span className="row-main">
                          <span className="row-title">{l.name}</span>
                          <span className="row-meta">
                            <span className="mono">{l.version}</span>
                            <span className="mono">{l.source}</span>
                            {mine && <Badge tone="accent">Own cheatsheet</Badge>}
                          </span>
                        </span>
                        <span className="row-end is-inline">
                          {l.url && <a className="icon-btn" href={l.url} target="_blank" rel="noreferrer" aria-label={`${l.name} in its registry, opens in a new tab`}><ExternalLink size={14} /></a>}
                          <button type="button" className="btn btn-sm" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : l.name)}>Cheatsheet</button>
                        </span>
                      </div>
                      {isOpen && (
                        <Sheet projectId={projectId} lib={l} mine={mine} known={!!custom} onStale={reload}
                          onSaved={(sheet) => setData((all) => [...(all ?? []).filter((c) => c.library !== sheet.library), sheet])} />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

/** The cheatsheet of one dependency, and its editor. What is typed stays in this browser until the server has it (docs/drafts.md). */
function Sheet({ projectId, lib, mine, known, onSaved, onStale }: {
  projectId: string; lib: Library; mine: Cheatsheet | null;
  /** The project's own cheatsheets are loaded, so `mine` is what the server has. */
  known: boolean;
  onSaved: (sheet: Cheatsheet) => void; onStale: () => void;
}) {
  const bundled = getBundledCheatsheet(lib.name), stored = mine?.content ?? "";
  const start = stored || bundled || `## ${lib.name} ${lib.version}\n- `;
  const edit = useEdit(`project/${projectId}/cheatsheet/${lib.name}`, stored, known);
  // The editor is open with this text: the one shown before, or one the person has emptied. Neither is an edit yet.
  const [open, setOpen] = useState<{ text: string; of: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const text = edit.now?.value ?? (open?.of === stored ? open.text : start);
  const [editor, editButton, closing] = useFocusBack<HTMLDivElement>();

  async function save() {
    const sent = edit.read();
    if (!sent) { close(); return; }
    setBusy(true);
    const reply = await send<Cheatsheet>("POST", `/api/projects/${projectId}/cheatsheets`, { library: lib.name, content: sent.value, version: lib.version, was: sent.was });
    setBusy(false);
    if (reply.data) {
      onSaved(reply.data);
      if (edit.saved(sent, reply.data.content)) { closing(); setOpen(null); } else edit.wait();
      return;
    }
    edit.wait();
    if (reply.status === 409) onStale();
    toast(failure("The cheatsheet was not saved.", reply), "error");
  }
  function close() { closing(); edit.discard(); setOpen(null); }

  if (!open && !edit.now) {
    return (
      <div className="row-detail stack-sm">
        {stored || bundled ? <MarkdownViewer value={start} /> : <p className="muted">No cheatsheet for this dependency.</p>}
        <div className="cluster">
          <button ref={editButton} type="button" className="btn btn-sm" onClick={() => setOpen({ text: start, of: stored })}><Pencil size={13} aria-hidden /> {mine ? "Edit" : "Write your own"}</button>
          {mine && <span className="meta">Updated <RelativeTime iso={mine.updatedAt} />{mine.version ? `, written for ${mine.version}` : ""}</span>}
          {!mine && bundled && <span className="meta">Bundled cheatsheet</span>}
        </div>
      </div>
    );
  }
  return (
    <div ref={editor} className="row-detail stack-sm">
      {edit.changed && <OtherText what="the cheatsheet" onKeep={edit.keep} onUse={close}><MarkdownViewer value={start} /></OtherText>}
      <MarkdownEditor rows={12} placeholder={`Cheatsheet for ${lib.name}`} value={text} onChange={(typed) => { setOpen({ text: typed, of: stored }); edit.type(typed === start ? stored : typed); }} />
      <div className="cluster">
        <button type="button" className="btn btn-primary" disabled={busy || edit.changed || !text.trim()} onClick={() => void save()}>Save cheatsheet</button>
        <button type="button" className="btn" onClick={close}>{edit.waiting ? "Discard" : "Cancel"}</button>
        {!edit.changed && <Unsaved waiting={edit.waiting} kept={edit.kept} />}
      </div>
    </div>
  );
}
