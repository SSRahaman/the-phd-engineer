"use client";
import { useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpen, ImageUp, Plus, RotateCcw, Trash2 } from "lucide-react";
import { clearDrafts } from "@/lib/drafts";
import { GcpGlyph, invalidateGcpIconOverrides } from "@/lib/icons/GcpGlyph";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { MarkdownEditor } from "./MarkdownEditor";
import { MarkdownViewer } from "./MarkdownViewer";
import { PromptButton } from "./PromptButton";
import { toast } from "./Toaster";
import { OtherText, Unsaved } from "./Unsaved";
import { failure, refusal, send, sendFile } from "./board/api";
import { useDraftOwner, useEdit } from "./useDraft";
import { Badge } from "./ui/Badge";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { keepFocus, takeFocus } from "./ui/keepFocus";
import { useFileDrop } from "./ui/useFileDrop";
import { useFetched } from "./ui/useFetched";
import { useFocusBack } from "./ui/useFocusBack";

/*
  Resources — the cloud products this team uses, each with notes on what it is, when to use it
  and when not to. Claude reads the notes before it proposes a deployment, so its advice follows
  how the team works; a newcomer reads the same notes to learn the product.

  A product the built-in catalogue lacks (a new Google service, another vendor) can be added and
  then behaves like any other entry.
*/

interface Entry { code: string; name: string; origin: "gcp" | "custom"; set?: "unique" | "legacy"; hasDoc: boolean; updatedAt?: string }

