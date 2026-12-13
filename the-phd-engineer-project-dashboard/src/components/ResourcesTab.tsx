"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search, Plus, BookOpen, Check, ArrowLeft, Save, Trash2, RefreshCw, ImageUp, RotateCcw } from "lucide-react";
import { GcpGlyph, invalidateGcpIconOverrides } from "@/lib/icons/GcpGlyph";
import { MarkdownEditor } from "./MarkdownEditor";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";
import { PromptButton } from "./PromptButton";

/*
  Settings → Resources: the product knowledge base.

  Every cloud product the app knows shows as its real icon. Click one and write, in
  plain language, WHAT it is, WHEN to use it and WHEN NOT to. Those notes are what
  Claude reads before proposing a deployment (so its advice matches how this team
  actually works), what a newcomer reads to understand the product, and the substrate
  for the planned teaching mode. Saving also rewrites the skill's reference file, so
  the knowledge reaches Claude on this machine without any extra step.

  Users can also ADD a product the built-in catalogue doesn't have (a brand-new Google
  service, or another vendor) — it then behaves like any other entry.
*/

interface Entry { code: string; name: string; origin: "gcp" | "custom"; set?: "unique" | "legacy"; hasDoc: boolean; updatedAt?: string }

export function ResourcesTab() {
  const [items, setItems] = useState<Entry[]>([]);
  const [counts, setCounts] = useState({ total: 0, documented: 0 });
  const [skill, setSkill] = useState<{ dir: string; present: boolean } | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "documented">("all");
  const [open, setOpen] = useState<Entry | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/resources");
      if (r.ok) { const j = await r.json(); setItems(j.items); setCounts(j.counts); setSkill(j.skill); }
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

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
    if (!res.ok) return toast(j.error ?? "could not add that product", "error");
    toast(`Added “${j.name}” — now write when to use it.`, "success");
    await load();
    setOpen({ code: j.code, name: j.name, origin: "custom", hasDoc: false });
  }

  async function resync() {
    const res = await fetch("/api/resources", { method: "PUT" });
    const j = await res.json();
    toast(res.ok ? `Skill updated — ${j.documented} documented products.` : (j.error ?? "sync failed"), res.ok ? "success" : "error");
  }

  if (open) return <ResourceDoc entry={open} onBack={() => { setOpen(null); load(); }} />;

  return (
    <div style={{ display: "grid", gap: ".9rem" }}>
      <div style={{ display: "flex", gap: ".5rem", alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ position: "relative", flex: "1 1 240px", minWidth: 200 }}>
          <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--muted)" }} />
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products — “run”, “bigquery”, “sql”…"
            style={{ width: "100%", padding: ".45rem .6rem .45rem 1.9rem", fontSize: ".85rem" }} />
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          {(["all", "documented"] as const).map((f) => (
            <button key={f} className="btn btn-ghost" onClick={() => setFilter(f)}
              style={{ padding: ".35rem .7rem", fontSize: ".8rem", fontWeight: 600, background: filter === f ? "var(--accent)" : undefined, color: filter === f ? "#fff" : undefined }}>
              {f === "all" ? "All" : `Documented (${counts.documented})`}
            </button>
          ))}
        </div>
        <PromptButton className="btn" style={{ padding: ".4rem .7rem" }} placeholder="Product name (e.g. Cloud Workstations)" submitLabel="Add" onSubmit={addProduct}><Plus size={14} /> Add product</PromptButton>
        <button className="btn btn-ghost" style={{ padding: ".4rem .6rem" }} onClick={resync} title="Rewrite the skill's reference file now"><RefreshCw size={14} /> Sync skill</button>
      </div>

      <p className="muted" style={{ fontSize: ".82rem", margin: 0 }}>
        Click a product to write <strong>what it is</strong>, <strong>when to use it</strong> and <strong>when not to</strong>.
        Claude reads these notes before suggesting a deployment, so its advice follows how you actually work — and someone new to cloud gets a plain-language introduction.
        {skill && (skill.present
          ? <> Notes sync automatically to the skill at <code style={{ fontSize: ".76rem" }}>{skill.dir}</code>.</>
          : <> <span style={{ color: "var(--danger)" }}>The skill folder wasn’t found at <code style={{ fontSize: ".76rem" }}>{skill.dir}</code> — notes are still saved, but Claude won’t see them until it’s there (or set PHD_SKILL_DIR).</span></>)}
      </p>

      {loading ? <p className="muted" style={{ fontSize: ".85rem" }}>Loading products…</p> : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))", gap: ".6rem" }}>
            {shown.map((it) => (
              <button key={it.code} onClick={() => setOpen(it)} title={`${it.name} (${it.code})`}
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: ".7rem .4rem", borderRadius: 12, cursor: "pointer",
                  border: "1px solid var(--line)", background: "var(--surface)", position: "relative" }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--sunken)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--line)"; e.currentTarget.style.background = "var(--surface)"; }}>
                {it.origin === "gcp"
                  ? <GcpGlyph code={it.code} size={34} title={it.name} />
                  : <span style={{ width: 34, height: 34, display: "grid", placeItems: "center", borderRadius: 8, background: "color-mix(in srgb, var(--accent) 14%, transparent)", color: "var(--accent)" }}><BookOpen size={18} /></span>}
                <span style={{ fontSize: ".72rem", fontWeight: 600, textAlign: "center", lineHeight: 1.15, color: "var(--ink)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{it.name}</span>
                {it.hasDoc && <span title="Has use-case notes" style={{ position: "absolute", top: 6, right: 6, width: 16, height: 16, borderRadius: 999, background: "#16a34a", display: "grid", placeItems: "center" }}><Check size={11} color="#fff" /></span>}
              </button>
            ))}
          </div>
          {shown.length === 0 && <p className="muted" style={{ fontSize: ".85rem" }}>No products match “{q}”. <PromptButton className="btn btn-ghost" style={{ padding: ".2rem .5rem" }} placeholder="Product name" submitLabel="Add" defaultValue={q} onSubmit={addProduct}>Add it</PromptButton></p>}
        </>
      )}
    </div>
  );
}

