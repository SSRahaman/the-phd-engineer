"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { humanBytes } from "@/lib/fmt";
import { toast } from "@/components/Toaster";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Spinner } from "@/components/ui/Spinner";
import { SKILL_LIMITS, type SkillCommitResult } from "@/lib/skills/contract";
import { commitMessage } from "./skillView";

/*
  Add a skill, or a new version of one, from a .zip of its folder.

  >>> RULE: the .zip goes to the server as it is (one request, at most 32 MB). The server reads it,
  refuses anything unsafe, and stores each file once by its SHA-256 — a file the library already
  holds is not stored again. A refused .zip leaves nothing behind.
  >>> A person's own upload is published at once UNLESS it holds something to look at first
  (allowed-tools, hooks, a command that runs on load, what looks like a secret). The toast says which.
  >>> A skill larger than one request is sent in parts through an upload session (design §3); the
  dialog says so instead of failing halfway.
*/
export function AddSkill({ into, label = "Add skill", className = "btn btn-primary" }: {
  /** set on a skill's own page: the .zip becomes a new version of THIS skill */
  into?: string;
  label?: string;
  className?: string;
}) {
  const router = useRouter();
  const picker = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function choose(f: File | undefined) {
    setProblem(null);
    if (!f) return;
    if (!/\.zip$/i.test(f.name)) { setFile(null); setProblem("Choose a .zip file: the skill's folder, zipped, with SKILL.md inside."); return; }
    if (f.size > SKILL_LIMITS.zipBytes) { setFile(null); setProblem(`This .zip is ${humanBytes(f.size)}. One upload takes up to ${humanBytes(SKILL_LIMITS.zipBytes)}; a larger skill is sent in parts with phd skills push from a terminal.`); return; }
    setFile(f);
  }
  function close() { if (busy) return; setOpen(false); setFile(null); setNote(""); setProblem(null); }

  async function add() {
    if (!file) return;
    setBusy(true);
    setProblem(null);
    const q = new URLSearchParams();
    if (into) q.set("name", into);
    if (note.trim()) q.set("note", note.trim());
    let res: Response;
    try {
      res = await fetch(`/api/skills/import${q.size ? `?${q}` : ""}`, { method: "POST", headers: { "content-type": "application/zip" }, body: file });
    } catch {
      setBusy(false);
      setProblem("The server could not be reached. Check the connection and try again.");
      return;
    }
    const data = (await res.json().catch(() => null)) as (SkillCommitResult & { error?: string; path?: string; reasons?: string[] }) | null;
    setBusy(false);
    if (!res.ok || !data) {
      // The server's own sentence says what is wrong with THIS .zip (a missing SKILL.md, an unsafe path, the size).
      setProblem(`${data?.error ?? "The skill was not added."}${data?.path ? ` (${data.path})` : ""}`);
      return;
    }
    const said = commitMessage(data);
    toast(said.text, said.type);
    setOpen(false); setFile(null); setNote("");
    router.push(`/skills/${data.skill.name}`);
    router.refresh();
  }

  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}><Upload size={14} aria-hidden /> {label}</button>
      <Dialog open={open} onClose={close} title={into ? `New version of ${into}` : "Add a skill"}
        footer={<>
          <button type="button" className="btn btn-primary" disabled={!file || busy} onClick={() => void add()}>{busy ? "Adding…" : into ? "Add version" : "Add skill"}</button>
          <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
        </>}>
        <div className="stack">
          <div className={`dropzone${over ? " is-over" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); choose(e.dataTransfer.files[0]); }}>
            {busy ? <Spinner label="Reading the .zip and storing its files" /> : file
              ? <span><span className="mono">{file.name}</span> · {humanBytes(file.size)}</span>
              : <span>Drop the skill&apos;s folder here as a .zip, with SKILL.md inside. Up to {humanBytes(SKILL_LIMITS.zipBytes)}.</span>}
            <button type="button" className="btn btn-sm" disabled={busy} data-autofocus onClick={() => picker.current?.click()}>{file ? "Choose another" : "Choose a .zip"}</button>
            <input ref={picker} type="file" hidden accept=".zip,application/zip" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
          <Field label="What changed" hint="One line, shown beside the version. Optional.">
            <input className="input" value={note} maxLength={SKILL_LIMITS.noteChars} disabled={busy} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {problem && <p className="field-error" role="alert">{problem}</p>}
        </div>
      </Dialog>
    </>
  );
}
