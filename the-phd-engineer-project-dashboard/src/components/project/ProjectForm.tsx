"use client";
import { useState } from "react";
import { changedFields } from "@/lib/changedFields";
import type { Project } from "@/lib/store/types";
import { MarkdownEditor } from "../MarkdownEditor";
import { BuiltOn } from "./BuiltOn";
import { RepositoryAccount } from "../RepositoryAccount";
import { toast } from "../Toaster";
import { Drawer } from "../ui/Drawer";
import { Field } from "../ui/Field";

/*
  Edit what a person decides about a project: its name, what it is built on, where its repository
  is, and how Claude should work in it.

  >>> WHY there is no folder field: the folder is on a device, and each device keeps the code
  somewhere else. A device ties its folder to the project with `phd link`; the page shows what it
  reported, read-only.
*/

/* The colour input needs a value before the user has chosen one; this is only its starting point. */
const UNSET_SWATCH = "#888888";
const isHex = (v: string) => /^#[0-9a-f]{6}$/i.test(v);

const TEXT_FIELDS = ["name", "description", "framework", "repoUrl", "githubUrl", "gitlabUrl", "homepage", "setupGuide", "aiPhilosophy", "uiPhilosophy", "brandColor"] as const;
type Form = Record<(typeof TEXT_FIELDS)[number], string>;

export function ProjectForm({ project, canAssignAccounts, open, onClose, onSaved }: { project: Project; canAssignAccounts?: boolean; open: boolean; onClose: () => void; onSaved: () => void }) {
  // What the form opened with. Not `project`: the page may read itself again while the form is open.
  const [opened] = useState(() => ({ form: Object.fromEntries(TEXT_FIELDS.map((k) => [k, project[k] ?? ""])) as Form, account: project.forgeCredentialId ?? "" }));
  const [form, setForm] = useState<Form>(opened.form);
  const [account, setAccount] = useState(opened.account);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: keyof Form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    if (!form.name.trim()) { setError("A project needs a name."); return; }
    if (form.brandColor && !/^#[0-9a-f]{3,8}$/i.test(form.brandColor.trim())) { setError("The brand colour must be a hex value such as #2f5bd3."); return; }
    // An empty string clears a field on the server; the name is never cleared.
    const body: Partial<Form> & { forgeCredentialId?: string } = changedFields(opened.form, form);
    if (account !== opened.account) body.forgeCredentialId = account;
    if (!Object.keys(body).length) { onClose(); return; }
    setBusy(true); setError("");
    const res = await fetch(`/api/projects/${project.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
      setError(res?.status === 409 ? "Another project already has that name. Choose a different one." : why || "The project was not saved. Check the connection and try again.");
      return;
    }
    toast("Project saved.", "success");
    onSaved();
    onClose();
  }

  const text = (k: keyof Form, placeholder?: string) => (
    <input className="input" value={form[k]} placeholder={placeholder} autoComplete="off" onChange={(e) => set(k)(e.target.value)} />
  );
  const url = (k: keyof Form, placeholder: string) => (
    <input className="input" value={form[k]} placeholder={placeholder} autoComplete="off" inputMode="url" autoCapitalize="none" onChange={(e) => set(k)(e.target.value)} />
  );
  const area = (k: keyof Form, rows: number) => (
    <MarkdownEditor rows={rows} value={form[k]} onChange={set(k)} projectId={project.id} />
  );

  return (
    <Drawer open={open} onClose={() => { if (!busy) onClose(); }} title="Edit project"
      footer={<>
        <button type="submit" form="project-form" className="btn btn-primary" disabled={busy}>{busy ? "Saving" : "Save"}</button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        {error && <p className="error-text" role="alert">{error}</p>}
      </>}>
      <form id="project-form" className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Name">{text("name")}</Field>
        <Field label="Description">{text("description", "A checkout service for the online store")}</Field>
        <BuiltOn value={form.framework} onChange={set("framework")} />
        <Field label="Repository" hint="Pull requests are opened here. A folder opened in Claude Code is matched to this project by its git remote.">
          {url("repoUrl", "https://github.com/you/checkout")}
        </Field>
        {canAssignAccounts && <RepositoryAccount repo={form.repoUrl} value={account} onChange={setAccount} />}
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