export function ResourcesTab() {
  const { data, failed, reload } = useFetched<{ items: Entry[]; counts: { total: number; documented: number } }>("/api/resources");
  const items = useMemo(() => data?.items ?? [], [data]);
  const count = (n?: number) => (n === undefined ? "" : ` (${n})`);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "documented">("all");
  const [open, setOpen] = useState<Entry | null>(null);
  // A product takes the place of the list. The keyboard goes along, and is on the same product again afterwards (#card1721).
  const [last, setLast] = useState(""), [, tile, closing] = useFocusBack();

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let list = items;
    if (filter === "documented") list = list.filter((i) => i.hasDoc);
    if (needle) list = list.filter((i) => i.name.toLowerCase().includes(needle) || i.code.includes(needle));
    // documented first when browsing everything — the useful ones lead
    return needle || filter === "documented" ? list : [...list].sort((a, b) => Number(b.hasDoc) - Number(a.hasDoc) || a.name.localeCompare(b.name));
  }, [items, q, filter]);

  async function addProduct(name: string) {
    const reply = await send<{ code: string; name: string }>("POST", "/api/resources", { name });
    if (!reply.data) { toast(refusal("The product was not added.", reply), "error"); return false; }
    reload();
    setOpen({ code: reply.data.code, name: reply.data.name, origin: "custom", hasDoc: false });
    return true;
  }

  if (open) return <ResourceDoc entry={open} onBack={() => { closing(); setLast(open.code); setOpen(null); reload(); }} />;

  return (
    <div className="stack">
      <div className="toolbar">
        <input className="input w-search" type="search" aria-label="Search products" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} />
        <Dropdown size="sm" width={200} ariaLabel="Which products" value={filter} onChange={(v) => setFilter(v === "documented" ? "documented" : "all")}
          options={[{ value: "all", label: `All${count(data?.counts.total)}` }, { value: "documented", label: `With notes${count(data?.counts.documented)}` }]} />
        <span className="push-end">
          <PromptButton className="btn btn-sm" label="Product name" placeholder="Product name" defaultValue={shown.length === 0 ? q : ""} submitLabel="Add" onSubmit={addProduct}><Plus size={14} aria-hidden /> Add product</PromptButton>
        </span>
      </div>

      {data === undefined && <Spinner label="Loading products" />}
      {failed && <LoadFailed what="The products" {...failed} />}
      {data && (shown.length === 0 ? <p className="muted">No product matches.</p> : (
        <ul className="tile-grid">
          {shown.map((it) => (
            <li key={it.code}>
              <button ref={it.code === last ? tile : undefined} type="button" className="thumb tile btn-block" onClick={(e) => { keepFocus(e.currentTarget); setOpen(it); }} aria-label={`${it.name}${it.hasDoc ? ", has notes" : ""}`}>
                {it.origin === "gcp" ? <GcpGlyph code={it.code} size={34} title={it.name} /> : <BookOpen size={28} aria-hidden />}
                <span className="thumb-name">{it.name}</span>
                {it.hasDoc && <Badge tone="ok">Notes</Badge>}
              </button>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

/**
 * Replace a product's ARTWORK without touching its identity.
 *
 * >>> The code and name are permanent (notes and docs refer to `gcp:cloud_run` forever); only the
 * picture can be swapped, for when Google rebrands. Nothing refers to a file name, so every use
 * updates at once. "Restore" returns to the artwork that shipped with the app.
 */
function IconArtwork({ code, name }: { code: string; name: string }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/gcp-icons/overrides?code=${encodeURIComponent(code)}`;

  const { over, handlers } = useFileDrop({ files: (files) => {
    if (files.length !== 1) return toast("Drop one SVG file to replace this icon.", "error");
    void upload(files[0]);
  } }, busy);

  async function upload(file: File) {
    if (busy) return;
    if (!/svg/i.test(file.type) && !file.name.toLowerCase().endsWith(".svg")) return toast("The artwork has to be an SVG file.", "error");
    setBusy(true);
    const reply = await sendFile(url, file, "image/svg+xml");
    setBusy(false);
    if (!reply.ok) return toast(refusal("The artwork was not replaced.", reply), "error");
    invalidateGcpIconOverrides();
    toast("Icon replaced.", "success");
  }
  async function restore() {
    setBusy(true);
    const reply = await send("DELETE", url);
    setBusy(false);
    if (!reply.ok) return toast(failure("The artwork was not restored.", reply), "error");
    invalidateGcpIconOverrides();
  }

  return (
    <>
      <span className={`dropzone dropzone-inline${over ? " is-over" : ""}`} aria-busy={busy} {...handlers}>
        <span>Drop one SVG here</span>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}><ImageUp size={14} aria-hidden /> Replace icon</button>
      </span>
      <button type="button" className="icon-btn" disabled={busy} aria-label={`Restore the original icon of ${name}`} onClick={() => void restore()}><RotateCcw size={14} /></button>
      <input ref={fileRef} type="file" accept="image/svg+xml,.svg" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
    </>
  );
}

/**
 * One product's notes. What is typed stays in this browser until the server has it (docs/drafts.md).
 * >>> RULE: no empty editor before the stored notes are here. The first words saved in it replaced everything
 * that had been written (#card1370).
 */
function ResourceDoc({ entry, onBack }: { entry: Entry; onBack: () => void }) {
  const url = `/api/resources/${encodeURIComponent(entry.code)}`;
  const { data, failed, reload, setData } = useFetched<{ markdown: string }>(url);
  const edit = useEdit(`resource/${entry.code}`, data?.markdown ?? "", !!data);
  const owner = useDraftOwner();
  const [busy, setBusy] = useState(false);

  async function save() {
    const sent = edit.read();
    if (!sent) return;
    setBusy(true);
    const reply = await send<{ markdown?: string }>("PUT", url, { markdown: sent.value, was: sent.was });
    setBusy(false);
    // >>> WHY not the answer alone: a server that went back to the release before #card1370 says only "saved". The editor
    // was empty then, and the next save replaced all notes with the words typed since.
    const markdown = reply.data?.markdown ?? sent.value;
    if (reply.data) { setData({ markdown }); if (!edit.saved(sent, markdown)) edit.wait(); return; }
    edit.wait();
    if (reply.status === 409) reload();
    toast(failure("The notes were not saved.", reply), "error");
  }
  async function removeProduct() {
    const reply = await send("DELETE", url);
    if (!reply.ok && reply.status !== 404) return toast(failure("The product was not removed.", reply), "error");      // 404: it is gone, as this person wanted
    clearDrafts(owner, `resource/${entry.code}`);
    onBack();
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <button ref={takeFocus} type="button" className="btn btn-sm" onClick={onBack}><ArrowLeft size={14} aria-hidden /> All products</button>
        {entry.origin === "gcp" && <GcpGlyph code={entry.code} size={28} title={entry.name} />}
        <span className="stack-0">
          <strong>{entry.name}</strong>
          <span className="meta mono">{entry.code}</span>
        </span>
        <span className="cluster push-end">
          {entry.origin === "gcp" && <IconArtwork code={entry.code} name={entry.name} />}
          {entry.origin === "custom" && <ConfirmButton className="btn btn-sm btn-danger" question={`Remove ${entry.name} and its notes?`} confirmLabel="Remove" onConfirm={() => void removeProduct()}><Trash2 size={14} aria-hidden /> Remove</ConfirmButton>}
          {!edit.changed && <Unsaved waiting={edit.waiting} kept={edit.kept} onDiscard={edit.discard} />}
          <button type="button" className="btn btn-sm btn-primary" disabled={busy || edit.changed || !data} aria-disabled={!edit.now || undefined} onClick={() => void save()}>{edit.now ? "Save" : "Saved"}</button>
        </span>
      </div>
      {edit.changed && <OtherText what="the notes" onKeep={edit.keep} onUse={edit.discard}><MarkdownViewer value={data?.markdown ?? ""} /></OtherText>}
      {failed && <LoadFailed what="The notes" {...failed} />}
      {data || edit.now ? <MarkdownEditor value={edit.value} onChange={edit.type} rows={20} placeholder="What it is. When to use it. When not to use it." />
        : data === undefined && <Spinner label="Loading the notes" />}
    </div>
  );
}
