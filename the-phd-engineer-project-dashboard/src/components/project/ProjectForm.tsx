"use client";
import { useState } from "react";
import { changedFields } from "@/lib/changedFields";
import { refused } from "@/lib/liveConnection";
import type { Project } from "@/lib/store/types";
import { failure, LIMIT_MS } from "../board/api";
import { MarkdownEditor } from "../MarkdownEditor";
import { BuiltOn } from "./BuiltOn";
import { AccountName, RepositoryAccount } from "../RepositoryAccount";
import { toast } from "../Toaster";
import { Drawer } from "../ui/Drawer";
import { Field } from "../ui/Field";
import { OtherText, Unsaved } from "../Unsaved";
import { useDraft } from "../useDraft";

/*
  Edit what a person decides about a project: its name, what it is built on, where its repository
  is, and how Claude should work in it.

  >>> WHY there is no folder field: the folder is on a device, and each device keeps the code
  somewhere else. A device ties its folder to the project with `phd link`; the page shows what it
  reported, read-only.

  >>> RULE: what is changed here stays in this browser until the server has it (docs/drafts.md, #card1372), field by
  field: each with what it was when the person began with it. Claude or another computer can change the other fields
  meanwhile, and the form shows that.
*/

/* The colour input needs a value before the user has chosen one; this is only its starting point. */
const UNSET_SWATCH = "#888888";
const isHex = (v: string) => /^#[0-9a-f]{6}$/i.test(v);

/** Every field, and how a sentence names it. */
const FIELDS = {
  name: "the name", description: "the description", framework: "what it is built on", repoUrl: "the repository", githubUrl: "the GitHub page", gitlabUrl: "the GitLab page",
  homepage: "the website", setupGuide: "the setup steps", aiPhilosophy: "how Claude should work here", uiPhilosophy: "the look and feel", brandColor: "the brand colour",
  forgeCredentialId: "the account",
} as const;
type Key = keyof typeof FIELDS;
type Form = Record<Key, string>;
const KEYS = Object.keys(FIELDS) as Key[];
const fieldsOf = (project: Project) => Object.fromEntries(KEYS.map((k) => [k, project[k] ?? ""])) as Form;
/** The fields a person changed: what each is now, and what it was when they began with it. */
interface Edits { value: Partial<Form>; was: Partial<Form> }
const differs = ({ value, was }: Edits) => KEYS.some((k) => value[k] !== was[k]);

