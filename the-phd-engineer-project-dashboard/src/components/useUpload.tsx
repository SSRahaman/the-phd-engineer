"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { asSeen, type WhenTaken } from "@/lib/fileName";
import { plural } from "@/lib/fmt";
import { toast } from "./Toaster";
import { failure, type Reply } from "./board/api";
import { Dialog } from "./ui/Dialog";
import { getJson } from "./ui/useFetched";

/*
  Uploading files into a folder, of the Drive or of a project's assets.

  >>> RULE: no file takes the place of another one without a question (#card1581). It is asked once, before the first file is
  sent: a question in the middle of twenty files stops the rest, and whoever has left the desk comes back to half an upload.
  So the page looks into the folder first, and asks for the names that the server will give (`lib/fileName.ts`).
*/

/** Where the files go. */
export interface UploadPlace {
  /** What the person calls it, such as "Designs". */
  label: string;
  /** The name the server gives a file. */
  nameOf: (given: string) => string;
  /** The address that lists the folder, and the names of the files in its answer. */
  list: string;
  namesIn: (answer: unknown) => string[];
  /** The address that takes a file of this name. */
  to: (name: string) => string;
}
/** `null` is Cancel. "left": the page is gone, and the person has not answered. */
type Answer = WhenTaken | "left" | null;
/** `given`: the name as the person knows it. `name`: the one that the server makes of it, and that is taken. */
interface Question { taken: { given: string; name: string }[]; label: string; answer: (chosen: Answer) => void }

/** "a.png, b.png, c.png and 27 more were": fifty names do not fit into a message. */
const these = (names: string[]) => `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""} ${names.length === 1 ? "was" : "were"}`;

/** Sends one file. No time limit: a large one takes minutes on a slow line. */
async function sendFile(url: string, file: File): Promise<Reply<{ replaced?: boolean }>> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
    const data = (await res.json().catch(() => null)) as { replaced?: boolean; error?: string } | null;
    return { ok: res.ok, status: res.status, data: res.ok ? data : null, error: res.ok ? null : data?.error ?? null };
  } catch { return { ok: false, status: 0, data: null, error: null }; }
}

/**
 * `upload` sends the files one after the other and answers with what to tell the person, or null when nothing arrived.
 * `question` belongs on the page, which also says while `busy` that files are on their way.
 */
export function useUpload(): { upload: (files: File[], place: UploadPlace) => Promise<string | null>; question: ReactNode; busy: boolean } {
  const [open, setOpen] = useState<Question | null>(null), [waiting, setWaiting] = useState(0);
  const turn = useRef<Promise<unknown>>(Promise.resolve()), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  useEffect(() => () => open?.answer("left"), [open]);     // after an answer this does nothing: the first one counts
  /**
   * One selection after the other. >>> WHY: people drop once more when a slow line makes them wait. Side by side, the second
   * question took the place of the first, whose files were gone without a word, and of two versions the older could win.
   */
  function upload(files: File[], place: UploadPlace): Promise<string | null> {
    setWaiting((n) => n + 1);
    const mine = turn.current.then(() => send(files, place)).finally(() => setWaiting((n) => n - 1));
    turn.current = mine;
    return mine;
  }

  async function send(files: File[], { label, nameOf, list, namesIn, to }: UploadPlace): Promise<string | null> {
    const names = files.map((f) => nameOf(f.name)), folder = await getJson<unknown>(list, "no-store");
    if (folder.status !== null) { toast(failure("Nothing was uploaded.", { ok: false, error: null, ...folder }), "error"); return null; }
    // The second of two files with one name is another file: nobody is asked about it, and it gets a number.
    const there = new Set(namesIn(folder.data)), asked = [...files.keys()].filter((i) => there.has(names[i]) && names.indexOf(names[i]) === i);
    const chosen = !asked.length ? "both" : !here.current ? "left"
      : await new Promise<Answer>((answer) => setOpen({ taken: asked.map((i) => ({ given: files[i].name, name: names[i] })), label, answer }));
    if (chosen === "left") toast(`${these(files.map((f) => f.name))} not uploaded to ${label}: a name is taken there. Open the folder and upload again to choose what happens.`, "warning");
    if (!chosen || chosen === "left") return null;

    // One message for each reason, after the last file: the page shows four messages at most.
    const failed = new Map<string, string[]>();
    let uploaded = 0, replaced = 0;
    for (const [i, file] of files.entries()) {
      // "both" for a name that is free: somebody can have taken it since the question.
      const sent = await sendFile(`${to(file.name)}&taken=${chosen === "replace" && asked.includes(i) ? "replace" : "both"}`, file);
      if (!sent.ok) {
        const why = sent.error ? `: ${sent.error}` : ". Check the connection and try again.";
        failed.set(why, [...(failed.get(why) ?? []), file.name]);
        continue;
      }
      uploaded++;
      if (sent.data?.replaced) replaced++;
    }
    for (const [why, missing] of failed) toast(`${these(missing)} not uploaded${why}`, "error");
    return uploaded ? `Uploaded ${plural(uploaded, "file")} to ${label}.${replaced ? ` The older ${replaced === 1 ? "one is" : "ones are"} in the Bin.` : ""}` : null;
  }

  const answer = (chosen: WhenTaken | null) => { open?.answer(chosen); setOpen(null); };
  const one = open?.taken.length === 1, shown = open?.taken.slice(0, 8) ?? [];
  const question = (
    <Dialog open={!!open} onClose={() => answer(null)} title={one ? "This name is taken" : `${open?.taken.length} names are taken`}
      footer={
        <>
          <button type="button" className="btn btn-primary" onClick={() => answer("replace")}>Replace</button>
          <button type="button" className="btn" onClick={() => answer("both")}>Keep both</button>
          <button type="button" className="btn" onClick={() => answer(null)}>Cancel</button>
        </>
      }>
      <div className="stack">
        <p>{one ? "There is already a file with this name" : "There are already files with these names"} in {open?.label}:</p>
        <ul className="bullets">{shown.map(({ given, name }) => <li key={name} className="mono">{given}{asSeen(given) !== name && <span className="muted">, here called {name}</span>}</li>)}</ul>
        {open && open.taken.length > shown.length && <p className="muted">and {open.taken.length - shown.length} more</p>}
        <p className="muted"><strong>Replace</strong> puts the older {one ? "file" : "files"} into the Bin. <strong>Keep both</strong> adds a number to the name of {one ? "the new file" : "each new file"}.</p>
      </div>
    </Dialog>
  );
  return { upload, question, busy: waiting > 0 && !open };
}
