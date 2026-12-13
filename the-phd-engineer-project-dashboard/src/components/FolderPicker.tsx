"use client";
import { useState } from "react";
import { FolderOpen, FolderSearch, Check, TriangleAlert, Loader2, FileArchive } from "lucide-react";

/*
  Pick the folder a project lives in — three ways, because none of them works everywhere:

    · DROP the folder here      — nothing is uploaded; we read the folder's name and a
                                  couple of the file names inside it, then ask the server
                                  (which runs on this machine) where that folder actually is
    · BROWSE                    — opens the operating system's own folder chooser
    · TYPE the path             — always available, and the only option on a remote install

  >>> WHY it takes a round-trip: a browser is not allowed to tell a page where a dropped
  folder lives on disk — it only gets names and relative paths. That's a security
  boundary. Since the dashboard's server is on the same machine for a local install, IT
  can resolve the name to a real path; when it can't (or finds several), we show the
  candidates and let the person choose rather than guessing.
*/

export function FolderPicker({ value, onChange, placeholder, kind = "folder", hintDirs }: {
  value: string;
  onChange: (path: string) => void;
  placeholder?: string;
  /** "folder" (default) resolves a dropped directory; "file" resolves a dropped file (e.g. a
   *  backup archive to restore from). */
  kind?: "folder" | "file";
  /** File mode only: the most likely directories to find the dropped file (the site's own
   *  backups folder, an offsite folder). Checked before any broader search. */
  hintDirs?: string[];
}) {
  const isFileMode = kind === "file";
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<"pick" | "resolve" | null>(null);
  const [note, setNote] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const [candidates, setCandidates] = useState<string[]>([]);

  async function browse() {
    setBusy("pick"); setNote(null); setCandidates([]);
    const noun = isFileMode ? "file" : "folder";
    try {
      const r = await fetch("/api/system/folder", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: isFileMode ? "pick-file" : "pick" }) });
      const j = await r.json();
      if (j.path) { onChange(j.path); setNote({ kind: "ok", text: isFileMode ? "File set." : "Folder set." }); }
      else if (j.reason) setNote({ kind: "warn", text: `No ${noun} chooser here (${j.reason}) — drop the ${noun} or type the path.` });
    } catch { setNote({ kind: "warn", text: `Couldn't open the chooser — drop the ${noun} or type the path.` }); }
    finally { setBusy(null); }
  }

  async function onDrop(e: React.DragEvent) {
    e.preventDefault(); setOver(false); setNote(null); setCandidates([]);
    if (isFileMode) return onDropFile(e);

    const item = Array.from(e.dataTransfer.items).find((i) => i.kind === "file");
    const entry = item?.webkitGetAsEntry?.();
    if (!entry?.isDirectory) { setNote({ kind: "warn", text: "Drop a FOLDER, not a file." }); return; }

    // a few child names let the server confirm it matched the right folder
    const names: string[] = [];
    try {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const batch: FileSystemEntry[] = await new Promise((res) => reader.readEntries((x) => res(x), () => res([])));
      for (const child of batch.slice(0, 8)) names.push(child.name);
    } catch { /* the name alone will have to do */ }

    setBusy("resolve");
    try {
      const r = await fetch("/api/system/folder", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "resolve", name: entry.name, entries: names }) });
      const j: { matches: string[] } = await r.json();
      if (j.matches.length === 1) { onChange(j.matches[0]); setNote({ kind: "ok", text: `Found it: ${j.matches[0]}` }); }
      else if (j.matches.length > 1) { setCandidates(j.matches.slice(0, 6)); setNote({ kind: "warn", text: `Several folders are called “${entry.name}” — pick the right one:` }); }
      else setNote({ kind: "warn", text: `Couldn't locate “${entry.name}” automatically — use Browse, or type the path.` });
    } catch { setNote({ kind: "warn", text: "Couldn't resolve that folder — use Browse, or type the path." }); }
    finally { setBusy(null); }
  }

  // File mode: the browser hands us a File (name + size only, never the path — a security
  // boundary), so the server locates it by name in the likely spots (hintDirs), size confirming.
  async function onDropFile(e: React.DragEvent) {
    const item = Array.from(e.dataTransfer.items).find((i) => i.kind === "file");
    if (item?.webkitGetAsEntry?.()?.isDirectory) { setNote({ kind: "warn", text: "Drop a FILE (the .sql.gz backup), not a folder." }); return; }
    const file = Array.from(e.dataTransfer.files).find(Boolean);
    if (!file) { setNote({ kind: "warn", text: "Couldn't read that drop — use Browse, or type the path." }); return; }

    setBusy("resolve");
    try {
      const r = await fetch("/api/system/folder", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "resolve-file", name: file.name, size: file.size, hintDirs: hintDirs ?? [] }) });
      const j: { matches: string[] } = await r.json();
      if (j.matches.length === 1) { onChange(j.matches[0]); setNote({ kind: "ok", text: `Found it: ${j.matches[0]}` }); }
      else if (j.matches.length > 1) { setCandidates(j.matches.slice(0, 6)); setNote({ kind: "warn", text: `Several files named “${file.name}” — pick the right one:` }); }
      else setNote({ kind: "warn", text: `Couldn't locate “${file.name}” automatically — use Browse, or type the path.` });
    } catch { setNote({ kind: "warn", text: "Couldn't resolve that file — use Browse, or type the path." }); }
    finally { setBusy(null); }
  }

  async function checkTyped(path: string) {
    if (!path.trim()) { setNote(null); return; }
    const r = await fetch("/api/system/folder", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: isFileMode ? "check-file" : "check", path }) });
    const j = await r.json();
    if (j.ok) setNote({ kind: "ok", text: isFileMode ? "That file exists." : "That folder exists." });
    else setNote({ kind: "warn", text: j.reason ?? "Couldn't check that path." });
  }

  return (
    <div style={{ display: "grid", gap: ".45rem" }}>
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        style={{
          display: "flex", alignItems: "center", gap: ".5rem", padding: ".5rem .6rem", borderRadius: 10,
          border: `1px dashed ${over ? "var(--accent)" : "var(--line)"}`,
          background: over ? "color-mix(in srgb, var(--accent) 8%, transparent)" : "var(--bg)",
          transition: "background .15s, border-color .15s",
        }}>
        {isFileMode ? <FileArchive size={16} className="muted" style={{ flexShrink: 0 }} /> : <FolderOpen size={16} className="muted" style={{ flexShrink: 0 }} />}
        <input className="input" value={value} placeholder={placeholder || "/path/to/your/project"}
          onChange={(e) => onChange(e.target.value)} onBlur={(e) => checkTyped(e.target.value)}
          style={{ flex: 1, minWidth: 0, padding: ".3rem .45rem", fontSize: ".82rem", fontFamily: "ui-monospace, monospace" }} />
        <button type="button" className="btn btn-ghost" style={{ padding: ".3rem .55rem", fontSize: ".78rem", whiteSpace: "nowrap" }}
          disabled={busy !== null} onClick={browse} title="Open this computer's folder chooser">
          {busy === "pick" ? <Loader2 size={14} className="spin" /> : <FolderSearch size={14} />} Browse
        </button>
      </div>

      <p className="muted" style={{ fontSize: ".72rem", margin: 0 }}>
        {busy === "resolve"
          ? (isFileMode ? "Locating that file…" : "Locating that folder…")
          : isFileMode
            ? "Drag the backup file onto this field, or Browse. Nothing is uploaded — only the path is recorded."
            : "Drag your project folder onto this field, or Browse. Nothing is uploaded — only the location is recorded."}
      </p>

      {candidates.length > 0 && (
        <div style={{ display: "grid", gap: 3 }}>
          {candidates.map((c) => (
            <button key={c} type="button" onClick={() => { onChange(c); setCandidates([]); setNote({ kind: "ok", text: isFileMode ? "File set." : "Folder set." }); }}
              style={{ textAlign: "left", padding: ".3rem .5rem", borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", cursor: "pointer", fontSize: ".76rem", fontFamily: "ui-monospace, monospace" }}>
              {c}
            </button>
          ))}
        </div>
      )}

      {note && (
        <div style={{ display: "flex", alignItems: "center", gap: ".35rem", fontSize: ".74rem", color: note.kind === "ok" ? "var(--ok)" : "var(--warn)" }}>
          {note.kind === "ok" ? <Check size={13} /> : <TriangleAlert size={13} />} {note.text}
        </div>
      )}
    </div>
  );
}
