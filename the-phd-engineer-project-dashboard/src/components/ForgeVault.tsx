"use client";
import Link from "next/link";
import { useState } from "react";
import { ExternalLink, Plus, Trash2 } from "lucide-react";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { toast } from "./Toaster";
import { Field } from "./ui/Field";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";

/*
  Git credentials — named GitHub and GitLab tokens. Each is checked with the provider when it is
  added (the account name it answers with proves it works) and stored encrypted. A project picks
  one under Code, Git.

  >>> RULE: a token is write-only here. It is typed once and never rendered back; only its last
  characters are shown, so two tokens can be told apart.

  >>> RULE: a token is sent only to the server it was checked against when it was added — GitHub,
  gitlab.com, or the GitLab server typed here. A project on any other server cannot use it.
*/

interface Cred { id: string; label: string; host: string; tokenType: string; username: string | null; tokenTail: string; createdAt: string; lastUsedAt: string | null; apiOrigin?: string | null }
interface Answer { projects: { id: string; name: string; credentialId: string }[]; credentials: Cred[]; env: { github?: boolean; gitlab?: boolean } }
interface Form { label: string; host: string; tokenType: string; token: string; serverUrl: string }

const TYPE_LABEL: Record<string, string> = { "fine-grained": "Fine-grained", classic: "Classic", pat: "Personal access token" };
const HOST_LABEL: Record<string, string> = { github: "GitHub", gitlab: "GitLab" };
const TOKEN_PAGES: Record<string, { url: string; text: string }[]> = {
  github: [
    { url: "https://github.com/settings/tokens?type=beta", text: "Fine-grained tokens on GitHub" },
    { url: "https://github.com/settings/tokens", text: "Classic tokens on GitHub" },
  ],
  gitlab: [{ url: "https://gitlab.com/-/user_settings/personal_access_tokens", text: "Access tokens on GitLab" }],
};
const PUBLIC_API = ["https://api.github.com", "https://gitlab.com"];
const typeOptions = (host: string) => host === "gitlab"
  ? [{ value: "pat", label: "Personal access token" }]
  : [{ value: "fine-grained", label: "Fine-grained token" }, { value: "classic", label: "Classic token" }];

