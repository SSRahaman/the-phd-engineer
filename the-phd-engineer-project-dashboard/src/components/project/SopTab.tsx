"use client";
import { useEffect, useRef, useState } from "react";
import { ClipboardCopy, Pencil, Plus, Trash2 } from "lucide-react";
import { clearDrafts } from "@/lib/drafts";
import { refused } from "@/lib/liveConnection";
import { standingRules, type RuledProject } from "@/lib/standingRules";
import type { SopStep } from "@/lib/store/types";
import { onceFree, useLive } from "@/lib/useLive";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { AppScopePicker, useBenchApps } from "../AppScope";
import { ConfirmButton } from "../ConfirmButton";
import { MarkdownEditor } from "../MarkdownEditor";
import { StandingRules } from "../StandingRules";
import { toast } from "../Toaster";
import { OtherText, Unsaved } from "../Unsaved";
import { failure, send as request, type Reply } from "../board/api";
import { addWords, useDraft, useDraftOwner, useEdit } from "../useDraft";
import { EmptyState } from "../ui/EmptyState";
import { LoadFailed } from "../ui/LoadFailed";
import { Spinner } from "../ui/Spinner";
import { useFetched } from "../ui/useFetched";
import { useFocusBack } from "../ui/useFocusBack";

/*
  The SOP — the numbered steps Claude follows before it touches this project's code.

  >>> "Copy for Claude" hands over the whole briefing, not just the steps: the SOP, the connected
  projects' folders and the standing prompt. A person pasting it should not have to remember to
  also fetch the connections — the session that forgot is the one that breaks a connected app.

  >>> On a bench (Frappe) project an app can add steps of its own; the picker scopes every read and
  write. Claude follows the bench's steps in every app (lib/projectSop.ts), so they are shown with
  the app's, without buttons: a change there would reach every app. In a project that is one app the
  list has all steps already, and each can be changed (lib/appScope.ts).

  >>> RULE: a new step and an edit stay in this browser until the server has them (docs/drafts.md, #card1372).
*/

interface StepDraft { text: string; dirRef: string; skillRef: string }
const EMPTY: StepDraft = { text: "", dirRef: "", skillRef: "" };
const draftOf = (s: SopStep): StepDraft => ({ text: s.text, dirRef: s.dirRef ?? "", skillRef: s.skillRef ?? "" });

function StepFields({ draft, onChange, projectId }: { draft: StepDraft; onChange: (d: StepDraft) => void; projectId: string }) {
  return (
    <>
      <MarkdownEditor value={draft.text} onChange={(text) => onChange({ ...draft, text })} rows={6} placeholder="What to do in this step" projectId={projectId} />
      <div className="field-grid form-narrow">
        <input className="input" aria-label="Folder this step is about" placeholder="Folder, such as src/lib/store" value={draft.dirRef} onChange={(e) => onChange({ ...draft, dirRef: e.target.value })} />
        <input className="input" aria-label="Skill this step needs" placeholder="Skill, such as the-phd-engineer" value={draft.skillRef} onChange={(e) => onChange({ ...draft, skillRef: e.target.value })} />
      </div>
    </>
  );
}

function StepText({ step }: { step: SopStep }) {
  return (
    <div className="row-main">
      {/* A long step scrolls inside itself, so one pasted prompt cannot push the others off the page. */}
      <MarkdownViewer value={step.text} rich className="scroll-box" />
      {(step.dirRef || step.skillRef) && (
        <span className="row-meta">
          {step.dirRef && <span className="mono">{step.dirRef}</span>}
          {step.skillRef && <span>Skill {step.skillRef}</span>}
        </span>
      )}
    </div>
  );
}

