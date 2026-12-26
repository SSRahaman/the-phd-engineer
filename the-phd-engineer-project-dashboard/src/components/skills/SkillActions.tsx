"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { failure, send } from "@/components/board/api";
import { ConfirmButton } from "@/components/ConfirmButton";
import { toast } from "@/components/Toaster";
import { Field } from "@/components/ui/Field";
import { SKILL_LIMITS } from "@/lib/skills/contract";
import { useRefresh } from "@/lib/useRefresh";

/*
  The buttons on the Skills screens. Each one is ONE request to a route that checks the caller
  again; the server page decides whether to show the button at all (`canPublish`).

  >>> RULE: publishing, rejecting and switching "on every device" are plain buttons — each can be
  taken back from the same screen. Deleting asks first (ConfirmButton), although it too can be
  undone for 30 days, because it stops every device from using the skill at once.
*/

function useAct() {
  const router = useRouter();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  async function act(method: "POST" | "PATCH" | "DELETE", url: string, body: unknown, done: string, what: string, open?: string) {
    setBusy(true);
    const reply = await send(method, url, body);
    setBusy(false);
    if (!reply.ok) { toast(failure(what, reply), "error"); return; }
    toast(done, "success");
    if (open) router.push(open);      // another page is read from the server as it opens
    else refresh();
  }
  return { busy, act };
}

const at = (name: string, rest = "") => `/api/skills/${encodeURIComponent(name)}${rest}`;

/** Publish one version: the waiting one, or an earlier one to go back to. */
export function PublishButton({ name, seq, label, back = false, primary = false }: { name: string; seq: number; label: string; back?: boolean; primary?: boolean }) {
  const { busy, act } = useAct();
  return (
    <button type="button" className={`btn btn-sm${primary ? " btn-primary" : ""}`} disabled={busy}
      onClick={() => void act("POST", at(name, "/publish"), { seq }, `${name} is now at ${label}. Devices with auto-sync enabled will pick up the change.`, `${label} was not published.`)}>
      {busy ? "Publishing…" : back ? "Go back to this" : "Publish"}
    </button>
  );
}

/** Turn a waiting version down. It stays in the list and can still be published later. */
export function RejectButton({ name, seq, label }: { name: string; seq: number; label: string }) {
  const { busy, act } = useAct();
  return (
    <button type="button" className="btn btn-sm" disabled={busy}
      onClick={() => void act("POST", at(name, "/reject"), { seq }, `${label} was rejected. Nothing changed for Claude or any device.`, `${label} was not rejected.`)}>
      {busy ? "Rejecting…" : "Reject"}
    </button>
  );
}

/** Bring a deleted skill back (possible for 30 days). */
export function RestoreSkill({ name }: { name: string }) {
  const { busy, act } = useAct();
  return (
    <button type="button" className="btn btn-sm" disabled={busy}
      onClick={() => void act("POST", at(name, "/restore"), undefined, `${name} is back.`, `${name} was not restored.`, `/skills/${name}`)}>
      {busy ? "Restoring…" : "Restore"}
    </button>
  );
}

/** A skill's own settings: its tags, whether every device gets it, and deleting it. */
export function SkillSettings({ name, tags, autoInstall }: { name: string; tags: string[]; autoInstall: boolean }) {
  const { busy, act } = useAct();
  const [text, setText] = useState(tags.join(", "));
  const next = [...new Set(text.split(/[,\s]+/).map((t) => t.trim().toLowerCase()).filter(Boolean))];
  const changed = next.join(",") !== tags.join(",");
  const bad = next.find((t) => !/^[a-z0-9][a-z0-9-]*$/.test(t) || t.length > SKILL_LIMITS.tagChars);
  const problem = bad ? `"${bad}" cannot be a tag. Use lower-case letters, digits and hyphens.`
    : next.length > SKILL_LIMITS.tagsMax ? `A skill takes up to ${SKILL_LIMITS.tagsMax} tags.` : undefined;

  return (
    <div className="stack">
      <label className="check-line">
        <input type="checkbox" checked={autoInstall} disabled={busy}
          onChange={(e) => void act("PATCH", at(name), { autoInstall: e.target.checked },
            e.target.checked ? `Auto-sync enabled for ${name}.` : `Devices no longer install ${name} by themselves. Where it is installed, it stays.`,
            "The setting was not changed.")} />
        Auto-sync to global Claude skills
      </label>
      <p className="hint">Signed-in devices download this skill and its published updates into <code>~/.claude/skills</code>. Turning this off keeps existing copies. Local edits stay on the device until you upload them.</p>
      <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); if (changed && !problem) void act("PATCH", at(name), { tags: next }, "Tags saved.", "The tags were not saved."); }}>
        <Field label="Tags" hint="Words to filter the library by, separated by commas." error={problem}>
          <input className="input" value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
        </Field>
        {changed && !problem && <div><button type="submit" className="btn btn-sm btn-primary" disabled={busy}>Save tags</button></div>}
      </form>
      <div>
        <ConfirmButton className="btn btn-sm btn-danger" disabled={busy} confirmLabel="Delete it"
          question={`Delete ${name}? Claude and every device stop getting it. It can be restored for ${SKILL_LIMITS.deletedDays} days.`}
          onConfirm={() => void act("DELETE", at(name), undefined, `${name} was deleted. It can be restored for ${SKILL_LIMITS.deletedDays} days from the Skills page.`, `${name} was not deleted.`, "/skills")}>
          Delete skill
        </ConfirmButton>
      </div>
    </div>
  );
}