export function ForgeVault() {
  const { data, reload } = useFetched<Answer>("/api/settings/forge?projects=1");
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);

  /** Save the token, or only check it (`test`) without storing anything. */
  async function submit(test: boolean) {
    if (!form?.token.trim()) return;
    setBusy(true);
    const res = await fetch("/api/settings/forge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(test ? { ...form, action: "test" } : form) }).catch(() => null);
    const answer = res ? ((await res.json().catch(() => null)) as { error?: string; username?: string } | null) : null;
    setBusy(false);
    if (!res?.ok) { toast(answer?.error || "The provider did not accept that token.", "error"); return; }
    if (test) { toast(`The token works${answer?.username ? ` for ${answer.username}` : ""}. It is not saved yet.`, "success"); return; }
    toast("Account saved. Choose it on each project that should use it.", "success");
    setForm(null);
    reload();
  }
  async function remove(id: string) {
    const res = await fetch(`/api/settings/forge/${id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) { toast("The credential was not removed. Try again.", "error"); return; }
    reload();
  }

  if (data === undefined) return <Spinner label="Loading credentials" />;
  if (!data) return <p className="muted">Could not load accounts. Only an administrator can manage Git credentials. <button type="button" className="link" onClick={reload}>Try again</button></p>;
  const creds = data.credentials;
  const fromEnv = [data?.env?.github && "GitHub", data?.env?.gitlab && "GitLab"].filter(Boolean);

  return (
    <div className="stack">
      <section className="panel" aria-labelledby="forge-title">
        <header className="panel-header">
          <h2 id="forge-title" className="section-title">GitHub and GitLab accounts</h2>
          {!form && <button type="button" className="btn btn-sm btn-primary" onClick={() => setForm({ label: "", host: "github", tokenType: "fine-grained", token: "", serverUrl: "" })}><Plus size={14} aria-hidden /> Add account</button>}
        </header>
        <div className="stack">
          <p className="muted">Add each account once. To choose one for a project, enter its repository in <Link className="link" href="/projects">New project</Link> or open Overview → Edit. Each project uses one account for pull requests.</p>
          {fromEnv.length > 0 && <p className="note">A token for {fromEnv.join(" and ")} is set in the environment. It is used for a project that has no credential of its own.</p>}
          {creds.length === 0 ? <p className="muted">No saved accounts yet.</p> : (
            <ul className="list">
              {creds.map((c) => (
                <li key={c.id} className="row">
                  <span className="row-main">
                    <span className="row-title">{c.label}</span>
                    <span className="row-meta">
                      <span>{HOST_LABEL[c.host] ?? c.host}</span>
                      {c.apiOrigin && !PUBLIC_API.includes(c.apiOrigin) && <span className="mono">{c.apiOrigin.replace(/^https:\/\//, "")}</span>}
                      <span>{TYPE_LABEL[c.tokenType] ?? c.tokenType}</span>
                      {c.username && <strong>@{c.username}</strong>}
                      <span className="mono">{c.tokenTail}</span>
                      <span>Added <RelativeTime iso={c.createdAt} /></span>
                      {c.lastUsedAt && <span>Used <RelativeTime iso={c.lastUsedAt} /></span>}
                    </span>
                    <span className="row-meta">
                      {data.projects.some(p => p.credentialId === c.id) ? <>Projects {data.projects.filter(p => p.credentialId === c.id).map(p =>
                        <Link key={p.id} className="link" href={"/projects/" + p.id + "?tab=code&sub=git"}>{p.name}</Link>)}</> : "No projects assigned"}
                    </span>
                  </span>
                  <span className="row-end is-inline">
                    <ConfirmButton className="icon-btn" aria-label={`Remove ${c.label}`} question={`Remove ${c.label}? Projects using it lose access.`} confirmLabel="Remove" onConfirm={() => void remove(c.id)}><Trash2 size={14} /></ConfirmButton>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {form && (
        <form className="panel stack form-narrow" aria-label="New credential" onSubmit={(e) => { e.preventDefault(); void submit(false); }}>
          <Field label="Name" hint="How this credential is listed. For example: Work GitHub.">
            <input className="input" autoFocus value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
          </Field>
          <div className="field-grid">
            <Field label="Provider">
              <Dropdown width="100%" value={form.host} onChange={(host) => setForm({ ...form, host, tokenType: host === "gitlab" ? "pat" : "fine-grained", serverUrl: "" })}
                options={[{ value: "github", label: "GitHub" }, { value: "gitlab", label: "GitLab" }]} />
            </Field>
            <Field label="Token type">
              <Dropdown width="100%" value={form.tokenType} onChange={(tokenType) => setForm({ ...form, tokenType })} options={typeOptions(form.host)} />
            </Field>
          </div>
          {form.host === "gitlab" && (
            <Field label="Server" hint="Leave empty for gitlab.com. For your own GitLab, its address, like https://gitlab.example.com. The token is checked there and only ever sent there.">
              <input className="input mono" inputMode="url" autoCapitalize="none" autoComplete="off" placeholder="https://gitlab.com" value={form.serverUrl} onChange={(e) => setForm({ ...form, serverUrl: e.target.value })} />
            </Field>
          )}
          <Field label="Token" hint="For GitHub, allow Pull requests read access to view requests. Give write access only when needed. Saved tokens are encrypted.">
            <input className="input mono" type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
          </Field>
          <p className="cluster">
            {(TOKEN_PAGES[form.host] ?? []).map((h) => <a key={h.url} className="link" href={h.url} target="_blank" rel="noreferrer">{h.text} <ExternalLink size={11} aria-label="opens in a new tab" /></a>)}
          </p>
          <div className="cluster">
            <button type="submit" className="btn btn-primary" disabled={busy || !form.token.trim()}>Check and save</button>
            <button type="button" className="btn" disabled={busy || !form.token.trim()} onClick={() => void submit(true)}>Check only</button>
            <button type="button" className="btn" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
