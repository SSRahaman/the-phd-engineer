"use client";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ConfirmButton } from "./ConfirmButton";
import { invalidateAbbrCache } from "./RichEditor";
import { toast } from "./Toaster";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";

/*
  Abbreviations — what `$key` expands to in every rich-text box. `$now` and `$today` are built in.
*/

interface Abbr { id: string; key: string; value: string }

export function AbbrManager() {
  const { data, failed, reload } = useFetched<Abbr[]>("/api/abbreviations");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");

  async function send(url: string, method: string, body?: unknown) {
    const res = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
    if (!res?.ok) {
      const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
      toast(why || "That was not saved. Check the connection and try again.", "error");
      return false;
    }
    invalidateAbbrCache();
    reload();
    return true;
  }
  async function add() {
    if (!key.trim() || !value.trim()) return;
    if (await send("/api/abbreviations", "POST", { key: key.trim(), value: value.trim() })) { setKey(""); setValue(""); }
  }

  const list = data ?? [];
  return (
    <div className="stack">
      <form className="panel stack form-narrow" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div className="field-grid">
          <Field label="Key" hint="Letters, digits and underscores. Typed after a $ sign.">
            <input className="input mono" value={key} onChange={(e) => setKey(e.target.value.replace(/[^A-Za-z0-9_]/g, ""))} />
          </Field>
          <Field label="Expands to">
            <input className="input" value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
        </div>
        <div><button type="submit" className="btn btn-primary" disabled={!key.trim() || !value.trim()}><Plus size={14} aria-hidden /> Add abbreviation</button></div>
      </form>

      {data === undefined && <Spinner label="Loading the abbreviations" />}
      {failed && <LoadFailed what="The abbreviations" {...failed} />}
      {data?.length === 0 && <p className="muted">No abbreviations yet.</p>}
      {list.length > 0 && (
        <ul className="list card">
          {list.map((a) => (
            <li key={a.id} className="row">
              <span className="row-main">
                <span className="row-title mono">${a.key}</span>
                <span className="row-meta truncate">{a.value}</span>
              </span>
              <span className="row-end is-inline">
                <ConfirmButton className="icon-btn" aria-label={`Delete $${a.key}`} question={`Delete $${a.key}?`} confirmLabel="Delete" onConfirm={() => void send(`/api/abbreviations/${a.id}`, "DELETE")}><Trash2 size={14} /></ConfirmButton>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
