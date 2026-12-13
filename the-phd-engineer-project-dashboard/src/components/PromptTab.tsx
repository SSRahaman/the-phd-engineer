"use client";
import { useCallback, useEffect, useState } from "react";
import { Copy, Check, Save, RotateCcw, Pencil, Sparkles, Link2 } from "lucide-react";
import { MarkdownEditor } from "./MarkdownEditor";
import { renderMarkdown } from "@/lib/markdown";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";

/*
  The project's standing prompt, in the three parts a good hand-off needs:
  §1 what to know before starting · §2 the actual ask · §3 what "done" means here.

  §1 and §3 are written for you when the project is created (from its path, stack,
  philosophies and SOP), the AI keeps them current, and you extend them — a blank
  template would just stay blank. §2 is yours to type, or it gets filled from a task or
  bug when Claude picks one up.

  Every section copies on click, and so does the whole thing, because the point is to
  paste it into Claude without hunting.
*/

interface TemplateState {
  before: string; after: string;
  /**
   * The CONNECTED PROJECTS block — real folder paths, composed live by the server on every read.
   * >>> It rides on EVERY copy (whole prompt, §1, §3) so whoever pastes this into Claude also
   * hands over the projects this one shares services with. Never stored in a section's text: an
   * edited §1 keeps the author's words verbatim, so a path baked in there would go stale silently.
   */
  connected: string;
  beforeGenerated: string; afterGenerated: string; generated: boolean; updatedAt: string | null;
  /** The resolved code path for the scoped app (server-derived) — the `# Path:` header uses this,
   *  NOT project.rootPath, so a Frappe project's copied prompt always points at the selected app. */
  path: string | null;
  project: { ref: string; name: string; rootPath: string | null };
}

