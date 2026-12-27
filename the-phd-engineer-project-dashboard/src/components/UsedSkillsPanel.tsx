"use client";
import { useState } from "react";
import { PROMPT_SKILLS_MAX, leftOut, promptSkillNames, type LeftOut, type PromptSkills } from "@/lib/skills/refs";
import type { UsedSkills } from "@/lib/skills/used";
import { failure, send } from "./board/api";
import { toast } from "./Toaster";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";

/*
  The skills Claude used in this project and those that fit its stack, on the Prompt tab. The project's prompt names them,
  so the next session reads them before the work.

  >>> RULE: a skill the prompt does not name says so, and why (#card1564). It stood here like the others, and the person
  took it for one that Claude reads.

  >>> A removed skill stays in view with "Add back". Claude may use it again, and a name that came
  back by itself would undo the person's choice.
*/

const LEFT_OUT: Record<LeftOut, string> = {
  unpublished: "Not in the prompt: the skills library has no published skill with this name",
  full: `Not in the prompt: it names ${PROMPT_SKILLS_MAX} skills at most. To make room, remove another one here or in the text`,
};

/** `text`: the prompt as it would be copied now. The skills it names itself come first. */
export function UsedSkillsPanel({ projectId, text, known, onChange }: { projectId: string; text: string; known: PromptSkills; onChange: () => void }) {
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

  const used = data?.skills.map((s) => s.name) ?? [], removed = data?.removed ?? [];
  const guessed = known.stack.filter((name) => known.published.includes(name) && !used.includes(name) && !removed.includes(name));
  const named = promptSkillNames(text, { ...known, used, removed });
  const row = (name: string, shown: boolean, fits = false) => {
    const why = shown && leftOut(name, named, known.published);
    return (
      <li key={name} className="row">
        <span className="row-main">
          <span className="row-title mono">{name}</span>
          {(fits || why || !shown) && <span className="row-meta">
            {fits && <span>Fits the stack</span>}
            {why && <span>{LEFT_OUT[why]}</span>}
            {!shown && <span>{named.includes(name) ? "Removed here, but the text of the prompt names it" : "Removed from the prompt"}</span>}
          </span>}
        </span>
        <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${shown ? "Remove" : "Add back"} ${name}`} onClick={() => void show(name, !shown)}>{shown ? "Remove" : "Add back"}</button>
      </li>
    );
  };

  return (
    <section className="panel" aria-labelledby="prompt-skills">
      <header className="panel-header"><h2 id="prompt-skills" className="section-title">Skills used in this project</h2></header>
      {failed && <LoadFailed what="The skills" line {...failed} />}
      {data === undefined ? <Spinner label="Loading the skills" />
        : data === null ? null
        : used.length + removed.length + guessed.length === 0 ? <p className="muted">When Claude uses a skill in this project, it is listed here and named in the prompt.</p>
        : <ul className="list">{used.map((name) => row(name, true))}{guessed.map((name) => row(name, true, true))}{removed.map((name) => row(name, false))}</ul>}
    </section>
  );
}