export function SopTab({ projectId, project }: { projectId: string; project: RuledProject }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(project.frappeApp ?? "");
  const q = app ? `?app=${encodeURIComponent(app)}` : "";
  const { data: steps, failed, reload, setData } = useFetched<SopStep[]>(`/api/projects/${projectId}/sop${q}`);
  const { data: shared, failed: sharedFailed, reload: reloadShared } = useFetched<SopStep[]>(app ? `/api/projects/${projectId}/sop` : null);
  const words = useDraft<StepDraft>(`project/${projectId}/sop${q}`);
  const others = steps === undefined ? [] : (shared ?? []).filter((s) => !steps?.some((own) => own.id === s.id));
  const form = useRef<HTMLElement>(null);
  const owner = useDraftOwner();
  const [busy, setBusy] = useState(false);

  // What Claude changed meanwhile, as in Memory (#card1721).
  // >>> RULE: not while a step is being edited. One that Claude has deleted would go away with the words in it.
  const list = useRef<HTMLOListElement>(null);
  const [owed, setOwed] = useState(false);
  useLive({ areas: ["sop"], projectId }, () => setOwed(true));
  useEffect(() => (owed ? onceFree(() => { setOwed(false); reload(); reloadShared(); }, () => !!list.current?.querySelector("[data-editing]")) : undefined), [owed, reload, reloadShared]);

  async function send(method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<Reply<SopStep>> {
    setBusy(true);
    const reply = await request<SopStep>(method, url, body);
    setBusy(false);
    if (!reply.ok) toast(failure(method === "DELETE" ? "The step was not deleted." : "The step was not saved.", reply), "error");
    // An edit answers with the step. The list has it at once: what is typed on goes on from it (../useDraft.ts).
    const { data } = reply;
    if (data && method === "PATCH") setData((all) => (all ?? []).map((s) => (s.id === data.id ? data : s)));
    // Also after a 409: the person compares the text that is there now.
    if (reply.ok || reply.status === 409) reload();
    return reply;
  }
  const add = () => addWords(words, form.current,
    async ({ text, dirRef, skillRef }) => (await send("POST", `/api/projects/${projectId}/sop`, { text: text.trim(), dirRef: dirRef.trim() || undefined, skillRef: skillRef.trim() || undefined, app: app || undefined })).ok,
    // The folder and the skill of the last step are not those of the next one.
    (since, sent) => ({ ...since, dirRef: since.dirRef === sent.dirRef ? "" : since.dirRef, skillRef: since.skillRef === sent.skillRef ? "" : since.skillRef }));
  async function remove(step: SopStep) {
    if ((await send("DELETE", `/api/sop/${step.id}`)).ok) clearDrafts(owner, `step/${step.id}`);
  }
  async function copyBriefing() {
    const r = await fetch(`/api/projects/${projectId}/briefing?format=md${app ? `&app=${encodeURIComponent(app)}` : ""}`).catch(() => null);
    if (r?.status === 401) refused();
    if (!r?.ok) { toast(failure("The briefing could not be built.", { ok: false, status: r?.status ?? 0, data: null, error: null }), "error"); return; }
    try { await navigator.clipboard.writeText(await r.text()); toast("Copied the SOP, the connected folders and the standing prompt.", "success"); }
    catch { toast("The clipboard is not available in this browser.", "error"); }
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={setApp} noun="SOP" />
        {steps === undefined && <Spinner label="Loading the SOP" />}
        <button type="button" className="btn push-end" onClick={() => void copyBriefing()}><ClipboardCopy size={14} aria-hidden /> Copy for Claude</button>
      </div>

      <StandingRules rules={standingRules(project, app)} />

      {sharedFailed && !failed && <LoadFailed what="The steps of the bench" line {...sharedFailed} />}
      {app && others.length > 0 && (
        <details>
          <summary className="link">Steps of the bench, followed in every app ({others.length})</summary>
          <ol className="list card">
            {others.map((s, i) => (
              <li key={s.id} className="row is-top">
                <span className="step-n" aria-hidden>{i + 1}</span>
                <StepText step={s} />
              </li>
            ))}
          </ol>
        </details>
      )}

      {failed && <LoadFailed what="The SOP" {...failed} onRetry={() => { reload(); if (sharedFailed) reloadShared(); }} />}
      {steps && steps.length === 0 && (
        <div className="panel">
          {app && shared?.length !== 0
            ? <EmptyState title="No extra steps for this app." body="Claude follows the steps of the bench here. Add a step below only if this app needs something more." />
            : <EmptyState title="No steps yet." body="Add the first thing Claude should do before it changes this code." />}
        </div>
      )}
      {steps && steps.length > 0 && (
        <ol ref={list} className="list card">
          {steps.map((s, i) => <Step key={s.id} step={s} n={i + 1} projectId={projectId} busy={busy} send={send} onDelete={() => void remove(s)} />)}
        </ol>
      )}

      <section ref={form} className="panel stack-sm" aria-labelledby="sop-add" data-empty={!words.now || undefined}>
        <h2 id="sop-add" className="section-title">New step</h2>
        <StepFields key={app} draft={words.now ?? EMPTY} onChange={(d) => words.set(d.text || d.dirRef || d.skillRef ? d : null)} projectId={projectId} />
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={busy || !words.now?.text.trim()} onClick={() => void add()}><Plus size={14} aria-hidden /> Add step</button>
          <Unsaved waiting={words.waiting} kept={words.kept} onDiscard={() => words.set(null)} />
        </div>
      </section>
    </div>
  );
}

/** One step, and its editor. */
function Step({ step, n, projectId, busy, send, onDelete }: {
  step: SopStep; n: number; projectId: string; busy: boolean;
  send: (method: "PATCH", url: string, body: unknown) => Promise<Reply<SopStep>>;
  onDelete: () => void;
}) {
  const edit = useEdit<StepDraft>(`step/${step.id}`, draftOf(step));
  const [open, setOpen] = useState(false);
  const [row, editButton, closing] = useFocusBack<HTMLLIElement>();

  function close() { closing(); edit.discard(); setOpen(false); }
  async function save() {
    const sent = edit.read();
    if (!sent) { close(); return; }
    const { value, was } = sent;
    const { data } = await send("PATCH", `/api/sop/${step.id}`, { text: value.text, textWas: was.text, dirRef: value.dirRef.trim() || null, skillRef: value.skillRef.trim() || null });
    if (data && edit.saved(sent, draftOf(data))) { closing(); setOpen(false); } else edit.wait();
  }

  return (
    <li ref={row} className="row is-top">
      <span className="step-n" aria-hidden>{n}</span>
      {open || edit.now ? (                     // unsaved words open the editor by themselves
        <div className="row-main" data-editing><div className="stack-sm">
          {edit.changed && <OtherText what="the step" onKeep={edit.keep} onUse={close}><StepText step={step} /></OtherText>}
          <StepFields draft={edit.value} onChange={(d) => { setOpen(true); edit.type(d); }} projectId={projectId} />
          <div className="cluster">
            <button type="button" className="btn btn-primary" disabled={busy || edit.changed || !edit.value.text.trim()} onClick={() => void save()}>Save step</button>
            <button type="button" className="btn" onClick={close}>{edit.waiting ? "Discard" : "Cancel"}</button>
            {!edit.changed && <Unsaved waiting={edit.waiting} kept={edit.kept} />}
          </div>
        </div></div>
      ) : (
        <>
          <StepText step={step} />
          <span className="row-end is-inline step-actions">
            <button ref={editButton} type="button" className="icon-btn" aria-label={`Edit step ${n}`} onClick={() => setOpen(true)}><Pencil size={14} /></button>
            <ConfirmButton className="icon-btn" aria-label={`Delete step ${n}`} question="Delete this step?" confirmLabel="Delete" onConfirm={onDelete}><Trash2 size={14} /></ConfirmButton>
          </span>
        </>
      )}
    </li>
  );
}
