"use client";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ProjectContents } from "@/lib/projectContents";
import { toast } from "../Toaster";
import { CopyButton } from "../ui/CopyButton";
import { Dialog } from "../ui/Dialog";
import { LoadFailed } from "../ui/LoadFailed";
import { Spinner } from "../ui/Spinner";
import { getJson, useFetched } from "../ui/useFetched";
import { deed, result, takeOut, thingsIn, unlinkCommand, type Fate, type Member } from "./disconnect";

/*
  Overview → Connected projects: takes one project or several out of the group, for example because the wrong folder was
  linked (#card1716). It says what is in each one, and asks what becomes of it. It is mounted for each opening.

  >>> RULE: the page cannot reach a computer. A folder stays linked until somebody runs `phd unlink` in it, so the dialog names
  the folders at the end, and closes by itself only when there are none.
  >>> RULE: nothing is deleted before the person could see what is in it. To disconnect, nobody has to wait for the numbers.
*/

export interface Connected extends Member { ref: string | null; role: string | null }
type Done = Member & { fate: Fate; /** Null: nobody knows. */ folders: ProjectContents["folders"] | null };
type Answer = { data: ProjectContents | null; status: number; busy: boolean };

/** What is in the projects that were ticked. Each is asked about once, and again after an answer that did not come. */
function useContents() {
  const [answers, setAnswers] = useState<Partial<Record<string, Answer>>>({});
  const asked = useRef(new Map<string, Promise<ProjectContents | null>>());
  const ask = useCallback((id: string) => {
    const before = asked.current.get(id);
    if (before) return before;
    setAnswers((all) => (all[id] ? { ...all, [id]: { ...all[id], busy: true } } : all));
    const answer = getJson<ProjectContents>(`/api/projects/${id}/contents`).then(({ data, status }) => {
      if (!data) asked.current.delete(id);
      setAnswers((all) => ({ ...all, [id]: { data, status: status ?? 200, busy: false } }));
      return data;
    });
    asked.current.set(id, answer);
    return answer;
  }, []);
  return [answers, ask] as const;
}

/** One of the two answers to what happens with the projects. */
function Choice({ group, on, onPick, title, children }: { group: string; on: boolean; onPick: () => void; title: string; children: ReactNode }) {
  return (
    <label className="row is-clickable">
      <input type="radio" className="check" name={group} checked={on} onChange={onPick} />
      <span className="row-main"><span className="row-title">{title}</span><span className="meta">{children}</span></span>
    </label>
  );
}

const Command = ({ children }: { children: string }) => <code className="code">{children.replaceAll(" ", "\u00a0")}</code>;

/** What is left to do on the computers. Of a project whose folders nobody knows, it says the same without a list. */
function StillLinked({ projects }: { projects: Done[] }) {
  const linked = projects.filter((p) => p.folders?.length !== 0), kept = linked.filter((p) => p.fate === "keep"), deleted = linked.filter((p) => p.fate === "bin");
  const places = linked.flatMap(({ id, name, folders }) => (folders ?? []).map((f) => ({ ...f, id, name, command: unlinkCommand(f.path) }))), many = places.length > 1;
  if (!linked.length) return null;
  return (
    <>
      <p>{many ? "The folders stay on the computers as they are. To unlink them too, run" : "The folder stays on the computer as it is. To unlink it too, run"} <Command>phd unlink</Command> {many ? "in each one" : "in it"}.</p>
      {places.length > 0 && (
        <ul className="list card">
          {places.map(({ deviceId, computer, path, id, name, command }) => (
            <li key={`${deviceId} ${id}`} className="row">
              <span className="row-main"><span className="row-title">{path}</span><span className="row-meta"><span>{computer}</span><span>{name}</span></span></span>
              {command && <span className="row-end is-inline"><CopyButton text={command} label="Copy command" /></span>}
            </li>
          ))}
        </ul>
      )}
      {kept.length > 0 && <p className="meta">Until then, <Command>phd link --all</Command> can connect {kept.length > 1 ? "these projects" : kept[0].name} again.</p>}
      {deleted.length > 0 && <p className="meta">Until then, {many ? "the folder of a deleted project still points to it" : "the folder still points to the project"} in the Bin.</p>}
      <p className="meta">If phd does not know this command there, update it first: open <Link className="link" href="/connect">Connect</Link>.</p>
    </>
  );
}

