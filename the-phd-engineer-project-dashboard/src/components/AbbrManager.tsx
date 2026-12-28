"use client";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { refusal, send as request } from "./board/api";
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
  const [busy, setBusy] = useState(false);

  async function send(url: string, method: "POST" | "DELETE", body?: unknown) {
    const reply = await request(method, url, body), gone = method === "DELETE" && reply.status === 404;      // deleted before: as this person wanted
    if (!reply.ok && !gone) { toast(refusal("That was not saved.", reply), "error"); return false; }
    invalidateAbbrCache();
    reload();
    return true;
  }
  async function add() {
    if (!key.trim() || !value.trim()) return;
    setBusy(true);
    const added = await send("/api/abbreviations", "POST", { key: key.trim(), value: value.trim() });
    setBusy(false);
    if (added) { setKey(""); setValue(""); }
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
        <div><button type="submit" className="btn btn-primary" disabled={busy} aria-disabled={!key.trim() || !value.trim() || undefined}><Plus size={14} aria-hidden /> {busy ? "Adding" : "Add abbreviation"}</button></div>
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
