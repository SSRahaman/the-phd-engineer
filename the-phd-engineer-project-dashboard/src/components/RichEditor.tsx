"use client";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Link from "@tiptap/extension-link";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Image from "@tiptap/extension-image";
import { useEffect, useRef, useState } from "react";
import { Bold, Italic, Strikethrough, Code, Heading2, List, ListOrdered, ListChecks, Quote, Link2, ImagePlus, Sparkles } from "lucide-react";
import { toast } from "./Toaster";
import { IconPicker, iconHtml, type PickedIcon } from "./IconPicker";

/*
  Rich-text editor (Tiptap) with the `$`-abbreviation menu — ported from kflow's
  RichEditor, trimmed to what the dashboard needs (no video-timestamp / task-chip
  marks). Emits clean HTML via onChange; the server sanitizes on store.

  The `$`-menu: type `$word` and a menu of matching abbreviations appears; the
  first item is always "None" so a stray `$` never expands. Built-in DYNAMIC
  shortcuts `$now` / `$today` are computed at insert (a stored value would go
  stale); the rest come from the DB (Settings → Abbreviations).
*/

interface AbbrItem { key: string; value?: string; label: string; dynamic?: boolean }
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function formatNow(d = new Date()): string {
  let h = d.getHours(); const ampm = h < 12 ? "am" : "pm"; h = h % 12 || 12;
  return `${DAYS[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}-${MONTHS[d.getMonth()]}-${d.getFullYear()} ${h}:${String(d.getMinutes()).padStart(2, "0")} ${ampm}`;
}
const formatToday = (d = new Date()) => `${String(d.getDate()).padStart(2, "0")}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;
const BUILTINS: AbbrItem[] = [{ key: "now", label: "date & time", dynamic: true }, { key: "today", label: "today's date", dynamic: true }];

// module cache so many editors on a page share one fetch
let abbrCache: AbbrItem[] | null = null;
async function loadAbbrs(): Promise<AbbrItem[]> {
  if (abbrCache) return abbrCache;
  try { const r = await fetch("/api/abbreviations"); const rows = await r.json();
    abbrCache = (rows as { key: string; value: string }[]).map((a) => ({ key: a.key, value: a.value, label: a.value.slice(0, 40) }));
  } catch { abbrCache = []; }
  return abbrCache;
}

/** Upload a pasted/dropped/picked image to the inline-image store; returns its URL. */
async function uploadImage(file: File): Promise<string | null> {
  try {
    const res = await fetch(`/api/uploads?name=${encodeURIComponent(file.name || "image")}`, {
      method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file,
    });
    if (!res.ok) { toast((await res.json().catch(() => ({}))).error || "image upload failed", "error"); return null; }
    return (await res.json()).url as string;
  } catch { toast("image upload failed", "error"); return null; }
}

interface MenuState { from: number; items: AbbrItem[]; top: number; left: number }

export function RichEditor({ value, onChange, placeholder }: { value: string; onChange: (html: string) => void; placeholder?: string }) {
  const [abbrs, setAbbrs] = useState<AbbrItem[]>([]);
  useEffect(() => { loadAbbrs().then(setAbbrs); }, []);
  const abbrsRef = useRef<AbbrItem[]>([]); abbrsRef.current = abbrs;

  const [menu, setMenu] = useState<MenuState | null>(null);
  // icon picker (`$icn`, or the toolbar button): where to place it + where to insert
  const [iconAt, setIconAt] = useState<{ from: number; top: number; left: number } | null>(null);
  const [idx, setIdx] = useState(0);
  const [linkUrl, setLinkUrl] = useState<string | null>(null); // null = link input closed
  const menuRef = useRef<MenuState | null>(null); menuRef.current = menu;
  const idxRef = useRef(0); idxRef.current = idx;
  const acceptRef = useRef<(i: number) => void>(() => {});
  const editorRef = useRef<Editor | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Upload each image file, then insert it at the cursor as <img src=url>.
  const insertImages = (files: File[]) => {
    files.filter((f) => f.type.startsWith("image/")).forEach(async (f) => {
      const url = await uploadImage(f);
      if (url) editorRef.current?.chain().focus().setImage({ src: url, alt: f.name }).run();
    });
  };

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] } }),
      Placeholder.configure({ placeholder: placeholder || "Write…" }),
      Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: "noreferrer", target: "_blank" } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      // inline:true so an inserted ICON flows WITH the sentence ("Deploy on ▶ Cloud Run")
      // instead of breaking onto its own line. A pasted screenshot is still an image
      // node — CSS sizes the two apart (icons by their /api/… src, photos by max-width).
      Image.configure({ inline: true, allowBase64: false, HTMLAttributes: { class: "phd-rich-img" } }),
    ],
    content: value || "",
    onUpdate: ({ editor }) => { onChange(editor.getHTML()); detect(editor); },
    editorProps: {
      attributes: { class: "phd-rich" },
      // Paste or drop an image anywhere in any rich-text field → uploaded + embedded.
      handlePaste: (_v, e) => {
        const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith("image/"));
        if (!files.length) return false;
        e.preventDefault(); insertImages(files); return true;
      },
      handleDrop: (_v, e) => {
        const files = Array.from((e as DragEvent).dataTransfer?.files || []).filter((f) => f.type.startsWith("image/"));
        if (!files.length) return false;
        e.preventDefault(); insertImages(files); return true;
      },
      handleKeyDown: (_v, e) => {
        const st = menuRef.current; if (!st) return false;
        const total = st.items.length + 1; // +1 for the "None" row at index 0
        if (e.key === "ArrowDown") { setIdx((i) => (i + 1) % total); return true; }
        if (e.key === "ArrowUp") { setIdx((i) => (i - 1 + total) % total); return true; }
        if (e.key === "Escape") { setMenu(null); return true; }
        if (e.key === "Tab") { acceptRef.current(idxRef.current); return true; }
        if (e.key === "Enter") { if (idxRef.current === 0) { setMenu(null); return false; } acceptRef.current(idxRef.current); return true; }
        return false;
      },
    },
  });

  editorRef.current = editor;

  // Keep external value → editor in sync when it changes from outside (e.g. reset).
  useEffect(() => {
    if (editor && value === "" && editor.getHTML() !== "<p></p>") editor.commands.clearContent();
  }, [value, editor]);

  /** Detect a `$word` token right before the cursor and open the menu. */
  function detect(ed: Editor) {
    const { selection } = ed.state;
    if (!selection.empty) { setMenu(null); return; }
    const $from = selection.$from;
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
    const m = /\$([A-Za-z0-9_]*)$/.exec(before);
    if (!m) { setMenu(null); return; }
    const query = m[1].toLowerCase();
    // `$icn` opens the shared ICON PICKER instead of the abbreviation list — the same
    // component the markdown editor uses, so both insert identical markup.
    if (query === "icn" || query === "icon") {
      const from = selection.from - m[0].length;
      let c; try { c = ed.view.coordsAtPos(from); } catch { setMenu(null); return; }
      const host = ed.view.dom.closest(".card")?.getBoundingClientRect();
      setMenu(null);
      setIconAt({ from, top: c.bottom - (host?.top ?? 0) + 4, left: Math.max(4, c.left - (host?.left ?? 0)) });
      return;
    }
    const pool = [...BUILTINS, ...abbrsRef.current];
    const items = pool.filter((a) => a.key.toLowerCase().startsWith(query)).slice(0, 8);
    const from = selection.from - m[0].length; // the '$' position
    let coords; try { coords = ed.view.coordsAtPos(from); } catch { setMenu(null); return; }
    setMenu({ from, items, top: coords.bottom, left: coords.left });
    setIdx(items.length ? 1 : 0); // default to the first real item when there is one
  }

  acceptRef.current = (i: number) => {
    const st = menuRef.current; if (!st || !editor) return;
    if (i === 0) { setMenu(null); return; } // "None"
    const item = st.items[i - 1]; if (!item) { setMenu(null); return; }
    const text = item.dynamic ? (item.key === "now" ? formatNow() : formatToday()) : (item.value || "");
    editor.chain().focus().deleteRange({ from: st.from, to: editor.state.selection.from }).insertContent(text).run();
    setMenu(null);
  };

  /** Open the picker at the caret (toolbar button path — `$icn` opens it in detect). */
  function openIconPicker() {
    if (!editor) return;
    if (iconAt) { setIconAt(null); return; }
    const from = editor.state.selection.from;
    let c; try { c = editor.view.coordsAtPos(from); } catch { return; }
    const host = editor.view.dom.closest(".card")?.getBoundingClientRect();
    setIconAt({ from, top: c.bottom - (host?.top ?? 0) + 4, left: Math.max(4, c.left - (host?.left ?? 0)) });
  }
  /** Drop the icon in, replacing the `$icn` token when that's how it was opened. */
  function insertIcon(icon: PickedIcon) {
    if (!editor || !iconAt) return;
    const to = editor.state.selection.from;
    const chain = editor.chain().focus();
    if (to > iconAt.from) chain.deleteRange({ from: iconAt.from, to });
    // trailing space is inserted OUTSIDE the <strong>, then bold is cleared so the
    // sentence continues in normal weight
    chain.insertContent(iconHtml(icon)).insertContent(" ").unsetMark("bold").run();
    setIconAt(null);
  }

  function applyLink() {
    if (!editor) return;
    const url = (linkUrl || "").trim();
    if (url) editor.chain().focus().setLink({ href: url }).run();
    else editor.chain().focus().unsetLink().run();
    setLinkUrl(null);
  }

  if (!editor) return <div className="input" style={{ minHeight: 90 }} />;

  const btn = (active: boolean, onClick: () => void, Icon: React.ComponentType<{ size?: number }>, label: string) => (
    <button type="button" title={label} onClick={onClick} className="btn btn-ghost"
      style={{ padding: ".3rem .4rem", color: active ? "var(--accent)" : "var(--muted)", background: active ? "color-mix(in srgb, var(--accent) 12%, transparent)" : undefined }}>
      <Icon size={15} />
    </button>
  );

  return (
    <div className="card" style={{ padding: 0, overflow: "visible", position: "relative" }}>
      <div style={{ display: "flex", gap: 2, flexWrap: "wrap", padding: ".35rem", borderBottom: "1px solid var(--line)" }}>
        {btn(editor.isActive("bold"), () => editor.chain().focus().toggleBold().run(), Bold, "Bold")}
        {btn(editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run(), Italic, "Italic")}
        {btn(editor.isActive("strike"), () => editor.chain().focus().toggleStrike().run(), Strikethrough, "Strikethrough")}
        {btn(editor.isActive("code"), () => editor.chain().focus().toggleCode().run(), Code, "Inline code")}
        {btn(editor.isActive("heading", { level: 2 }), () => editor.chain().focus().toggleHeading({ level: 2 }).run(), Heading2, "Heading")}
        {btn(editor.isActive("bulletList"), () => editor.chain().focus().toggleBulletList().run(), List, "Bullet list")}
        {btn(editor.isActive("orderedList"), () => editor.chain().focus().toggleOrderedList().run(), ListOrdered, "Numbered list")}
        {btn(editor.isActive("taskList"), () => editor.chain().focus().toggleTaskList().run(), ListChecks, "Checklist")}
        {btn(editor.isActive("blockquote"), () => editor.chain().focus().toggleBlockquote().run(), Quote, "Quote")}
        {btn(editor.isActive("link"), () => setLinkUrl(editor.getAttributes("link").href || ""), Link2, "Link")}
        {btn(false, () => fileRef.current?.click(), ImagePlus, "Insert image (or paste / drop)")}
        {btn(!!iconAt, () => openIconPicker(), Sparkles, "Insert a cloud icon (or type $icn)")}
        <input ref={fileRef} type="file" hidden accept="image/*" multiple
          onChange={(e) => { const fs = Array.from(e.target.files || []); if (fs.length) insertImages(fs); e.target.value = ""; }} />
        <span className="muted" style={{ marginLeft: "auto", alignSelf: "center", fontSize: ".7rem", paddingRight: ".4rem" }}>paste an image · type <code>$</code> · <code>$icn</code> for icons</span>
      </div>
      {linkUrl !== null && (
        <div style={{ display: "flex", gap: ".4rem", padding: ".35rem .5rem", borderBottom: "1px solid var(--line)" }}>
          <input autoFocus className="input" placeholder="https://…" value={linkUrl} style={{ padding: ".3rem .5rem" }}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") applyLink(); if (e.key === "Escape") setLinkUrl(null); }} />
          <button type="button" className="btn" onClick={applyLink}>Apply</button>
          <button type="button" className="btn btn-ghost" onClick={() => { editor.chain().focus().unsetLink().run(); setLinkUrl(null); }}>Remove</button>
        </div>
      )}
      <div style={{ padding: ".5rem .7rem" }}><EditorContent editor={editor} /></div>

      {menu && (
        <div className="card" style={{ position: "fixed", top: menu.top + 4, left: menu.left, zIndex: 50, minWidth: 180, padding: ".25rem", boxShadow: "var(--shadow)" }}>
          <MenuRow active={idx === 0} onClick={() => acceptRef.current(0)} label="None" hint="keep typing" />
          {menu.items.map((it, i) => (
            <MenuRow key={it.key} active={idx === i + 1} onMouseEnter={() => setIdx(i + 1)} onClick={() => acceptRef.current(i + 1)}
              label={`$${it.key}`} hint={it.dynamic ? (it.key === "now" ? formatNow() : formatToday()) : it.label} />
          ))}
        </div>
      )}

      {iconAt && <IconPicker style={{ top: iconAt.top, left: iconAt.left }} onClose={() => { setIconAt(null); editor.commands.focus(); }} onPick={insertIcon} />}
    </div>
  );
}

function MenuRow({ active, label, hint, onClick, onMouseEnter }: { active: boolean; label: string; hint: string; onClick: () => void; onMouseEnter?: () => void }) {
  return (
    <div onMouseDown={(e) => { e.preventDefault(); onClick(); }} onMouseEnter={onMouseEnter}
      style={{ display: "flex", justifyContent: "space-between", gap: ".75rem", padding: ".3rem .5rem", borderRadius: 6, cursor: "pointer", background: active ? "var(--sunken)" : undefined }}>
      <span style={{ fontWeight: 600, fontSize: ".82rem" }}>{label}</span>
      <span className="muted" style={{ fontSize: ".74rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 160 }}>{hint}</span>
    </div>
  );
}

/** Let other components invalidate the shared abbreviation cache after edits. */
export function invalidateAbbrCache() { abbrCache = null; }
