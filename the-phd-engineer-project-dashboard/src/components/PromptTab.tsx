"use client";
import { standingRules, withStandingRules } from "@/lib/standingRules";
import { useEffect, useState } from "react";
import { Pencil, RotateCcw } from "lucide-react";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { clearDrafts } from "@/lib/drafts";
import { skillsToLoad, withSkillUpdate, type PromptSkills } from "@/lib/skills/refs";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { ConfirmButton } from "./ConfirmButton";
import { MarkdownEditor } from "./MarkdownEditor";
import { StandingRules } from "./StandingRules";
import { UsedSkillsPanel } from "./UsedSkillsPanel";
import { toast } from "./Toaster";
import { failure, send } from "./board/api";
import { Badge } from "./ui/Badge";
import { CopyButton } from "./ui/CopyButton";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { OtherText, Unsaved } from "./Unsaved";
import { useDraftOwner, useEdit } from "./useDraft";
import { usePromptDraft } from "./usePromptDraft";
import { useFetched } from "./ui/useFetched";
import { useFocusBack } from "./ui/useFocusBack";

/*
  The standing prompt, in the three parts a hand-off needs: what to know before starting, the
  request itself, and what "done" means here.

  >>> Parts 1 and 3 are written from the project's stack, philosophies and SOP when the project is
  created, and stay editable. A saved part replaces the generated one verbatim; saving it empty
  returns to the generated one.

  >>> CONNECTED PROJECTS is its own read-only part because it is DERIVED: the server composes it
  from the connections on every read. Baked into an edited part 1 it would freeze on the day of
  the edit, and a stale path reads exactly like a current one. It travels with every copy.

  >>> A bench (Frappe) project keeps one prompt per app; the picker scopes read, save and reset.

  >>> Every part a person writes takes "//" to name a skill from the App global skills
  (`skillPicker`). What it inserts, `skill:<name>`, is plain markdown; every copy and the composed
  work prompt list the skills named, so Claude loads them (lib/skills/refs.ts). The same list holds
  the skills used in the project (UsedSkillsPanel) and those that fit its stack.

  >>> RULE: words that are not saved yet stay in this browser (docs/drafts.md). The request goes to the
  dashboard by itself; part 1 or 3 keeps a person's edit until they save it or throw it away (#card1372).
*/

interface TemplateState {
  before: string; after: string; connected: string; skills: PromptSkills; generated: boolean;
  /** What is stored for the part; "" while it is the generated text (lib/promptTemplate.ts). A server of an earlier release does not say. */
  beforeSaved?: string; afterSaved?: string;
  /** The code path of the scoped app, resolved by the server. The header uses this, never rootPath. */
  path: string | null;
  project: { ref: string; name: string; rootPath: string | null; framework: string | null; frappeApp: string | null };
}
type Part = "before" | "after";

export function PromptTab({ projectId, defaultApp }: { projectId: string; defaultApp?: string | null }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const owner = useDraftOwner();
  return <PromptScope key={JSON.stringify([projectId, app, owner])} projectId={projectId} app={app} owner={owner}
    picker={<AppScopePicker apps={apps} value={app} onChange={setApp} noun="prompt" />} />;
}

function PromptScope({ projectId, app, owner, picker }: { projectId: string; app: string; owner: string; picker: React.ReactNode }) {
  const query = app ? `?app=${encodeURIComponent(app)}` : "";
  const url = `/api/projects/${projectId}/template${query}`;
  const { data: t, failed, reload, setData } = useFetched<TemplateState>(url);
  const { view, setRequest, resolve, retry } = usePromptDraft(`/api/projects/${projectId}/template/draft${query}`, owner);
  const request = view?.text ?? "";
  const [busy, setBusy] = useState(false);

  // >>> The connected part is composed on the server at read time, but this tab holds one answer.
  // Reading again whenever the page is looked at keeps it in step with a connection made elsewhere.
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") reload(); };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => { window.removeEventListener("focus", again); document.removeEventListener("visibilitychange", again); };
  }, [reload]);

  async function reset() {
    setBusy(true);
    const reply = await send("DELETE", url);
    setBusy(false);
    if (!reply.ok) { toast(failure("The prompt was not reset.", reply), "error"); return; }
    // Of this app only. The words for another app of the bench stay.
    for (const which of ["before", "after"] as const) clearDrafts(owner, partName(projectId, which, app));
    reload();
  }

  if (t === undefined || !view) return <Spinner label="Loading the prompt" />;
  if (t === null) return failed && <LoadFailed what="The prompt" {...failed} />;

  const conn = t.connected ? `\n${t.connected}\n` : "";
  const path = t.path ?? t.project.rootPath;
  // One list of skills for Claude to load: named in the prompt (`skill:<name>`, inserted with //), used here, or fitting the stack.
  const text = `${t.before}\n${request}\n${t.after}`, load = skillsToLoad(text, t.skills);
  const done = withSkillUpdate(withStandingRules(t.after, t.project, app), load);
  const whole = `# ${t.project.name} - standing prompt\n${path ? `# Path: ${path}\n` : ""}\n${t.before}\n${load ? `\n${load}\n` : ""}\n_____\n## 2. Request\n\n${request.trim() || "_(describe the request, or paste a card)_"}\n\n_____\n${done}\n${conn}`;

  const part = { t, projectId, app, reload, onSaved: (answer: Partial<TemplateState>) => { setData({ ...t, ...answer }); reload(); } };

  return (
    <div className="stack">
      {failed && <LoadFailed what="The prompt" {...failed} />}
      <div className="toolbar">
        {picker}
        {t.generated ? <Badge tone="neutral">Generated</Badge> : <Badge tone="accent">Edited</Badge>}
        <span className="cluster push-end">
          <ConfirmButton className="btn btn-sm" disabled={busy} question="Replace parts 1 and 3 with the generated text? Your edits are lost." confirmLabel="Reset" onConfirm={() => void reset()}>
            <RotateCcw size={13} aria-hidden /> Reset to generated
          </ConfirmButton>
          <CopyButton text={whole} label="Copy whole prompt" />
        </span>
      </div>

      <PromptPart {...part} which="before" title="1. Before work starts" copyText={t.before} />

      <section className="panel" aria-labelledby="prompt-connected">
        <header className="panel-header">
          <h2 id="prompt-connected" className="section-title">Connected projects</h2>
          {t.connected && <CopyButton text={t.connected} label="Copy" />}
        </header>
        {t.connected
          ? <MarkdownViewer value={t.connected} />
          : <p className="muted">Nothing is connected{app ? ` to ${app}` : ""}. Connections are made under {app ? "Code, Frappe" : "Overview"}.</p>}
      </section>

      <UsedSkillsPanel projectId={projectId} text={text} known={t.skills} onChange={reload} />

      <section className="panel" aria-labelledby="prompt-request" data-empty={!request || undefined}>
        <header className="panel-header">
          <h2 id="prompt-request" className="section-title">2. Request</h2>
          <span className="cluster">
            <span className="meta" role="status">{view.status}</span>
            {view.retry && <button type="button" className="btn btn-sm" onClick={retry}>Retry</button>}
            {request.trim() && <CopyButton text={request} label="Copy" />}
          </span>
        </header>
        {view.conflict && <div className="notice stack-sm">
          <details><summary>View dashboard draft</summary><pre className="pre">{view.conflict.text || "(empty)"}</pre></details>
          <div className="cluster">
            <button type="button" className="btn btn-sm" onClick={() => resolve(true)}>Keep my draft</button>
            <button type="button" className="btn btn-sm" onClick={() => resolve(false)}>Use dashboard draft</button>
          </div>
        </div>}
        <MarkdownEditor value={request} onChange={setRequest} rows={8} placeholder="Describe the requirement, question or fix." projectId={projectId} skillPicker />
      </section>

      <StandingRules rules={standingRules(t.project, app).filter((rule) => !t.after.includes(rule))} />
      <PromptPart {...part} which="after" title="3. When work is done" copyText={`${done}\n${conn}`} />
    </div>
  );
}

