"use client";
import { useRef, useState, type ReactNode } from "react";
import type { WhenTaken } from "@/lib/fileName";
import { plural } from "@/lib/fmt";
import { toast } from "./Toaster";
import { failure, LIMIT_MS, type Reply } from "./board/api";
import { Dialog } from "./ui/Dialog";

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
interface Question { names: string[]; label: string; answer: (chosen: WhenTaken | null) => void }

async function ask<T>(url: string, init?: RequestInit): Promise<Reply<T>> {
  try {
    const res = await fetch(url, init), data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    return { ok: res.ok, status: res.status, data: res.ok ? data : null, error: res.ok ? null : data?.error ?? null };
  } catch { return { ok: false, status: 0, data: null, error: null }; }
}

/** `upload` sends the files one after the other and answers with what to tell the person, or null when nothing arrived. `question` belongs on the page. */
export function useUpload(): { upload: (files: File[], place: UploadPlace) => Promise<string | null>; question: ReactNode } {
  const [open, setOpen] = useState<Question | null>(null), last = useRef<Question | null>(null);
  /** One question at a time: files that are dropped while it is open take the place of the first ones. */
  function show(next: Question | null) { last.current?.answer(null); last.current = next; setOpen(next); }

  async function upload(files: File[], { label, nameOf, list, namesIn, to }: UploadPlace): Promise<string | null> {
    const names = files.map((f) => nameOf(f.name)), folder = await ask(list, { signal: AbortSignal.timeout(LIMIT_MS) });
    if (!folder.ok) { toast(folder.error || failure("Nothing was uploaded.", folder), "error"); return null; }
    const there = new Set(namesIn(folder.data)), taken = [...new Set(names.filter((n) => there.has(n)))];
    const chosen = !taken.length ? "both" : await new Promise<WhenTaken | null>((answer) => show({ names: taken, label, answer }));
    if (!chosen) return null;

    let uploaded = 0, replaced = 0;
    for (const [i, file] of files.entries()) {
      // "both" for a name that is free: somebody can have taken it since the question. And the second of two files with one name is another file.
      const how: WhenTaken = chosen === "replace" && there.has(names[i]) && names.indexOf(names[i]) === i ? "replace" : "both";
      const sent = await ask<{ replaced?: boolean }>(`${to(file.name)}&taken=${how}`, { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
      if (!sent.ok) { toast(sent.error || `${file.name} was not uploaded. Check the connection and try again.`, "error"); continue; }
      uploaded++;
      if (sent.data?.replaced) replaced++;
    }
    return uploaded ? `Uploaded ${plural(uploaded, "file")} to ${label}.${replaced ? ` The older ${replaced === 1 ? "one is" : "ones are"} in the Bin.` : ""}` : null;
  }

  const answer = (chosen: WhenTaken | null) => { last.current?.answer(chosen); show(null); };
  const one = open?.names.length === 1, shown = open?.names.slice(0, 8) ?? [];
  const question = (
    <Dialog open={!!open} onClose={() => answer(null)} title={one ? "This name is taken" : `${open?.names.length} names are taken`}
      footer={
        <>
          <button type="button" className="btn btn-primary" onClick={() => answer("replace")}>Replace</button>
          <button type="button" className="btn" onClick={() => answer("both")}>Keep both</button>
          <button type="button" className="btn" onClick={() => answer(null)}>Cancel</button>
        </>
      }>
      <div className="stack">
        <p>{one ? "There is already a file with this name" : "There are already files with these names"} in {open?.label}:</p>
        <ul className="bullets">{shown.map((n) => <li key={n} className="mono">{n}</li>)}</ul>
        {open && open.names.length > shown.length && <p className="muted">and {open.names.length - shown.length} more</p>}
        <p className="muted"><strong>Replace</strong> puts the older {one ? "file" : "files"} into the Bin. <strong>Keep both</strong> adds a number to the name of {one ? "the new file" : "each new file"}.</p>
      </div>
    </Dialog>
  );
  return { upload, question };
}
