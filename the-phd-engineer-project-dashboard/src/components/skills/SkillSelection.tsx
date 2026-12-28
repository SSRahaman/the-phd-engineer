"use client";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useRefresh } from "@/lib/useRefresh";
import { failure, send } from "../board/api";
import { toast } from "../Toaster";
import { keepFocus } from "../ui/keepFocus";

const Selection = createContext<{ selected: Set<string>; busy: boolean; toggle: (name: string) => void } | null>(null);

export function SkillMark({ name }: { name: string }) {
  const selection = useContext(Selection);
  if (!selection) return null;
  return <label className="row-check check-line">
    <input type="checkbox" aria-label={`Select ${name}`} disabled={selection.busy}
      checked={selection.selected.has(name)} onChange={() => selection.toggle(name)} />
  </label>;
}

export function SkillSelection({ names, children }: { names: string[]; children: ReactNode }) {
  const refresh = useRefresh();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  if (!names.length) return children;
  const chosen = names.filter(n => selected.has(n));
  const all = chosen.length === names.length;

  function toggle(name: string) {
    setSelected(previous => {
      const next = new Set(previous);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  }

  async function change(autoInstall: boolean) {
    if (busy || !chosen.length) return;
    setBusy(true);
    const result = await send<{ changed: number; failed: string[] }>("PATCH", "/api/skills", { names: chosen, autoInstall });
    setBusy(false);
    if (!result.ok || !result.data) { toast(failure("Could not change auto-sync.", result), "error"); return; }
    const { failed, changed } = result.data;
    setSelected(new Set(failed));
    const message = `Auto-sync ${autoInstall ? "enabled" : "disabled"} for ${changed} skill${changed === 1 ? "" : "s"}.`;
    if (failed.length) toast(`${message} ${failed.length} could not be saved. Retry the remaining selection.`, "error");
    else toast(changed ? message : "All selected skills already had this setting.", "success");
    refresh();
  }

  return (
    <Selection.Provider value={{ selected, toggle, busy }}>
      <div className="list-head" role="group" aria-label="Skill auto-sync">
        <label className="check-line">
          <input type="checkbox" checked={all} disabled={busy}
            ref={input => { if (input) input.indeterminate = !all && chosen.length > 0; }}
            onChange={() => setSelected(new Set(all ? [] : names))} />
          Select all shown ({names.length})
        </label>
        <span className="meta" role="status">{busy ? "Saving…" : `${chosen.length} selected`}</span>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} aria-disabled={!chosen.length || undefined} onClick={() => change(true)}>Enable auto-sync</button>
        <button type="button" className="btn btn-sm" disabled={busy} aria-disabled={!chosen.length || undefined} onClick={() => change(false)}>Disable auto-sync</button>
        {!!chosen.length && <button type="button" className="btn btn-sm" disabled={busy} onClick={(e) => { keepFocus(e.currentTarget); setSelected(new Set()); }}>Clear</button>}
      </div>
      {children}
    </Selection.Provider>
  );
}