export function ProjectForm({ project, canAssignAccounts, open, onClose, onSaved }: { project: Project; canAssignAccounts?: boolean; open: boolean; onClose: () => void; onSaved: () => void }) {
  // A save answers with the project. That one counts until the page has been read again.
  const [answered, setAnswered] = useState<Project | null>(null);
  const there = fieldsOf(answered && answered.updatedAt > project.updatedAt ? answered : project);
  const draft = useDraft<Edits>(`project/${project.id}/form`);
  const { value, was } = draft.now ?? { value: {}, was: {} };
  const form: Form = { ...there, ...value };
  // Somebody changed this field after the person began with it.
  const strayed = KEYS.filter((k) => value[k] !== undefined && was[k] !== there[k] && value[k] !== there[k]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Typed back to what it was is no edit, unless a save is on its way: the server has the other words by then. */
  function keep(next: Edits) { setError(""); draft.set(busy || differs(next) ? next : null); }
  const set = (k: Key) => (typed: string) => {
    const now = draft.read() ?? { value: {}, was: {} };
    keep({ value: { ...now.value, [k]: typed }, was: { ...now.was, [k]: now.was[k] ?? there[k] } });
  };

  async function save() {
    if (!form.name.trim()) { setError("A project needs a name."); return; }
    if (form.brandColor && !/^#[0-9a-f]{3,8}$/i.test(form.brandColor.trim())) { setError("The brand colour must be a hex value such as #2f5bd3."); return; }
    const sent = draft.read();
    // An empty string clears a field on the server; the name is never cleared.
    const body = sent ? changedFields(sent.was as Form, sent.value as Form) : {};
    if (!Object.keys(body).length) { draft.set(null); onClose(); return; }
    setBusy(true); setError("");
    const res = await fetch(`/api/projects/${project.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, was: sent!.was }), signal: AbortSignal.timeout(LIMIT_MS) }).catch(() => null);
    if (res?.status === 401) refused();
    const answer = (await res?.json().catch(() => null)) as (Project & { error?: string; code?: string }) | null;
    setBusy(false);
    if (!res?.ok) {
      const left = draft.read();
      if (left) keep(left);                             // typed back while it was on its way: nothing to save
      draft.wait();
      if (answer?.code === "changed") onSaved();        // reads the page again, so the form can show the other text
      const status = res?.status ?? 0, plain = failure("The project was not saved.", { ok: false, status, data: null, error: null });
      // The server's words for a sign-in that ended or a deleted project are for programs. Its 403 has a reason a person needs: only an admin may move a repository with an account.
      setError(status === 401 || status === 404 ? plain
        : status === 409 && answer?.code !== "changed" ? "Another project already has that name. Choose a different one."
          : answer?.error || plain);
      return;
    }
    setAnswered(answer);
    // Typed on while it was saved: that goes on from what the server has now.
    const left = !draft.saved(sent, ({ value, was }) => {
      const next = { value, was: { ...was, ...Object.fromEntries(Object.keys(body).map((k) => [k, answer?.[k as Key] ?? ""])) } };
      return differs(next) ? next : null;
    });
    toast("Project saved.", "success");
    onSaved();
    if (left) draft.wait(); else onClose();
  }

  const text = (k: Key) => (
    <input className="input" value={form[k]} autoComplete="off" onChange={(e) => set(k)(e.target.value)} />
  );
  const url = (k: Key, placeholder: string) => (
    <input className="input" value={form[k]} placeholder={placeholder} autoComplete="off" inputMode="url" autoCapitalize="none" onChange={(e) => set(k)(e.target.value)} />
  );
  const area = (k: Key, rows: number, placeholder?: string) => (
    <MarkdownEditor rows={rows} value={form[k]} placeholder={placeholder} onChange={set(k)} projectId={project.id} />
  );

  return (
    <Drawer open={open} onClose={() => { if (!busy) onClose(); }} title="Edit project"
      footer={<>
        <button type="submit" form="project-form" className="btn btn-primary" disabled={busy || strayed.length > 0}>{busy ? "Saving" : "Save"}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => { draft.set(null); onClose(); }}>{draft.waiting ? "Discard" : "Cancel"}</button>
        <Unsaved waiting={draft.waiting} kept={draft.kept} />
        {error && <p className="error-text" role="alert">{error}</p>}
      </>}>
      <form id="project-form" className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {strayed.map((k) => (
          <OtherText key={k} what={FIELDS[k]} onKeep={() => keep({ value, was: { ...was, [k]: there[k] } })}
            onUse={() => keep({ value: { ...value, [k]: there[k] }, was: { ...was, [k]: there[k] } })}>
            {k === "forgeCredentialId" ? <AccountName id={there[k]} /> : <p className="pre">{there[k] || "It is empty now."}</p>}
          </OtherText>
        ))}
        <Field label="Name">{text("name")}</Field>
        {/* >>> WHY no field of one line: Claude writes several, and with the first letter typed there the browser made one of them (#card1796). */}
        <Field label="Description" hint="Markdown. What this project is.">{area("description", 3, "A checkout service for the online store")}</Field>
        <BuiltOn value={form.framework} onChange={set("framework")} />
        <Field label="Repository" hint="Pull requests are opened here. A folder opened in Claude Code is matched to this project by its git remote.">
          {url("repoUrl", "https://github.com/you/checkout")}
        </Field>
        {canAssignAccounts && <RepositoryAccount repo={form.repoUrl} value={form.forgeCredentialId} onChange={set("forgeCredentialId")} />}
        <Field label="GitHub page">{url("githubUrl", "https://github.com/you/checkout")}</Field>
        <Field label="GitLab page">{url("gitlabUrl", "https://gitlab.com/you/checkout")}</Field>
        <Field label="Website">{url("homepage", "https://example.com")}</Field>
        <Field label="Setup steps" hint="Markdown.">{area("setupGuide", 4)}</Field>
        <Field label="How Claude should work here" hint="Markdown. Claude reads this before it starts.">{area("aiPhilosophy", 4)}</Field>
        <Field label="Look and feel" hint="Markdown. The design direction for this project's own UI.">{area("uiPhilosophy", 3)}</Field>
        <div className="field">
          <span className="label" id="brand-colour-label">Brand colour</span>
          <span className="row">
            <input type="color" className="color-input" aria-label="Pick the brand colour" value={isHex(form.brandColor) ? form.brandColor : UNSET_SWATCH}
              onChange={(e) => set("brandColor")(e.target.value)} />
            <input className="input w-short" aria-labelledby="brand-colour-label" placeholder="Not set" value={form.brandColor} autoComplete="off"
              onChange={(e) => set("brandColor")(e.target.value)} />
          </span>
        </div>
      </form>
    </Drawer>
  );
}