export function PromptTab({ projectId, defaultApp }: { projectId: string; defaultApp?: string | null }) {
  const [t, setT] = useState<TemplateState | null>(null);
  const [requirement, setRequirement] = useState("");
  const [editing, setEditing] = useState<"before" | "after" | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  /*
    A Frappe bench holds many apps, and each app keeps its OWN standing prompt.
    >>> `app` = "" means the project/bench itself; otherwise it scopes every read, save and
    reset to that one app (the API keys the stored template by app). Non-Frappe projects never
    see the picker, so nothing changes for them.
  */
  // >>> Defaults to the app designated as "the project" in the Frappe tab (user directive).
  const [app, setApp] = useState(defaultApp ?? "");
  const [apps, setApps] = useState<string[]>([]);

  const load = useCallback(async () => {
    const r = await fetch(`/api/projects/${projectId}/template${app ? `?app=${encodeURIComponent(app)}` : ""}`);
    if (r.ok) setT(await r.json());
  }, [projectId, app]);
  useEffect(() => { load(); }, [load]);
  /*
    >>> KEEP IT IN STEP WITH THE CONNECTIONS. The connected block is composed server-side on every
    read, so it is never stale AT THE SERVER — but this tab holds one answer from whenever it last
    fetched. Connect or disconnect an app on the Frappe tab (or in another window) and this would
    still be showing the old list. Re-reading whenever the page is looked at again closes that gap
    without polling.
  */
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") load(); };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => { window.removeEventListener("focus", again); document.removeEventListener("visibilitychange", again); };
  }, [load]);
  useEffect(() => {
    fetch(`/api/projects/${projectId}/frappe`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setApps(d?.isBench && Array.isArray(d.apps) ? d.apps.map((a: { name: string }) => a.name) : []))
      .catch(() => setApps([]));
  }, [projectId]);

  async function copy(what: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what); setTimeout(() => setCopied((c) => (c === what ? null : c)), 1600);
    } catch { toast("Could not reach the clipboard — select and copy manually", "error"); }
  }

  async function save(section: "before" | "after") {
    setBusy(true);
    // Save the FULL section text. It replaces the generated standard verbatim; an empty
    // save returns the section to the standard. (A section is never composed from two
    // parts, so it can never render twice — the old "repeats twice" bug.)
    const res = await fetch(`/api/projects/${projectId}/template`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ [section]: draft, ...(app ? { app } : {}) }),
    });
    setBusy(false);
    if (res.ok) { setEditing(null); await load(); toast("Saved", "success"); }
    else toast("Could not save that section", "error");
  }

  async function regenerate() {
    setBusy(true);
    const res = await fetch(`/api/projects/${projectId}/template${app ? `?app=${encodeURIComponent(app)}` : ""}`, { method: "DELETE" });
    setBusy(false);
    if (res.ok) { await load(); toast("Rewritten from the project's current stack and SOP", "success"); }
  }

  if (!t) return <p className="muted" style={{ fontSize: ".85rem" }}>Loading the template…</p>;

  const conn = t.connected ? `\n${t.connected}\n` : "";
  const headerPath = t.path ?? t.project.rootPath;   // server-resolved app path, never the raw rootPath
  const full = `# ${t.project.name}  ·  Standing Prompt\n${headerPath ? `# Path: ${headerPath}\n` : ""}\n${t.before}\n\n_____\n## 2 — Requirements / Query / Fix\n\n${requirement.trim() || "_(describe the requirement, or paste a task/bug)_"}\n\n_____\n${t.after}\n${conn}`;

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {/* Frappe only: a bench holds many apps, and each keeps its own standing prompt. */}
      {apps.length > 0 && (
        <div className="card" style={{ padding: ".6rem .8rem", display: "flex", alignItems: "center", gap: ".6rem", flexWrap: "wrap" }}>
          <span style={{ fontSize: ".82rem", fontWeight: 550 }}>Prompt for</span>
          <Dropdown
            value={app}
            onChange={(v) => { setApp(v); setEditing(null); }}
            options={[{ value: "", label: `${t.project.name} — the bench itself` }, ...apps.map((a) => ({ value: a, label: a }))]}
          />
          <span className="muted" style={{ fontSize: ".73rem" }}>
            {app
              ? <>Editing the standing prompt for <strong>{app}</strong> only — each app keeps its own.</>
              : <>Each app in this bench can have its own prompt — pick one to write it.</>}
          </span>
          {app && <span className="chip" style={{ fontSize: ".66rem", marginLeft: "auto" }}>{t.generated ? "not written yet — showing the standard" : "custom prompt saved"}</span>}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: ".6rem", flexWrap: "wrap" }}>
        <p className="muted" style={{ fontSize: ".84rem", margin: 0, flex: "1 1 320px", minWidth: 0 }}>
          The standing prompt for <strong>{t.project.name}</strong>. Fill in §2 and copy the whole thing into Claude —
          §1 and §3 travel with it so the work is done to this project&apos;s standard.
          {t.generated && <> These were <strong>written for you</strong> from the project&apos;s stack and SOP; edit them freely.</>}
        </p>
        <button className="btn btn-accent" style={{ padding: ".4rem .8rem" }} onClick={() => copy("full", full)}>
          {copied === "full" ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy whole prompt</>}
        </button>
        <ConfirmButton className="btn btn-ghost" style={{ padding: ".4rem .6rem" }} title="Rewrite §1 and §3 from the project's current facts"
          question="Rewrite §1 and §3 from the current facts? Your edits are lost." confirmLabel="Re-generate" onConfirm={regenerate}>
          <RotateCcw size={14} /> Re-generate
        </ConfirmButton>
      </div>

      <Section
        n="1" title="Standard Instruction BEFORE Work Starts"
        hint="What to read, load and honour. Fully editable — Re-generate restores the standard."
        markdown={t.before}
        copied={copied === "before"} onCopy={() => copy("before", t.before)}
        editing={editing === "before"} draft={draft} setDraft={setDraft} busy={busy}
        onEdit={() => { setDraft(t.before); setEditing("before"); }}
        onCancel={() => setEditing(null)} onSave={() => save("before")}
      />

      {/*
        CONNECTED PROJECTS — shown, not hidden in the clipboard.

        >>> WHY it is its own section and NOT editable: it is DERIVED. It re-reads the connections
        on every load — for a Frappe bench that means the ones belonging to the app in scope, and
        for any project the groups it belongs to plus any bench app pointing at it. A person editing
        §1 would otherwise be looking at a path list that froze the day they first edited it, and a
        stale path reads as a current one. Live and read-only is the honest shape.
      */}
      <div className="card" style={{ padding: 0, overflow: "hidden", borderLeft: "3px solid var(--line)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: ".6rem", padding: ".6rem .85rem", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
          <Link2 size={14} className="muted" />
          <span style={{ fontWeight: 650, fontSize: ".9rem" }}>Connected projects</span>
          <span className="chip muted" style={{ fontSize: ".64rem" }}>updates by itself</span>
          <span className="muted" style={{ fontSize: ".72rem", flex: 1, minWidth: 0 }}>
            {app ? <>What <strong>{app}</strong> works with</> : <>What this project works with</>} — their real folder paths. Travels with every copy above.
          </span>
          {t.connected && (
            <button className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".76rem" }} onClick={() => copy("conn", t.connected)}>
              {copied === "conn" ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
            </button>
          )}
        </div>
        <div style={{ padding: ".7rem .85rem" }}>
          {t.connected
            ? <div className="phd-rich" dangerouslySetInnerHTML={{ __html: renderMarkdown(t.connected) }} />
            : (
              <p className="muted" style={{ fontSize: ".8rem", margin: 0 }}>
                Nothing connected yet{app ? <> for <strong>{app}</strong></> : ""}.{" "}
                {app
                  ? <>Connect this app to the projects it shares services with on the <strong>Frappe</strong> tab, and their paths appear here automatically.</>
                  : <>Connect this project to the ones it shares services with on the <strong>Overview</strong> tab, and their paths appear here automatically.</>}
              </p>
            )}
        </div>
      </div>

      {/* §2 — the only part that changes per request */}
      <div className="card" style={{ padding: 0, overflow: "hidden", borderLeft: "3px solid var(--accent)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: ".6rem", padding: ".6rem .85rem", borderBottom: "1px solid var(--line)" }}>
          <span style={{ fontWeight: 650, fontSize: ".9rem" }}>2 — Requirements / Query / Fix</span>
          <span className="muted" style={{ fontSize: ".72rem", flex: 1, minWidth: 0 }}>What you want done. Claude fills this from a task or bug when it picks one up.</span>
          <button className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".76rem" }} onClick={() => copy("req", requirement)} disabled={!requirement.trim()}>
            {copied === "req" ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
          </button>
        </div>
        <div style={{ padding: ".7rem .85rem" }}>
          <MarkdownEditor value={requirement} onChange={setRequirement} minHeight={160}
            placeholder="Describe the requirement, question or fix — or paste a task / bug here…" />
        </div>
      </div>

      <Section
        n="3" title="Standard Instruction WHEN Work Is Done"
        hint="What 'done' means here. Fully editable — Re-generate restores the standard."
        markdown={t.after}
        copied={copied === "after"} onCopy={() => copy("after", `${t.after}\n${conn}`)}
        editing={editing === "after"} draft={draft} setDraft={setDraft} busy={busy}
        onEdit={() => { setDraft(t.after); setEditing("after"); }}
        onCancel={() => setEditing(null)} onSave={() => save("after")}
      />

      <p className="muted" style={{ fontSize: ".76rem", margin: 0 }}>
        <Sparkles size={12} style={{ verticalAlign: "-2px" }} /> Claude can pull this composed with any ticket:
        <code style={{ fontSize: ".72rem" }}> phd_work_prompt(projectId, &quot;#task34&quot;)</code> — §1 and §3 wrap the ticket automatically.
      </p>
    </div>
  );
}

function Section({ n, title, hint, markdown, copied, onCopy, editing, draft, setDraft, busy, onEdit, onCancel, onSave }: {
  n: string; title: string; hint: string; markdown: string; copied: boolean; onCopy: () => void;
  editing: boolean; draft: string; setDraft: (v: string) => void; busy: boolean;
  onEdit: () => void; onCancel: () => void; onSave: () => void;
}) {
  return (
    <div className="card" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".6rem", padding: ".6rem .85rem", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
        <span style={{ fontWeight: 650, fontSize: ".9rem" }}>{n} — {title}</span>
        <span className="muted" style={{ fontSize: ".72rem", flex: "1 1 200px", minWidth: 0 }}>{hint}</span>
        {editing ? (
          <>
            <button className="btn btn-accent" style={{ padding: ".25rem .6rem", fontSize: ".76rem" }} disabled={busy} onClick={onSave}><Save size={13} /> Save</button>
            <button className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".76rem" }} onClick={onCancel}>Cancel</button>
          </>
        ) : (
          <>
            <button className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".76rem" }} onClick={onEdit}><Pencil size={13} /> Edit</button>
            <button className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".76rem" }} onClick={onCopy}>
              {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
            </button>
          </>
        )}
      </div>
      {editing ? (
        <div style={{ padding: ".7rem .85rem", display: "grid", gap: ".4rem" }}>
          <span className="muted" style={{ fontSize: ".72rem" }}>Edit the whole section — rewrite or extend it freely. <strong>Re-generate</strong> restores the standard; an empty save does the same.</span>
          <MarkdownEditor value={draft} onChange={setDraft} minHeight={320} placeholder="Write this section — markdown supported…" />
        </div>
      ) : (
        <div className="phd-rich" style={{ padding: ".85rem 1rem", fontSize: ".85rem" }}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(markdown) }} />
      )}
    </div>
  );
}
