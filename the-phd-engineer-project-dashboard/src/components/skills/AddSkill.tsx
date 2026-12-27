"use client";
import { useFileDrop } from "@/components/ui/useFileDrop";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { humanBytes } from "@/lib/fmt";
import { toast } from "@/components/Toaster";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Spinner } from "@/components/ui/Spinner";
import { SKILL_LIMITS } from "@/lib/skills/contract";
import { planImport, uploadSkill, UploadError, type FolderPlan, type LeftOut, type PickedFile, type UploadProgress } from "@/lib/skills/clientUpload";
import { collectDropped, filesOfPicker } from "./readDrop";
import { unpackForUpload } from "@/lib/skills/browserZip";
import { ZipError } from "@/lib/skills/zip";
import { commitMessage } from "./skillView";

/*
  Add a skill, or a new version of one: drop its FOLDER, or a .zip of it.

  >>> RULE: a folder is checked here before anything is sent (is there a SKILL.md, is it valid,
  what is left out) and then sent file by file through an upload session: each file is hashed in
  the browser, and only the files the library does not hold yet travel — a large one in 8 MB parts,
  or straight to the bucket when the server hands out a signed address. So a folder has no size
  limit of its own by default, and a second upload of a big skill sends
  only what changed. The rules live in lib/skills/clientUpload.ts; this file is the screen.
  A ZIP is checked locally, then uses the same upload path as a selected folder.
  >>> The OWNER's own upload is published at once UNLESS it holds something to look at first
  (allowed-tools, hooks, a command that runs on load, what looks like a secret). A team member's
  is an update request that waits for the owner. The toast says which, in the words that fit
  whoever is looking (`owner`); the SERVER decides, this screen only reports.
  >>> RESTRICTION: while files are on their way, Esc and a click outside do NOT close the dialog —
  a stray key press must not throw away a long upload. "Cancel upload" stops it on purpose, and the
  server then deletes what had arrived.
*/

type OkPlan = Extract<FolderPlan, { ok: true }>;
type Picked = { plan: OkPlan };

const LEFT_OUT_SHOWN = 4;

function leftOutText(list: readonly LeftOut[]): string {
  const shown = list.slice(0, LEFT_OUT_SHOWN).map((l) => `${l.path} (${l.why})`).join(", ");
  return `Left out: ${shown}${list.length > LEFT_OUT_SHOWN ? ` and ${list.length - LEFT_OUT_SHOWN} more` : ""}.`;
}

function progressText(p: UploadProgress): string {
  if (p.phase === "reading") return `Reading the files: ${humanBytes(p.doneBytes)} of ${humanBytes(p.totalBytes)}`;
  if (p.phase === "finishing") return "Storing the version";
  const held = p.filesHeld ? ` ${p.filesHeld} already in the library.` : "";
  if (!p.filesToSend) return `Nothing to send.${held}`;
  return `Sending ${p.filesToSend} ${p.filesToSend === 1 ? "file" : "files"}: ${humanBytes(p.doneBytes)} of ${humanBytes(p.totalBytes)}.${held}`;
}

