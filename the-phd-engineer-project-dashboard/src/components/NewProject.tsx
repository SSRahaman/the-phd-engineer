"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus } from "lucide-react";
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
  const [error, setError] = useState("");

  function close() {
    if (busy) return;
    setOpen(false); setName(""); setFramework(""); setRepoUrl(""); setAccount(""); setError("");
  }

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true); setError("");
    const res = await fetch("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: name.trim(), framework: framework || undefined, repoUrl: repoUrl.trim() || undefined, forgeCredentialId: account || undefined }),
    }).catch(() => null);
    if (!res?.ok) {
      setBusy(false);
      const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
      setError(why || (res ? "The project was not created. Try again." : "The server could not be reached. Check the connection and try again."));
      return;
    }
    const project = (await res.json()) as { id: string };
    // Stays "busy" until the project page replaces this one, so a second press cannot create a twin.
    router.push(`/projects/${project.id}?new=1`);
    router.refresh();
  }

  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={14} aria-hidden /> New project</button>
      <Dialog open={open} onClose={close} title="New project"
        footer={<>
          <button type="submit" form="new-project" className="btn btn-primary" disabled={busy || !name.trim()}>{busy ? "Creating" : "Create project"}</button>
          <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
        </>}>
        <form id="new-project" className="stack" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <Field label="Name" error={error || undefined}>
            <input className="input" data-autofocus placeholder="Checkout service" value={name} maxLength={120} autoComplete="off"
              onChange={(e) => { setName(e.target.value); setError(""); }} />
          </Field>
          <BuiltOn value={framework} onChange={setFramework} />
          <Field label="Repository (optional)" hint="A folder opened in Claude Code is matched to this project by its git remote.">
            <input className="input" placeholder="https://github.com/you/checkout" value={repoUrl} autoComplete="off" inputMode="url" autoCapitalize="none"
              onChange={(e) => { setRepoUrl(e.target.value); setAccount(""); }} />
          </Field>
          {admin && open && <RepositoryAccount repo={repoUrl} value={account} onChange={setAccount} />}
        </form>
      </Dialog>
    </>
  );
}