/** One product's notes — the markdown editor plus its identity. */
/**
 * Replace a product's ARTWORK without touching its identity.
 *
 * >>> The code and name are permanent (a note, a doc or a product's use-case notes
 * refer to `gcp:cloud_run` forever, on every install) — only the picture is
 * swappable, for when Google rebrands. Uploading here updates EVERY existing use
 * automatically, because nothing references a filename. "Restore" drops back to the
 * artwork that shipped with the app.
 */
function IconArtwork({ code, name }: { code: string; name: string }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    if (!/svg/i.test(file.type) && !file.name.toLowerCase().endsWith(".svg")) return toast("Icon artwork must be an SVG", "error");
    setBusy(true);
    try {
      const res = await fetch(`/api/gcp-icons/overrides?code=${encodeURIComponent(code)}`, {
        method: "POST", headers: { "content-type": "image/svg+xml" }, body: await file.arrayBuffer(),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return toast(j.error ?? "Could not replace that artwork", "error");
      invalidateGcpIconOverrides();
      toast(`${name}'s icon updated everywhere it's used.`, "success");
    } finally { setBusy(false); }
  }
  async function restore() {
    setBusy(true);
    try {
      const res = await fetch(`/api/gcp-icons/overrides?code=${encodeURIComponent(code)}`, { method: "DELETE" });
      if (res.ok) { invalidateGcpIconOverrides(); toast(`${name} restored to Google's artwork.`, "success"); }
      else toast("Could not restore that icon", "error");
    } finally { setBusy(false); }
  }

  return (
    <>
      <button className="btn btn-ghost" style={{ padding: ".35rem .6rem" }} disabled={busy} onClick={() => fileRef.current?.click()}
        title="Upload new SVG artwork for this product — the code and name stay the same and every use updates">
        <ImageUp size={14} /> {busy ? "Updating…" : "Replace icon"}
      </button>
      <button className="btn btn-ghost" style={{ padding: ".35rem .5rem" }} disabled={busy} onClick={restore} title="Go back to the artwork that ships with the app">
        <RotateCcw size={14} />
      </button>
      <input ref={fileRef} type="file" accept="image/svg+xml,.svg" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
    </>
  );
}

function ResourceDoc({ entry, onBack }: { entry: Entry; onBack: () => void }) {
  const [md, setMd] = useState("");
  const [initial, setInitial] = useState("");
  const [busy, setBusy] = useState(true);
  const dirty = md !== initial;

  useEffect(() => {
    let alive = true;
    fetch(`/api/resources/${encodeURIComponent(entry.code)}`)
      .then((r) => r.json())
      .then((j) => { if (alive) { setMd(j.markdown ?? ""); setInitial(j.markdown ?? ""); } })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [entry.code]);

  async function save() {
    setBusy(true);
    const res = await fetch(`/api/resources/${encodeURIComponent(entry.code)}`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: md }),
    });
    setBusy(false);
    if (res.ok) { setInitial(md); toast("Saved — Claude's reference updated.", "success"); }
    else toast("Could not save those notes", "error");
  }
  async function removeProduct() {
    const res = await fetch(`/api/resources/${encodeURIComponent(entry.code)}`, { method: "DELETE" });
    if (res.ok) { toast(`Removed “${entry.name}”`, "success"); onBack(); }
    else toast("Could not remove that product", "error");
  }

  return (
    <div style={{ display: "grid", gap: ".8rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".7rem", flexWrap: "wrap" }}>
        <button className="btn btn-ghost" style={{ padding: ".35rem .55rem" }} onClick={onBack}><ArrowLeft size={15} /> All products</button>
        {entry.origin === "gcp" && <GcpGlyph code={entry.code} size={30} title={entry.name} />}
        <div style={{ display: "grid" }}>
          <strong style={{ fontSize: ".95rem" }}>{entry.name}</strong>
          <code className="muted" style={{ fontSize: ".72rem" }}>{entry.code}</code>
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: ".4rem" }}>
          {entry.origin === "gcp" && <IconArtwork code={entry.code} name={entry.name} />}
          {entry.origin === "custom" && <ConfirmButton className="btn btn-ghost" style={{ padding: ".35rem .6rem", color: "var(--danger)" }} question={`Remove “${entry.name}” and its notes?`} confirmLabel="Remove" onConfirm={removeProduct}><Trash2 size={14} /> Remove</ConfirmButton>}
          <button className="btn btn-accent" style={{ padding: ".35rem .8rem" }} disabled={busy || !dirty} onClick={save}><Save size={14} /> {busy ? "Saving…" : dirty ? "Save" : "Saved"}</button>
        </div>
      </div>
      <p className="muted" style={{ fontSize: ".8rem", margin: 0 }}>
        Write for two readers: <strong>Claude</strong> (so it picks this product only when it fits) and <strong>someone new to cloud</strong> (so they understand what it does).
        The “when NOT to use” section is the most valuable — it's what no vendor page will tell you.
      </p>
      <MarkdownEditor value={md} onChange={setMd} minHeight={420} placeholder="What is it? When would you reach for it? When would you avoid it?" />
    </div>
  );
}
