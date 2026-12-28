"use client";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { useEffect, useRef, useState } from "react";
import { Bold, Code, Heading2, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered, Quote, Shapes, Strikethrough } from "lucide-react";
import { toast } from "./Toaster";
import { IconPicker, iconHtml, type PickedIcon } from "./IconPicker";
import { ToolButton } from "./ui/ToolButton";
import { useImageDrop } from "./ui/useFileDrop";
import { uploadImage, type UploadVia } from "./ui/uploadImage";
import { getJson } from "./ui/useFetched";
import { editorHtml } from "@/lib/markdown";

/*
  Rich-text editor (Tiptap). Emits HTML through `onChange`; the server sanitizes on store. `value` can be
  Markdown too: what Claude wrote is read as the page reads it (`editorHtml`).

  Typing `$word` opens a menu of matching abbreviations (Settings → Abbreviations). Its first row
  is always "None", so a stray `$` never expands. `$now` and `$today` are computed when inserted —
  a stored value would go stale. `$icn` opens the icon picker.

  >>> `projectId` says which project a pasted, dropped or picked image belongs to (see ui/uploadImage).

  >>> WHY Link is configured through StarterKit: StarterKit v3 already ships the link extension.
  Adding `@tiptap/extension-link` next to it registered the name twice ("Duplicate extension
  names found: ['link']") and the second copy's options silently lost.
*/