export function DisconnectDialog({ groupId, projects, first, onClose, onChanged }: {
  groupId: string;
  /** The other projects of the group. They stay in the list as they were when the dialog opened. */
  projects: Connected[];
  /** The project whose button opened this. It is ticked. */
  first: string | null;
  onClose: () => void;
  /** The group is not what the page shows any more. `deleted`: neither is the list of projects. */
  onChanged: (deleted: boolean) => void;
}) {
  const [offered, setOffered] = useState(projects);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(first ? [first] : []));
  const [fate, setFate] = useState<Fate>("keep");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done[]>([]);
  /** How the last try ended. `why`: what it did not do. Null before the first one. */
  const [last, setLast] = useState<{ why: string[]; finished: boolean } | null>(null);
  const [answers, ask] = useContents();
  // Without an answer the days are not named. The choice does not depend on them.
  const days = useFetched<{ settings: { binRetentionDays: number } }>("/api/files/settings").data?.settings.binRetentionDays;
  const group = useId(), said = useRef<HTMLDivElement>(null);
  useEffect(() => { if (first) void ask(first); }, [first, ask]);
  // What was not done stands above the list. On a phone the button is far below it.
  useEffect(() => { if (last?.why.length) said.current?.scrollIntoView({ block: "nearest" }); }, [last]);
  // Closed while the requests run: they go on, and a message says how they ended.
  const away = useRef(false);
  useEffect(() => { away.current = false; return () => { away.current = true; }; }, []);

  const chosen = offered.filter((p) => picked.has(p.id)), many = chosen.length > 1;
  const unread = chosen.flatMap((p) => { const a = answers[p.id]; return a && !a.data ? [{ ...a, id: p.id }] : []; });

  function toggle(id: string) {
    if (!picked.has(id)) void ask(id);
    setPicked((now) => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next; });
  }
  function close() {
    onClose();
    if (last && !busy) onChanged(done.some((p) => p.fate === "bin"));
  }
  async function disconnect() {
    setBusy(true);
    const { out, again, why } = await takeOut(chosen, groupId, fate);
    const all = [...done, ...await Promise.all(out.map(async (p): Promise<Done> => ({ ...p, fate, folders: (await ask(p.id))?.folders ?? null })))];
    if (away.current || (!why.length && all.every((p) => p.folders?.length === 0))) {
      if (out.length) toast(result(out, fate), "success");
      for (const reason of why) toast(reason, "error");
      if (!away.current) onClose();
      onChanged(all.some((p) => p.fate === "bin"));
      return;
    }
    setDone(all);
    setLast({ why, finished: !again.length });
    setOffered((now) => now.filter((p) => again.includes(p) || !chosen.includes(p)));
    setPicked(new Set(again.map((p) => p.id)));
    setBusy(false);
  }

  return (
    <Dialog open onClose={close} title="Disconnect projects"
      footer={last?.finished ? <button key="close" type="button" className="btn btn-primary" autoFocus onClick={close}>Close</button> : (
        <>
          <button type="button" className={`btn ${fate === "bin" ? "btn-danger-solid" : "btn-primary"}`} onClick={() => void disconnect()}
            disabled={busy || !chosen.length || (fate === "bin" && !chosen.every((p) => answers[p.id]?.data))}>{deed(chosen.length, fate)}</button>
          <button type="button" className="btn" disabled={busy} onClick={close}>{last ? "Close" : "Cancel"}</button>
          {busy && <Spinner label="Disconnecting" />}
        </>
      )}>
      <div className="stack">
        <div ref={said} role="status" className={last ? "stack-sm" : "sr-only"}>
          {(["keep", "bin"] as const).map((f) => { const some = done.filter((p) => p.fate === f); return some.length > 0 && <p key={f}>{result(some, f)}</p>; })}
          {last?.why.map((reason, i) => <p key={i} className="notice">{reason}</p>)}
        </div>
        {!last?.finished && (
          <>
            <fieldset className="stack-sm" disabled={busy}>
              <legend className="label">Which projects?</legend>
              <ul className="list card">
                {offered.map((p, i) => {
                  const on = picked.has(p.id), answer = answers[p.id];
                  return (
                    <li key={p.id}>
                      <label className="row is-clickable">
                        <input type="checkbox" className="check" checked={on} data-autofocus={(first ? p.id === first : i === 0) || undefined} onChange={() => toggle(p.id)} />
                        <span className="row-main">
                          <span className="row-title">{p.name}</span>
                          <span className="row-meta">{p.ref && <span className="ref">#{p.ref}</span>}{p.role && <span>{p.role}</span>}</span>
                          {on && (answer?.data ? <span className="meta">{thingsIn(answer.data)}</span> : !answer && <Spinner label="Counting what is in it" />)}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {unread.length > 0 && (
                <LoadFailed what={unread.length > 1 ? "What is in the projects" : "What is in the project"} line stale={false} status={unread[0].status}
                  busy={unread.some((a) => a.busy)} onRetry={() => { for (const a of unread) void ask(a.id); }} />
              )}
            </fieldset>
            <fieldset className="stack-sm" disabled={busy}>
              <legend className="label">What happens to the {many ? "projects" : "project"}?</legend>
              <div className="list card">
                <Choice group={group} on={fate === "keep"} onPick={() => setFate("keep")} title={many ? "Keep the projects" : "Keep the project"}>
                  {many ? "They stay in Projects, each by itself, with their boards and pages." : "It stays in Projects by itself, with its board and pages."}
                </Choice>
                <Choice group={group} on={fate === "bin"} onPick={() => setFate("bin")} title={many ? "Delete the projects too" : "Delete the project too"}>
                  {many ? "They move" : "It moves"} to the Bin{days ? ` for ${days} days` : ""}. {many ? "One that you restore" : "If you restore it, it"} is connected again.
                  {chosen.some((p) => answers[p.id]?.data?.conversations) && " Conversations with Claude stay under Sessions."}
                </Choice>
              </div>
            </fieldset>
          </>
        )}
        {done.length ? <StillLinked projects={done} /> : <p className="hint">The folders on the computers stay as they are.</p>}
      </div>
    </Dialog>
  );
}
