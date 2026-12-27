"use client";
import { useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpen, ImageUp, Plus, RotateCcw, Trash2 } from "lucide-react";
import { GcpGlyph, invalidateGcpIconOverrides } from "@/lib/icons/GcpGlyph";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { MarkdownEditor } from "./MarkdownEditor";
import { PromptButton } from "./PromptButton";
import { toast } from "./Toaster";
import { Badge } from "./ui/Badge";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { useFileDrop } from "./ui/useFileDrop";
import { useFetched } from "./ui/useFetched";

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

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let list = items;
    if (filter === "documented") list = list.filter((i) => i.hasDoc);
    if (needle) list = list.filter((i) => i.name.toLowerCase().includes(needle) || i.code.includes(needle));
    // documented first when browsing everything — the useful ones lead
    return needle || filter === "documented" ? list : [...list].sort((a, b) => Number(b.hasDoc) - Number(a.hasDoc) || a.name.localeCompare(b.name));
  }, [items, q, filter]);

  async function addProduct(name: string) {
    if (!name?.trim()) return;
    const res = await fetch("/api/resources", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    const j = await res.json();
    if (!res.ok) return toast(j.error ?? "The product was not added. Try again.", "error");
    reload();
    setOpen({ code: j.code, name: j.name, origin: "custom", hasDoc: false });
  }

  if (open) return <ResourceDoc entry={open} onBack={() => { setOpen(null); reload(); }} />;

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
              <button type="button" className="thumb tile btn-block" onClick={() => setOpen(it)} aria-label={`${it.name}${it.hasDoc ? ", has notes" : ""}`}>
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
    const res = await fetch(url, { method: "POST", headers: { "content-type": "image/svg+xml" }, body: file }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
      return toast(why ?? "The artwork was not replaced. Try again.", "error");
    }
    invalidateGcpIconOverrides();
    toast("Icon replaced.", "success");
  }
  async function restore() {
    setBusy(true);
    const res = await fetch(url, { method: "DELETE" }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return toast("The artwork was not restored. Try again.", "error");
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
 * One product's notes.
 * >>> RULE: no editor before the stored notes are here. After a request that failed it stood there empty, and
 * the first words saved in it replaced everything that had been written (#card1370).
 */
function ResourceDoc({ entry, onBack }: { entry: Entry; onBack: () => void }) {
  const url = `/api/resources/${encodeURIComponent(entry.code)}`;
  const { data, failed, setData } = useFetched<{ markdown?: string }>(url);
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const md = typed ?? data?.markdown ?? "";
  const dirty = md !== (data?.markdown ?? "");

  async function save() {
    setBusy(true);
    const res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: md }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return toast("The notes were not saved. Check the connection and try again.", "error");
    setData({ markdown: md });
  }
  async function removeProduct() {
    const res = await fetch(url, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) return toast("The product was not removed. Try again.", "error");
    onBack();
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <button type="button" className="btn btn-sm" onClick={onBack}><ArrowLeft size={14} aria-hidden /> All products</button>
        {entry.origin === "gcp" && <GcpGlyph code={entry.code} size={28} title={entry.name} />}
        <span className="stack-0">
          <strong>{entry.name}</strong>
          <span className="meta mono">{entry.code}</span>
        </span>
        <span className="cluster push-end">
          {entry.origin === "gcp" && <IconArtwork code={entry.code} name={entry.name} />}
          {entry.origin === "custom" && <ConfirmButton className="btn btn-sm btn-danger" question={`Remove ${entry.name} and its notes?`} confirmLabel="Remove" onConfirm={() => void removeProduct()}><Trash2 size={14} aria-hidden /> Remove</ConfirmButton>}
          {data && <button type="button" className="btn btn-sm btn-primary" disabled={busy || !dirty} onClick={() => void save()}>{dirty ? "Save" : "Saved"}</button>}
        </span>
      </div>
      {data === undefined && <Spinner label="Loading the notes" />}
      {failed && <LoadFailed what="The notes" {...failed} />}
      {data && <MarkdownEditor value={md} onChange={setTyped} rows={20} placeholder="What it is. When to use it. When not to use it." />}
    </div>
  );
}
