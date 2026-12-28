"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { ExternalLink, Plus, Trash2 } from "lucide-react";
import { GithubPopup, type GithubClient } from "./auth/GithubPopup";
import { fmtDateTime } from "@/lib/fmt";
import { refusal, send } from "./board/api";
import { GithubHealthRow, useGithubHealth } from "./GithubHealth";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { toast } from "./Toaster";
import { Field } from "./ui/Field";
import { keepFocus } from "./ui/keepFocus";
import { LoadFailed } from "./ui/LoadFailed";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";
import { useFocusBack } from "./ui/useFocusBack";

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
interface Answer { githubClient?: GithubClient; projects: { id: string; name: string; app?: string; credentialId: string }[]; credentials: Cred[]; env: { github?: boolean; gitlab?: boolean } }
interface Form { current?: Cred; label: string; host: string; tokenType: string; token: string; serverUrl: string }

const TYPE_LABEL: Record<string, string> = { "fine-grained": "Fine-grained", classic: "Classic", oauth: "OAuth", pat: "Personal access token" };
const HOST_LABEL: Record<string, string> = { github: "GitHub", gitlab: "GitLab" };
const TOKEN_PAGES: Record<string, { url: string; text: string }[]> = {
  github: [
    { url: "https://github.com/settings/tokens?type=beta", text: "Fine-grained tokens on GitHub" },
    { url: "https://github.com/settings/tokens", text: "Classic tokens on GitHub" },
  ],
  gitlab: [{ url: "https://gitlab.com/-/user_settings/personal_access_tokens", text: "Access tokens on GitLab" }],
};
const PUBLIC_API = ["https://api.github.com", "https://gitlab.com"];
const typeOptions = (host: string, oauth: boolean) => host === "gitlab"
  ? [{ value: "pat", label: "Personal access token" }]
  : [{ value: "fine-grained", label: "Fine-grained token" }, { value: "classic", label: "Classic token" }, ...(oauth ? [{ value: "oauth", label: "GitHub OAuth" }] : [])];

