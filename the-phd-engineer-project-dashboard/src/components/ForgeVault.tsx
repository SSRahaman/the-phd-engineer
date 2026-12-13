"use client";
import { useEffect, useState } from "react";
import { KeyRound, Plus, Trash2, ShieldCheck, User, ExternalLink, GitBranch, Lock } from "lucide-react";
import { toast } from "./Toaster";
import { Dropdown } from "./Dropdown";
import { fmtTs } from "@/lib/fmt";

/*
  The universal token vault (Settings → Git accounts). Many named GitHub/GitLab
  credentials; each is VALIDATED on add (we fetch the username to prove it works)
  and stored ENCRYPTED. The token is entered once, never shown again — only a
  masked tail. Projects pick a default from this vault (Git tab).
  >>> RULE: the raw token is write-only from the UI's view — never rendered back.
*/

interface Cred { id: string; label: string; host: string; tokenType: string; username: string | null; tokenTail: string; createdAt: string; lastUsedAt: string | null }
const TYPE_LABEL: Record<string, string> = { "fine-grained": "Fine-grained", classic: "Classic", pat: "Personal access token" };
const TOKEN_HELP: Record<string, { url: string; text: string }[]> = {
  github: [
    { url: "https://github.com/settings/tokens?type=beta", text: "Create a fine-grained token" },
    { url: "https://github.com/settings/tokens", text: "…or a classic token" },
  ],
  gitlab: [{ url: "https://gitlab.com/-/user_settings/personal_access_tokens", text: "Create a GitLab token" }],
};

