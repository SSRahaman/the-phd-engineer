"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus } from "lucide-react";
import { LONG_MS, refusal, send } from "./board/api";
import { BuiltOn } from "./project/BuiltOn";
import { Dialog } from "./ui/Dialog";
import { RepositoryAccount } from "./RepositoryAccount";
import { Field } from "./ui/Field";

/*
  New project — a name and what it is built on. That is all the server needs.

  >>> WHY there is no folder field: the dashboard is hosted; the code is on your machines, and
  each machine keeps it somewhere different. A folder is tied to the project FROM that machine
  (`phd link`, run in the folder) — the step shown right after creating. So a project can be
  created from a phone and linked later.
  >>> RULE: Frappe is the FRAMEWORK; ERPNext is a product built on it — never one choice.
  >>> RULE: under **Name** stands only what is wrong with the name. The server says which text is too long, and with a long
  repository the red frame was around the name (#card1795). Every other reason stands above the buttons.
  >>> The form opens in a Dialog from one button, so the same control works in a page header and
  in an empty state, and the list below it is not pushed down by a form nobody asked for.
*/

export function NewProject({ admin = false }: { admin?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [framework, setFramework] = useState("");
  const [account, setAccount] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field: "name" | "form"; text: string } | null>(null);

  function close() {
    if (busy) return;
    setOpen(false); setName(""); setFramework(""); setRepoUrl(""); setAccount(""); setProblem(null);
  }
  /** Any other field was changed: what was wrong with the name still is. */
  const changed = () => setProblem((p) => (p?.field === "form" ? null : p));

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true); setProblem(null);
    const reply = await send<{ id: string }>("POST", "/api/projects", { name: name.trim(), framework: framework || undefined, repoUrl: repoUrl.trim() || undefined, forgeCredentialId: account || undefined }, LONG_MS);
    if (!reply.data) { setBusy(false); setProblem({ field: reply.status === 409 ? "name" : "form", text: refusal("The project was not created.", reply) }); return; }
    // Stays "busy" until the project page replaces this one, so a second press cannot create a twin.
    router.push(`/projects/${reply.data.id}?new=1`);
  }

  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={14} aria-hidden /> New project</button>
      <Dialog open={open} onClose={close} title="New project"
        footer={<>
          {problem?.field === "form" && <p className="error-text" role="alert">{problem.text}</p>}
          <button type="submit" form="new-project" className="btn btn-primary" disabled={busy || !name.trim()}>{busy ? "Creating" : "Create project"}</button>
          <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
        </>}>
        <form id="new-project" className="stack" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <Field label="Name" error={problem?.field === "name" ? problem.text : undefined}>
            <input className="input" data-autofocus placeholder="Checkout service" value={name} maxLength={200} autoComplete="off"
              onChange={(e) => { setName(e.target.value); setProblem(null); }} />
          </Field>
          <BuiltOn value={framework} onChange={(v) => { setFramework(v); changed(); }} />
          <Field label="Repository (optional)" hint="A folder opened in Claude Code is matched to this project by its git remote.">
            <input className="input" placeholder="https://github.com/you/checkout" value={repoUrl} autoComplete="off" inputMode="url" autoCapitalize="none"
              onChange={(e) => { setRepoUrl(e.target.value); setAccount(""); changed(); }} />
          </Field>
          {admin && open && <RepositoryAccount repo={repoUrl} value={account} onChange={(id) => { setAccount(id); changed(); }} />}
        </form>
      </Dialog>
    </>
  );
}