export function ForgeVault({ owner }: { owner: boolean }) {
  const { data, failed, reload } = useFetched<Answer>(owner ? "/api/settings/forge?projects=1" : null);
  const health = useGithubHealth();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  // The button that opened the form has the keyboard afterwards. Add account is new on the page then, Update access was only switched off.
  const [, addButton, closing] = useFocusBack(), updating = useRef<HTMLButtonElement>(null);

  function close() {
    if (form?.current && updating.current) keepFocus(updating.current); else closing();
    setForm(null);
  }
  function saved() {
    toast(form?.current ? "GitHub access updated. Project assignments kept." : "Account saved. Choose it on each project that should use it.", "success");
    close();
    reload();
    health.reload();
  }

  /** Save the token, or only check it (`test`) without storing anything. */
  async function submit(test: boolean) {
    if (busy || !form?.token.trim() || form.tokenType === "oauth") return;
    setBusy(true);
    const { current, ...fields } = form;
    const url = "/api/settings/forge" + (current ? "/" + encodeURIComponent(current.id) : "");
    const reply = await send<{ username?: string; expiresAt?: string }>(current ? "PATCH" : "POST", url, test ? { ...fields, action: "test" } : fields), answer = reply.data;
    setBusy(false);
    if (!reply.ok) { toast(refusal(test ? "The token was not checked." : "The account was not saved.", reply), "error"); return; }
    if (test) { toast(`The token works${answer?.username ? ` for ${answer.username}` : ""}.${answer?.expiresAt ? " Expires " + fmtDateTime(answer.expiresAt) + "." : ""} It is not saved yet.`, "success"); return; }
    saved();
  }
  async function remove(id: string) {
    const reply = await send("DELETE", `/api/settings/forge/${id}`);
    if (!reply.ok) toast(refusal("The account was not removed.", reply), "error");
    if (!reply.ok && reply.status !== 404) return;   // another owner removed it meanwhile: its row goes here too
    reload();
    health.reload();
  }

  if (!owner || (!data && failed?.status === 403)) return <p className="muted">Only an owner can manage Git credentials.</p>;
  if (!data) return failed ? <LoadFailed what="The accounts" {...failed} /> : <Spinner label="Loading accounts" />;
  const creds = data.credentials;
  const current = form?.current;
  const linked = data.projects.filter(p => p.credentialId === current?.id);
  const oauth = form?.tokenType === "oauth";
  const fromEnv = [data?.env?.github && "GitHub", data?.env?.gitlab && "GitLab"].filter(Boolean);

  return (
    <div className="stack">
      {failed && <LoadFailed what="The accounts" {...failed} />}
      <section className="panel" aria-labelledby="forge-title">
        <header className="panel-header">
          <h2 id="forge-title" className="section-title">GitHub and GitLab accounts</h2>
          {!form && <button ref={addButton} type="button" className="btn btn-sm btn-primary" onClick={() => setForm({ label: "", host: "github", tokenType: "fine-grained", token: "", serverUrl: "" })}><Plus size={14} aria-hidden /> Add account</button>}
        </header>
        <div className="stack">
          <p className="muted">Choose <strong>Update access</strong> to replace a key or reconnect with OAuth. Linked projects keep their account. Assign an account in <Link className="link" href="/projects">New project</Link> or Overview → Edit.</p>
          <p className="hint">You’ll see a warning 7 days before a known GitHub expiry. Dates use your local time.</p>
          {fromEnv.length > 0 && <p className="note">A token for {fromEnv.join(" and ")} is set in the environment. It is used for a project that has no account of its own.</p>}
          {form && (
            <form className="panel stack form-narrow" aria-label={current ? "Update GitHub access" : "New account"} onSubmit={(e) => { e.preventDefault(); void submit(false); }}>
              <h3 className="section-title">{current ? "Update access for @" + current.username : "Add account"}</h3>
              {current && <p className="muted">{current.label} · {current.tokenTail} · {linked.length ? "Used by " + linked.map(p => p.name).join(", ") : "No projects assigned"}</p>}
              <Field label="Name" hint="Choose a label you can recognize on a project.">
                <input className="input" autoFocus disabled={busy} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
              </Field>
              <div className="field-grid">
                {!current && <Field label="Provider">
                  <Dropdown disabled={busy} width="100%" value={form.host} onChange={(host) => setForm({ ...form, host, token: "", tokenType: host === "gitlab" ? "pat" : "fine-grained", serverUrl: "" })}
                    options={[{ value: "github", label: "GitHub" }, { value: "gitlab", label: "GitLab" }]} />
                </Field>}
                <Field label="Access method">
                  <Dropdown disabled={busy} width="100%" value={form.tokenType} onChange={(tokenType) => setForm({ ...form, tokenType, token: "" })} options={typeOptions(form.host, !!data.githubClient)} />
                </Field>
              </div>
              {form.host === "gitlab" && (
                <Field label="Server" hint="Leave empty for gitlab.com. For your own GitLab, its address, like https://gitlab.example.com. The token is checked there and only ever sent there.">
                  <input className="input mono" inputMode="url" autoCapitalize="none" autoComplete="off" placeholder="https://gitlab.com" value={form.serverUrl} onChange={(e) => setForm({ ...form, serverUrl: e.target.value })} />
                </Field>
              )}
              {oauth && data.githubClient ? (
                <GithubPopup client={data.githubClient} settings={{ id: current?.id, username: current?.username, label: form.label }}
                  onBusy={setBusy} onConnected={saved} />
              ) : <>
              <Field label={current ? "New token" : "Token"} hint="For GitHub, allow Pull requests read access to view requests. Give write access only when needed. Saved tokens are encrypted.">
                <input className="input mono" type="password" disabled={busy} autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
              </Field>
              <p className="cluster">
                {(TOKEN_PAGES[form.host] ?? []).map((h) => <a key={h.url} className="link" href={h.url} target="_blank" rel="noreferrer">{h.text} <ExternalLink size={11} aria-label="opens in a new tab" /></a>)}
              </p>
              </>}
              <div className="cluster">
                {!oauth && <><button type="submit" className="btn btn-primary" disabled={busy || !form.token.trim()}>{busy ? "Checking…" : current ? "Check and update" : "Check and save"}</button>
                <button type="button" className="btn" disabled={busy || !form.token.trim()} onClick={() => void submit(true)}>Check only</button></>}
                <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
              </div>
            </form>
          )}
          {creds.length === 0 ? <p className="muted">No saved accounts yet.</p> : (
            <ul className="list">
              {creds.map((c) => (
                <li key={c.id} className="row forge-account">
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
                    {c.host === "github" && <GithubHealthRow id={c.id} name={c.label + " " + c.tokenTail} />}
                    <span className="row-meta">
                      {data.projects.some(p => p.credentialId === c.id) ? <>Projects {data.projects.filter(p => p.credentialId === c.id).map(p =>
                        <Link key={p.name} className="link" href={"/projects/" + p.id + "?tab=code&sub=" + (p.app ? "frappe" : "git")}>{p.name}</Link>)}</> : "No projects assigned"}
                    </span>
                  </span>
                  <span className="row-end is-inline">
                    {c.host === "github" && (
                      <button type="button" className="btn btn-sm" disabled={!!form}
                        aria-label={"Update access for " + c.label + (c.username ? " @" + c.username : "") + " " + c.tokenTail}
                        onClick={(e) => {
                          updating.current = e.currentTarget;
                          setForm({ current: c, label: c.label, host: c.host,
                            tokenType: c.tokenType === "classic" || (c.tokenType === "oauth" && data.githubClient) ? c.tokenType : "fine-grained",
                            token: "", serverUrl: "" });
                        }}>Update access</button>
                    )}
                    {!form && <ConfirmButton className="icon-btn" aria-label={`Remove ${c.label}`} question={`Remove ${c.label}? Projects using it lose access.`} confirmLabel="Remove" onConfirm={() => void remove(c.id)}><Trash2 size={14} /></ConfirmButton>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>


    </div>
  );
}