export function ForgeVault() {
  const [creds, setCreds] = useState<Cred[]>([]);
  const [env, setEnv] = useState<{ github: boolean; gitlab: boolean }>({ github: false, gitlab: false });
  const [form, setForm] = useState<{ label: string; host: string; tokenType: string; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  const load = () => fetch("/api/settings/forge").then((r) => r.json()).then((d) => { setCreds(d.credentials || []); setEnv(d.env || {}); }).catch(() => {});
  useEffect(() => { load(); }, []);

  const typeOptions = (host: string) => host === "gitlab"
    ? [{ value: "pat", label: "Personal access token" }]
    : [{ value: "fine-grained", label: "Fine-grained token" }, { value: "classic", label: "Token (classic)" }];

  async function add() {
    if (!form?.token.trim()) { toast("Paste a token first.", "error"); return; }
    setBusy(true);
    const res = await fetch("/api/settings/forge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(form) });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok) { toast(`Connected ${d.host} as ${d.username || d.label}.`, "success"); setForm(null); load(); }
    else toast(d.error || "Could not add the token.", "error");
  }
  /* Check a token WITHOUT saving it — works for classic and fine-grained alike, and tells you
     which account it authenticated as, so a typo or a wrong-scope token is caught before it
     ever reaches the vault. Nothing is stored either way. */
  async function test() {
    if (!form?.token.trim()) { toast("Paste a token first.", "error"); return; }
    setTesting(true);
    const res = await fetch("/api/settings/forge", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...form, action: "test" }),
    });
    const d = await res.json().catch(() => ({}));
    setTesting(false);
    if (res.ok) toast(`Works — authenticated as ${d.username || "(no username reported)"}. Not saved yet.`, "success");
    else toast(d.error || "That token didn't work.", "error");
  }
  async function del(id: string) {
    await fetch(`/api/settings/forge/${id}`, { method: "DELETE" });
    setCreds((p) => p.filter((c) => c.id !== id)); toast("Credential removed.", "info");
  }

  return (
    <div style={{ display: "grid", gap: "1rem", maxWidth: 720 }}>
      <div className="muted" style={{ fontSize: ".82rem", display: "flex", alignItems: "center", gap: ".4rem" }}>
        <Lock size={14} /> Tokens are validated on add, then <strong>encrypted at rest</strong> (AES-256-GCM) — stored, never shown again, never sent back to the browser.
      </div>

      {/* env fallback note */}
      {(env.github || env.gitlab) && (
        <div className="card" style={{ padding: ".6rem .85rem", fontSize: ".8rem", display: "flex", alignItems: "center", gap: ".4rem" }}>
          <ShieldCheck size={14} color="var(--accent)" /> Environment token detected for {[env.github && "GitHub", env.gitlab && "GitLab"].filter(Boolean).join(" & ")} — used as a fallback when a project has no credential assigned.
        </div>
      )}

      {/* the vault */}
      <div style={{ display: "grid", gap: ".5rem" }}>
        {creds.length === 0 ? <p className="muted" style={{ fontSize: ".85rem" }}>No Git accounts yet — add one below to push and open PRs.</p>
          : creds.map((c) => (
            <div key={c.id} className="card" style={{ padding: ".7rem .9rem", display: "flex", gap: ".7rem", alignItems: "center" }}>
              <GitBranch size={18} color="var(--accent)" style={{ flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: ".9rem", fontWeight: 600, display: "flex", alignItems: "center", gap: ".4rem", flexWrap: "wrap" }}>
                  {c.label}
                  <span className="chip" style={{ fontSize: ".62rem" }}>{c.host}</span>
                  <span className="chip" style={{ fontSize: ".62rem" }}>{TYPE_LABEL[c.tokenType] || c.tokenType}</span>
                </div>
                <div className="muted" style={{ fontSize: ".74rem", marginTop: ".2rem", display: "flex", gap: ".6rem", flexWrap: "wrap" }}>
                  {c.username && <span style={{ display: "inline-flex", alignItems: "center", gap: ".2rem" }}><User size={11} /> {c.username}</span>}
                  <span style={{ fontFamily: "ui-monospace, monospace" }}>{c.tokenTail}</span>
                  <span>added {fmtTs(c.createdAt)}</span>
                  {c.lastUsedAt && <span>· used {fmtTs(c.lastUsedAt)}</span>}
                </div>
              </div>
              <button className="btn btn-ghost" style={{ padding: 5 }} title="Remove" onClick={() => del(c.id)}><Trash2 size={14} color="var(--danger)" /></button>
            </div>
          ))}
      </div>

      {/* add */}
      {form ? (
        <div className="card" style={{ padding: "1rem", display: "grid", gap: ".6rem", borderColor: "var(--accent)" }}>
          <div style={{ display: "flex", gap: ".6rem", flexWrap: "wrap", alignItems: "flex-end" }}>
            <label style={{ display: "grid", gap: ".2rem", flex: "1 1 200px" }}>
              <span style={{ fontSize: ".8rem", fontWeight: 550 }}>Account name</span>
              <input className="input" placeholder="e.g. Work GitHub" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: ".2rem" }}>
              <span style={{ fontSize: ".8rem", fontWeight: 550 }}>Provider</span>
              <Dropdown width={130} ariaLabel="Provider" value={form.host} onChange={(v) => setForm({ ...form, host: v, tokenType: v === "gitlab" ? "pat" : "fine-grained" })}
                options={[{ value: "github", label: "GitHub" }, { value: "gitlab", label: "GitLab" }]} />
            </label>
            <label style={{ display: "grid", gap: ".2rem" }}>
              <span style={{ fontSize: ".8rem", fontWeight: 550 }}>Token type</span>
              <Dropdown width={190} ariaLabel="Token type" value={form.tokenType} onChange={(v) => setForm({ ...form, tokenType: v })} options={typeOptions(form.host)} />
            </label>
          </div>
          <label style={{ display: "grid", gap: ".2rem" }}>
            <span style={{ fontSize: ".8rem", fontWeight: 550 }}>Access token</span>
            <input className="input" type="password" autoComplete="off" placeholder="Paste your token (entered once, then encrypted)" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
          </label>
          <div className="muted" style={{ fontSize: ".72rem", display: "flex", gap: ".8rem", flexWrap: "wrap" }}>
            {(TOKEN_HELP[form.host] || []).map((h) => <a key={h.url} href={h.url} target="_blank" rel="noreferrer" style={{ color: "var(--accent)", display: "inline-flex", alignItems: "center", gap: ".2rem" }}>{h.text} <ExternalLink size={11} /></a>)}
            <span>needs <code>repo</code> / <code>write</code> scope to push.</span>
          </div>
          <div style={{ display: "flex", gap: ".4rem" }}>
            <button className="btn" disabled={busy || testing} onClick={test} title="Check the token with the provider without saving it"><ShieldCheck size={14} /> {testing ? "Testing…" : "Test connection"}</button>
            <button className="btn btn-accent" disabled={busy} onClick={add}><ShieldCheck size={14} /> Validate &amp; save</button>
            <button className="btn btn-ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button className="btn" style={{ justifySelf: "start" }} onClick={() => setForm({ label: "", host: "github", tokenType: "fine-grained", token: "" })}><Plus size={15} /> Add a Git account</button>
      )}
    </div>
  );
}