/** The name the unsaved words of a part are kept under. */
const partName = (projectId: string, which: Part, app: string) => `project/${projectId}/prompt/${which}${app && `?${app}`}`;

/** Part 1 or 3: read, or edited. */
function PromptPart({ which, title, copyText, t, projectId, app, reload, onSaved }: {
  which: Part; title: string; copyText: string; t: TemplateState; projectId: string; app: string;
  reload: () => void; onSaved: (answer: TemplateState) => void;
}) {
  const shown = t[which], known = t[`${which}Saved`], stored = known ?? "";
  // Not known: nobody is asked about a change that nobody made. The save goes through, as it did in that release.
  const edit = useEdit(partName(projectId, which, app), stored, known !== undefined);
  // The editor is open, with this text: the one shown before, or a generated text the person has emptied. Neither is
  // an edit. When somebody saves another text (`of` is not the stored one any more), that one is shown.
  const [open, setOpen] = useState<{ text: string; of: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const editing = !!open || !!edit.now;                    // unsaved words open the editor by themselves
  const [part, editButton, closing] = useFocusBack();

  function close() { closing(); edit.discard(); setOpen(null); }
  async function save() {
    const sent = edit.read();
    if (!sent) { close(); return; }
    setBusy(true);
    const reply = await send<TemplateState>("PUT", `/api/projects/${projectId}/template`, { [which]: sent.value, [`${which}Was`]: sent.was, app: app || undefined });
    setBusy(false);
    if (!reply.data) {
      edit.wait();
      toast(reply.status === 409 ? "Someone changed this part after you began." : failure("That part was not saved.", reply), "error");
      if (reply.status === 409) reload();
      return;
    }
    const answer = reply.data;
    if (edit.saved(sent, answer[`${which}Saved`] ?? sent.value)) { closing(); setOpen(null); } else edit.wait();
    onSaved(answer);
  }

  return (
    <section ref={part} className="panel" aria-label={title}>
      <header className="panel-header">
        <h2 className="section-title">{title}</h2>
        {editing ? (
          <span className="cluster">
            {!edit.changed && <Unsaved waiting={edit.waiting} kept={edit.kept} />}
            <button type="button" className="btn btn-sm btn-primary" disabled={busy || edit.changed} onClick={() => void save()}>Save</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={close}>{edit.waiting ? "Discard" : "Cancel"}</button>
          </span>
        ) : (
          <span className="cluster">
            <button ref={editButton} type="button" className="btn btn-sm" onClick={() => setOpen({ text: shown, of: stored })}><Pencil size={13} aria-hidden /> Edit</button>
            <CopyButton text={copyText} label="Copy" />
          </span>
        )}
      </header>
      {edit.changed && <OtherText what="this part" onKeep={edit.keep} onUse={close}><MarkdownViewer value={shown} /></OtherText>}
      {editing
        ? <MarkdownEditor value={edit.now?.value ?? (open?.of === stored ? open.text : shown)} onChange={(text) => { setOpen({ text, of: stored }); edit.type(text === shown ? stored : text); }} rows={16} placeholder="Markdown. Saving it empty returns to the generated text." projectId={projectId} skillPicker />
        : <MarkdownViewer value={shown} />}
    </section>
  );
}
