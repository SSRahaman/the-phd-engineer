"use client";
import { useState } from "react";
import { ClipboardCopy, Pencil, Plus, Trash2 } from "lucide-react";
import type { SopStep } from "@/lib/store/types";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { AppScopePicker, useBenchApps } from "../AppScope";
import { ConfirmButton } from "../ConfirmButton";
import { MarkdownEditor } from "../MarkdownEditor";
import { StandingRules } from "../StandingRules";
import { toast } from "../Toaster";
import { EmptyState } from "../ui/EmptyState";
import { LoadFailed } from "../ui/LoadFailed";
import { Spinner } from "../ui/Spinner";
import { useFetched } from "../ui/useFetched";

/*
  The SOP — the numbered steps Claude follows before it touches this project's code.

  >>> "Copy for Claude" hands over the whole briefing, not just the steps: the SOP, the connected
  projects' folders and the standing prompt. A person pasting it should not have to remember to
  also fetch the connections — the session that forgot is the one that breaks a connected app.

  >>> On a bench (Frappe) project an app can add steps of its own; the picker scopes every read and
  write. Claude follows the bench's steps in every app (lib/projectSop.ts), so they are shown with
  the app's, without buttons: a change there would reach every app.
*/

interface StepDraft { text: string; dirRef: string; skillRef: string }
const EMPTY: StepDraft = { text: "", dirRef: "", skillRef: "" };
const JSON_HEADERS = { "content-type": "application/json" };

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

export function SopTab({ projectId, defaultApp, rules }: { projectId: string; defaultApp?: string | null; rules: string[] }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const q = app ? `?app=${encodeURIComponent(app)}` : "";
  const { data: steps, failed, reload } = useFetched<SopStep[]>(`/api/projects/${projectId}/sop${q}`);
  const { data: shared, failed: sharedFailed, reload: reloadShared } = useFetched<SopStep[]>(app ? `/api/projects/${projectId}/sop` : null);
  const [draft, setDraft] = useState<StepDraft>(EMPTY);
  const [edit, setEdit] = useState<{ id: string; draft: StepDraft } | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(url: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    const res = await fetch(url, { method, headers: body ? JSON_HEADERS : undefined, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { toast("The step was not saved. Check the connection and try again.", "error"); return false; }
    reload();
    return true;
  }
  async function add() {
    if (!draft.text.trim()) return;
    const ok = await send(`/api/projects/${projectId}/sop`, "POST", { text: draft.text.trim(), dirRef: draft.dirRef.trim() || undefined, skillRef: draft.skillRef.trim() || undefined, app: app || undefined });
    if (ok) setDraft(EMPTY);
  }
  async function saveEdit() {
    if (!edit || !edit.draft.text.trim()) return;
    const ok = await send(`/api/sop/${edit.id}`, "PATCH", { text: edit.draft.text, dirRef: edit.draft.dirRef.trim() || null, skillRef: edit.draft.skillRef.trim() || null });
    if (ok) setEdit(null);
  }
  async function copyBriefing() {
    const r = await fetch(`/api/projects/${projectId}/briefing?format=md${app ? `&app=${encodeURIComponent(app)}` : ""}`).catch(() => null);
    if (!r?.ok) { toast("The briefing could not be built. Try again.", "error"); return; }
    try { await navigator.clipboard.writeText(await r.text()); toast("Copied the SOP, the connected folders and the standing prompt.", "success"); }
    catch { toast("The clipboard is not available in this browser.", "error"); }
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={(v) => { setApp(v); setEdit(null); }} noun="SOP" />
        {steps === undefined && <Spinner label="Loading the SOP" />}
        <button type="button" className="btn push-end" onClick={() => void copyBriefing()}><ClipboardCopy size={14} aria-hidden /> Copy for Claude</button>
      </div>

      <StandingRules rules={rules} />

      {sharedFailed && !failed && <LoadFailed what="The steps of the bench" line {...sharedFailed} />}
      {app && shared && shared.length > 0 && (
        <details>
          <summary className="link">Steps of the bench, followed in every app ({shared.length})</summary>
          <ol className="list card">
            {shared.map((s, i) => (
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
        <ol className="list card">
          {steps.map((s, i) => (
            <li key={s.id} className="row is-top">
              <span className="step-n" aria-hidden>{i + 1}</span>
              {edit?.id === s.id ? (
                <div className="row-main stack-sm">
                  <StepFields draft={edit.draft} onChange={(d) => setEdit({ id: s.id, draft: d })} projectId={projectId} />
                  <div className="cluster">
                    <button type="button" className="btn btn-primary" disabled={busy || !edit.draft.text.trim()} onClick={() => void saveEdit()}>Save step</button>
                    <button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  <StepText step={s} />
                  <span className="row-end is-inline step-actions">
                    <button type="button" className="icon-btn" aria-label={`Edit step ${i + 1}`} onClick={() => setEdit({ id: s.id, draft: { text: s.text, dirRef: s.dirRef ?? "", skillRef: s.skillRef ?? "" } })}><Pencil size={14} /></button>
                    <ConfirmButton className="icon-btn" aria-label={`Delete step ${i + 1}`} question="Delete this step?" confirmLabel="Delete" onConfirm={() => void send(`/api/sop/${s.id}`, "DELETE")}><Trash2 size={14} /></ConfirmButton>
                  </span>
                </>
              )}
            </li>
          ))}
        </ol>
      )}

      <section className="panel stack-sm" aria-labelledby="sop-add" data-empty={!(draft.text || draft.dirRef || draft.skillRef) || undefined}>
        <h2 id="sop-add" className="section-title">New step</h2>
        <StepFields draft={draft} onChange={setDraft} projectId={projectId} />
        <div><button type="button" className="btn btn-primary" disabled={busy || !draft.text.trim()} onClick={() => void add()}><Plus size={14} aria-hidden /> Add step</button></div>
      </section>
    </div>
  );
}