export function AddSkill({ into, label = "Add skill", className = "btn btn-primary", owner = true }: {
  /** set on a skill's own page: what is dropped becomes a new version of THIS skill */
  into?: string;
  label?: string;
  className?: string;
  /** is the person looking the owner? Only words depend on it: the SERVER decides what is published. */
  owner?: boolean;
}) {
  const router = useRouter();
  const zipPicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement | null>(null);
  const stop = useRef<AbortController | null>(null);
  const shownAt = useRef(0);
  const shownPhase = useRef<UploadProgress["phase"] | null>(null);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [leftOut, setLeftOut] = useState<LeftOut[]>([]);
  const [original, setOriginal] = useState<PickedFile[]>([]);
  const [generated, setGenerated] = useState<string | null>(null);
  const [wrapped, setWrapped] = useState(false);
  const ticket = useRef(0);
  const [note, setNote] = useState("");
  const [looking, setLooking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [problems, setProblems] = useState<string[]>([]);

  // Leaving the page mid-upload stops it; the server deletes the session.
  useEffect(() => () => stop.current?.abort(), []);

  function clear() {
    ticket.current++;
    setLooking(false); setPicked(null); setLeftOut([]); setProblems([]); setProgress(null);
    setOriginal([]); setGenerated(null); setWrapped(false);
  }
  function close() { if (busy) return; setOpen(false); clear(); setNote(""); }

  async function takeZip(f: File) {
    clear();
    const id = ticket.current;
    setLooking(true);
    try {
      const files = await unpackForUpload(f);
      if (id === ticket.current) await takeFiles(files);
    } catch (error) {
      if (id !== ticket.current) return;
      const why = error instanceof ZipError ? error.message : "This browser could not unpack the archive.";
      setProblems([why + " You can extract a trusted archive on your computer and choose the folder instead."]);
      setLooking(false);
    }
  }
  async function takeFiles(files: PickedFile[], reference = false, name?: string) {
    if (name === undefined) clear();
    else {
      ticket.current++;
      setGenerated(name); setPicked(null); setProblems([]);
    }
    if (files.length === 1 && !files[0].path.includes("/") && files[0].file instanceof File && /\.zip$/i.test(files[0].file.name)) return takeZip(files[0].file);
    const id = ticket.current;
    setOriginal(files);
    setLooking(true);
    try {
      const result = await planImport(files, { into, reference, name });
      if (id !== ticket.current) return;
      const plan = result.plan;
      setLeftOut(plan.leftOut);
      if (result.generated) {
        setGenerated(result.name ?? "");
        setWrapped(!!result.wrapped);
      }
      if (plan.ok) setPicked({ plan });
      else setProblems(plan.reasons);
    } catch {
      if (id === ticket.current) setProblems(["These files could not be read. Choose the folder again."]);
    } finally {
      if (id === ticket.current) setLooking(false);
    }
  }
  const { over, handlers } = useFileDrop({ folder: onDrop }, busy || looking);
  function onDrop(data: DataTransfer) {
    // The entries must be taken out of the event before the first await (see readDrop.ts).
    clear();
    const id = ticket.current;
    const read = collectDropped(data);
    setLooking(true);
    void read()
      .then((d) => { if (id === ticket.current) return d.zip ? takeZip(d.zip) : takeFiles(d.files); })
      .catch(() => { if (id === ticket.current) setProblems(["What was dropped could not be read. Use Choose a folder instead."]); })
      .finally(() => { if (id === ticket.current) setLooking(false); });
  }

  function finish(name: string, text: string, type: "success" | "info") {
    toast(text, type);
    setOpen(false); clear(); setNote("");
    router.push(`/skills/${name}`);
  }

  async function addFolder(plan: OkPlan) {
    const ctl = new AbortController();
    stop.current = ctl;
    shownPhase.current = null;
    try {
      const out = await uploadSkill({
        name: plan.name, note, files: plan.files, signal: ctl.signal,
        onProgress: (p) => {
          // At most ten updates a second, and always the first of a new phase: thousands of small
          // files would otherwise redraw the dialog thousands of times.
          const now = Date.now();
          if (p.phase === shownPhase.current && now - shownAt.current < 100) return;
          shownPhase.current = p.phase;
          shownAt.current = now;
          setProgress(p);
        },
      });
      if (out.unchanged) { finish(out.skill.name, `${out.skill.name} already holds exactly these files. Nothing changed.`, "info"); return; }
      const said = commitMessage(out.result, owner);
      const sent = out.heldFiles > 0 ? ` ${out.sentFiles} of ${plan.files.length} files had to be sent; the library held the rest.` : "";
      finish(out.result.skill.name, said.text + sent, said.type);
    } catch (e) {
      setProgress(null);
      setProblems([e instanceof UploadError ? e.message : "The upload stopped unexpectedly. Nothing was added; try again."]);
    } finally {
      stop.current = null;
    }
  }

  async function add() {
    if (!picked || busy) return;
    setBusy(true);
    setProblems([]);
    try {
      await addFolder(picked.plan);
    } finally {
      setBusy(false);
    }
  }

  const sending = busy && !!picked;
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}><Upload size={14} aria-hidden /> {label}</button>
      <Dialog open={open} onClose={close} title={into ? `New version of ${into}` : "Add a skill"}
        footer={<>
          <button type="button" className="btn btn-primary" disabled={!picked || busy || looking} onClick={() => void add()}>{busy ? "Adding…" : into ? "Add version" : "Add skill"}</button>
          {sending
            ? <button type="button" className="btn" onClick={() => stop.current?.abort()}>Cancel upload</button>
            : <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>}
        </>}>
        <div className="stack">
          <div className={`dropzone${over ? " is-over" : ""}`}
            {...handlers}>
            {sending && progress ? (
              <div className="stack-sm" role="status" aria-live="polite">
                <span>{progressText(progress)}</span>
                <progress className="meter" max={Math.max(1, progress.totalBytes)} value={progress.phase === "finishing" ? Math.max(1, progress.totalBytes) : progress.doneBytes} aria-label="Upload progress" />
              </div>
            ) : busy ? <Spinner label="Starting the upload" />
              : looking ? <Spinner label="Reading the folder" />
              : picked ? (
                <span className="stack-sm">
                  <span><span className="mono">{picked.plan.name}</span> · {picked.plan.files.length.toLocaleString("en-US")} {picked.plan.files.length === 1 ? "file" : "files"} · {humanBytes(picked.plan.bytes)}</span>
                  <span className="hint">{picked.plan.description}</span>
                </span>
              ) : <span>Drop a whole folder or a ZIP here. Subfolders stay together in one skill. If there is no SKILL.md, we create one for you.</span>}
            {!busy && !looking && (
              <span className="cluster">
                <button type="button" className="btn btn-sm" data-autofocus onClick={() => folderPicker.current?.click()}>{picked ? "Choose another folder" : "Choose a folder"}</button>
                <button type="button" className="btn btn-sm" onClick={() => zipPicker.current?.click()}>Choose a .zip</button>
              </span>
            )}
            <input ref={zipPicker} type="file" hidden accept=".zip,application/zip" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void takeZip(f); }} />
            {/* `webkitdirectory` is what makes a file input pick a whole folder; React's types do not know the attribute, so it is set on the element. */}
            <input ref={(el) => { folderPicker.current = el; el?.setAttribute("webkitdirectory", ""); }} type="file" hidden multiple
              onChange={(e) => { const files = filesOfPicker(e.target.files); e.target.value = ""; if (files.length) void takeFiles(files); }} />
          </div>
          {generated !== null && (
            <div className="stack-sm">
              {!into && <Field label="Skill name" hint="Use a unique name. Reusing a name adds a version to that skill.">
                <input className="input" value={generated} disabled={busy} maxLength={64} onChange={(e) => void takeFiles(original, true, e.target.value)} />
              </Field>}
              <p className="hint">A new SKILL.md will describe this folder. {wrapped ? "The original files stay together under source/." : "The original files keep their folder layout."} Your local files stay unchanged.</p>
            </div>
          )}
          {problems.length > 0 && (
            <div className="stack-sm">
              <div className="stack-sm" role="alert">{problems.map((p) => <p key={p} className="field-error">{p}</p>)}</div>
              {generated === null && original.length > 0 && !busy && <>
                <p className="hint">Or leave your files as they are. The app then makes a new SKILL.md, and your files go under source/ in the copy.</p>
                <div><button type="button" className="btn" onClick={() => void takeFiles(original, true)}>Keep original files and create a new SKILL.md</button></div>
              </>}
            </div>
          )}
          <p className="hint">Check for private data first. Git history, installed packages, environment files and system files are skipped. For very large uploads, choose the folder and keep this tab open.</p>
          {leftOut.length > 0 && !busy && <p className="hint">{leftOutText(leftOut)}</p>}
          <Field label="What changed" hint="One line, shown beside the version. Optional.">
            <input className="input" value={note} maxLength={SKILL_LIMITS.noteChars} disabled={busy} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      </Dialog>
    </>
  );
}