interface AbbrItem { key: string; value?: string; label: string; dynamic?: boolean }
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function formatNow(d = new Date()): string {
  let h = d.getHours(); const ampm = h < 12 ? "am" : "pm"; h = h % 12 || 12;
  return `${DAYS[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}-${MONTHS[d.getMonth()]}-${d.getFullYear()} ${h}:${String(d.getMinutes()).padStart(2, "0")} ${ampm}`;
}
const formatToday = (d = new Date()) => `${String(d.getDate()).padStart(2, "0")}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;
const BUILTINS: AbbrItem[] = [{ key: "now", label: "Date and time", dynamic: true }, { key: "today", label: "Today's date", dynamic: true }];
const expand = (item: AbbrItem) => (item.dynamic ? (item.key === "now" ? formatNow() : formatToday()) : item.value || "");

// One fetch for every editor on the page.
let abbrCache: AbbrItem[] | null = null;
async function loadAbbrs(): Promise<AbbrItem[]> {
  if (abbrCache) return abbrCache;
  const { data } = await getJson<{ key: string; value: string }[]>("/api/abbreviations");
  if (!data) return [];                              // not kept: the next editor that opens asks again
  return (abbrCache = data.map((a) => ({ key: a.key, value: a.value, label: a.value.slice(0, 40) })));
}
/** Call after an abbreviation is added or removed. */
export function invalidateAbbrCache() { abbrCache = null; }

interface MenuState { from: number; items: AbbrItem[]; top: number; left: number }
interface Spot { from: number; top: number; left: number }

export function RichEditor({ value, onChange, placeholder, projectId, autoFocus = false }: {
  value: string;
  /** Called for what a person changed, never for a value the owner gave. */
  onChange: (html: string) => void;
  placeholder?: string;
  projectId?: string | null;
  /** Put the caret behind the text at once: the person pressed a button to write here. */
  autoFocus?: boolean;
}) {
  const [abbrs, setAbbrs] = useState<AbbrItem[]>([]);
  useEffect(() => { void loadAbbrs().then(setAbbrs); }, []);

  const [menu, setMenu] = useState<MenuState | null>(null);
  const [idx, setIdx] = useState(0);
  const [iconAt, setIconAt] = useState<Spot | null>(null);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);   // null = the link row is closed
  const [uploads, setUploads] = useState(0), uploading = uploads > 0;
  const frame = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** The text in the editor, as the owner gave it or was told of it last. */
  const shown = useRef(value);

  /*
    >>> Tiptap keeps the handlers it was created with, so they read what is current through this
    ref. It is written in an effect (never during render) and only read from event handlers,
    which run after commit.
  */
  const live = useRef({ abbrs, menu, idx, onChange, projectId, editor: null as Editor | null });

  /** Where a caret position is, relative to the editor frame (the popovers are placed inside it). */
  function spotAt(ed: Editor, from: number): Spot | null {
    try {
      const c = ed.view.coordsAtPos(from);
      const host = frame.current?.getBoundingClientRect();
      return { from, top: c.bottom - (host?.top ?? 0) + 4, left: Math.max(4, c.left - (host?.left ?? 0)) };
    } catch { return null; }
  }

  /** A `$word` right before the caret opens the abbreviation menu (or the icon picker for `$icn`). */
  function detect(ed: Editor) {
    const { selection } = ed.state;
    if (!selection.empty) { setMenu(null); return; }
    const $from = selection.$from;
    const m = /\$([A-Za-z0-9_]*)$/.exec($from.parent.textBetween(0, $from.parentOffset, undefined, "￼"));
    if (!m) { setMenu(null); return; }
    const query = m[1].toLowerCase();
    const from = selection.from - m[0].length;
    if (query === "icn" || query === "icon") { setMenu(null); setIconAt(spotAt(ed, from)); return; }
    const items = [...BUILTINS, ...live.current.abbrs].filter((a) => a.key.toLowerCase().startsWith(query)).slice(0, 8);
    let coords;
    try { coords = ed.view.coordsAtPos(from); } catch { setMenu(null); return; }
    setMenu({ from, items, top: coords.bottom, left: coords.left });
    setIdx(items.length ? 1 : 0);
  }

  function accept(i: number) {
    const { menu: st, editor: ed } = live.current;
    if (!st || !ed) return;
    const item = i === 0 ? null : st.items[i - 1];
    if (item) ed.chain().focus().deleteRange({ from: st.from, to: ed.state.selection.from }).insertContent(expand(item)).run();
    setMenu(null);
  }

  async function insertImages(files: File[], via: UploadVia) {
    const { editor: ed, projectId } = live.current;
    setUploads((n) => n + 1);
    for (const f of files.filter((x) => x.type.startsWith("image/"))) {
      const r = await uploadImage(f, { projectId, via });
      if ("error" in r) { toast(r.error, "error"); continue; }
      if (!ed || ed.isDestroyed) { toast("The upload finished after you left this page. Insert the image again.", "warning"); return; }
      ed.chain().focus().setImage({ src: r.url, alt: f.name }).run();
    }
    setUploads((n) => n - 1);
  }

  const drop = useImageDrop((files) => insertImages(files, "drop"));
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noreferrer", target: "_blank" } },
      }),
      Placeholder.configure({ placeholder: placeholder || "Write here" }),
      TaskList,
      TaskItem.configure({ nested: true }),
      // No button makes a table here. Claude writes them, and an editor that knows none takes them apart (#card1660).
      TableKit.configure({ table: { resizable: false } }),
      // Inline, so an inserted ICON flows with the sentence; CSS sizes icons and photos apart by src.
      Image.configure({ inline: true, allowBase64: false, HTMLAttributes: { class: "phd-rich-img" } }),
    ],
    content: editorHtml(value),
    autofocus: autoFocus ? "end" : false,
    onUpdate: ({ editor: ed, transaction }) => {
      // >>> WHY the question: behind a list or a quote the editor adds an empty line as soon as the caret is set.
      // Nobody typed that, and it is not to be kept as unsaved words.
      if (transaction.docChanged) { shown.current = ed.getHTML(); live.current.onChange(shown.current); }
      detect(ed);
    },
    editorProps: {
      attributes: { class: "phd-rich" },
      // >>> WHY: the editor keeps every Esc for itself, so a panel around it never heard one (ui/useModal.ts). True
      // means "leave it alone". Only its own menu takes the key.
      handleDOMEvents: { keydown: (_v, e) => e.key === "Escape" && !live.current.menu },
      handlePaste: (_v, e) => {
        const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith("image/"));
        if (!files.length) return false;
        e.preventDefault(); insertImages(files, "paste"); return true;
      },
      handleKeyDown: (_v, e) => {
        const st = live.current.menu;
        if (!st) return false;
        const total = st.items.length + 1;   // + the "None" row
        if (e.key === "ArrowDown") { setIdx((i) => (i + 1) % total); return true; }
        if (e.key === "ArrowUp") { setIdx((i) => (i - 1 + total) % total); return true; }
        if (e.key === "Escape") { setMenu(null); return true; }
        if (e.key === "Tab") { accept(live.current.idx); return true; }
        if (e.key === "Enter") { if (live.current.idx === 0) { setMenu(null); return false; } accept(live.current.idx); return true; }
        return false;
      },
    },
  });

  useEffect(() => { live.current = { abbrs, menu, idx, onChange, projectId, editor }; });

  // The owner has another text: the words were saved or thrown away, or somebody else changed them.
  // An empty list the person has just begun is as empty as no text, and stays.
  useEffect(() => {
    if (!editor || value === shown.current || (!value && editor.isEmpty)) return;
    shown.current = value;
    editor.commands.setContent(editorHtml(value), { emitUpdate: false });
  }, [value, editor]);

  if (!editor) return <div className="editor"><div className="editor-body muted">Loading the editor</div></div>;

  function toggleIconPicker() {
    if (!editor) return;
    setIconAt(iconAt ? null : spotAt(editor, editor.state.selection.from));
  }
  function insertIcon(icon: PickedIcon) {
    if (!editor || !iconAt) return;
    const to = editor.state.selection.from;
    const chain = editor.chain().focus();
    if (to > iconAt.from) chain.deleteRange({ from: iconAt.from, to });
    // The space goes OUTSIDE the <strong>, then bold is cleared so the sentence continues in normal weight.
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
  const run = (fn: (ed: Editor) => void) => () => fn(editor);

  return (
    <div className={drop.over ? "editor is-over" : "editor"} ref={frame} {...drop.handlers}>
      <div className="editor-head">
        <div className="editor-bar" role="toolbar" aria-label="Formatting">
          <ToolButton label="Bold" pressed={editor.isActive("bold")} onClick={run((e) => e.chain().focus().toggleBold().run())}><Bold size={16} /></ToolButton>
          <ToolButton label="Italic" pressed={editor.isActive("italic")} onClick={run((e) => e.chain().focus().toggleItalic().run())}><Italic size={16} /></ToolButton>
          <ToolButton label="Strikethrough" pressed={editor.isActive("strike")} onClick={run((e) => e.chain().focus().toggleStrike().run())}><Strikethrough size={16} /></ToolButton>
          <ToolButton label="Inline code" pressed={editor.isActive("code")} onClick={run((e) => e.chain().focus().toggleCode().run())}><Code size={16} /></ToolButton>
          <span className="editor-sep" aria-hidden />
          <ToolButton label="Heading" pressed={editor.isActive("heading", { level: 2 })} onClick={run((e) => e.chain().focus().toggleHeading({ level: 2 }).run())}><Heading2 size={16} /></ToolButton>
          <ToolButton label="Bullet list" pressed={editor.isActive("bulletList")} onClick={run((e) => e.chain().focus().toggleBulletList().run())}><List size={16} /></ToolButton>
          <ToolButton label="Numbered list" pressed={editor.isActive("orderedList")} onClick={run((e) => e.chain().focus().toggleOrderedList().run())}><ListOrdered size={16} /></ToolButton>
          <ToolButton label="Checklist" pressed={editor.isActive("taskList")} onClick={run((e) => e.chain().focus().toggleTaskList().run())}><ListChecks size={16} /></ToolButton>
          <ToolButton label="Quote" pressed={editor.isActive("blockquote")} onClick={run((e) => e.chain().focus().toggleBlockquote().run())}><Quote size={16} /></ToolButton>
          <span className="editor-sep" aria-hidden />
          <ToolButton label="Link" pressed={editor.isActive("link")} onClick={() => setLinkUrl((editor.getAttributes("link").href as string | undefined) || "")}><Link2 size={16} /></ToolButton>
          <ToolButton label="Insert image" onClick={() => fileRef.current?.click()}><ImagePlus size={16} /></ToolButton>
          <ToolButton label="Insert icon" pressed={!!iconAt} onClick={toggleIconPicker}><Shapes size={16} /></ToolButton>
          <input ref={fileRef} type="file" hidden accept="image/*" multiple
            onChange={(e) => { const fs = Array.from(e.target.files || []); if (fs.length) insertImages(fs, "pick"); e.target.value = ""; }} />
        </div>
        <span className={uploading ? "editor-hint is-busy" : "editor-hint"} role="status">{uploading ? "Uploading image" : "Drop images here"}</span>
      </div>
      {linkUrl !== null && (
        <div className="editor-row">
          <input autoFocus className="input input-sm" aria-label="Link address" placeholder="https://example.com" value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyLink(); } if (e.key === "Escape") { e.stopPropagation(); setLinkUrl(null); } }} />
          <button type="button" className="btn btn-sm" onClick={applyLink}>Apply</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => { editor.chain().focus().unsetLink().run(); setLinkUrl(null); }}>Remove link</button>
        </div>
      )}
      <div className="editor-body"><EditorContent editor={editor} /></div>

      {menu && (
        // Placed from the caret's own rectangle: the one position that cannot be a class.
        <ul className="menu" role="listbox" aria-label="Abbreviations" style={{ top: menu.top + 4, left: menu.left }}>
          <AbbrRow active={idx === 0} label="None" hint="Keep typing" onHover={() => setIdx(0)} onPick={() => accept(0)} />
          {menu.items.map((it, i) => (
            <AbbrRow key={it.key} active={idx === i + 1} label={`$${it.key}`} hint={it.dynamic ? expand(it) : it.label}
              onHover={() => setIdx(i + 1)} onPick={() => accept(i + 1)} />
          ))}
        </ul>
      )}
      {iconAt && <IconPicker style={{ top: iconAt.top, left: iconAt.left }} onClose={() => { setIconAt(null); editor.commands.focus(); }} onPick={insertIcon} />}
    </div>
  );
}

function AbbrRow({ active, label, hint, onPick, onHover }: { active: boolean; label: string; hint: string; onPick: () => void; onHover: () => void }) {
  return (
    <li role="option" aria-selected={active} className={`menu-item${active ? " is-active" : ""}`}
      onMouseDown={(e) => { e.preventDefault(); onPick(); }} onMouseMove={() => { if (!active) onHover(); }}>
      <span className="mono">{label}</span>
      <span className="meta truncate push-end">{hint}</span>
    </li>
  );
}
