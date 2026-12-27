"use client";
import { useState } from "react";
import type { UsedSkills } from "@/lib/skills/used";
import { failure, send } from "./board/api";
import { toast } from "./Toaster";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";

/*
  The skills Claude used in this project and those that fit its stack, on the Prompt tab. Each is named in the project's prompt,
  so the next session reads it before the work.

  >>> A removed skill stays in view with "Add back". Claude may use it again, and a name that came
  back by itself would undo the person's choice.
*/

/** `fitting`: the published skills that fit the project's stack. They are in the prompt too, so they can be removed here too. */
export function UsedSkillsPanel({ projectId, fitting, onChange }: { projectId: string; fitting: string[]; onChange: () => void }) {
  const url = `/api/projects/${projectId}/skills`;
  const { data, failed, reload } = useFetched<UsedSkills>(url);
  const [busy, setBusy] = useState(false);

  async function show(name: string, shown: boolean) {
    setBusy(true);
    const reply = await send("POST", url, { name, shown });
    setBusy(false);
    if (!reply.ok) { toast(failure(shown ? "The skill was not added back." : "The skill was not removed.", reply), "error"); return; }
    reload();
    onChange();   // the prompt above names these skills too
  }

  const listed = new Set([...(data?.skills.map((s) => s.name) ?? []), ...(data?.removed ?? [])]);
  const guessed = fitting.filter((name) => !listed.has(name));
  const row = (name: string, shown: boolean, why = "") => (
    <li key={name} className="row">
      <span className="row-main">
        <span className="row-title mono">{name}</span>
        {(why || !shown) && <span className="row-meta">{why || "Removed from the prompt"}</span>}
      </span>
      <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${shown ? "Remove" : "Add back"} ${name}`} onClick={() => void show(name, !shown)}>{shown ? "Remove" : "Add back"}</button>
    </li>
  );

  return (
    <section className="panel" aria-labelledby="prompt-skills">
      <header className="panel-header"><h2 id="prompt-skills" className="section-title">Skills used in this project</h2></header>
      {failed && <LoadFailed what="The skills" line {...failed} />}
      {data === undefined ? <Spinner label="Loading the skills" />
        : data === null ? null
        : listed.size + guessed.length === 0 ? <p className="muted">When Claude uses a skill in this project, it is listed here and named in the prompt.</p>
        : <ul className="list">{data.skills.map((s) => row(s.name, true))}{guessed.map((name) => row(name, true, "Fits the stack"))}{data.removed.map((name) => row(name, false))}</ul>}
    </section>
  );
}
