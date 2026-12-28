"use client";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { TextStyle } from "@tiptap/extension-text-style";
import { Color } from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, Bold, Code,
  Columns3, Heading1, Heading2, Highlighter, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered, Merge, Quote,
  Redo2, Rows3, Split, Strikethrough, Table as TableIcon, Trash2, Undo2,
} from "lucide-react";
import { markdownToHtml, looksLikeMarkdown } from "@/lib/mdToHtml";
import { toast } from "./Toaster";
import { ToolButton } from "./ui/ToolButton";
import { useImageDrop } from "./ui/useFileDrop";
import { uploadImage, type UploadVia } from "./ui/uploadImage";

/*
  The DOCUMENT editor — for format="doc" notes. On top of ordinary rich text: tables, text colour,
  highlight and alignment. A document's header, footer, tabs and pages live one level up (NotesTab):
  they are properties of the document, not marks in the text.

  >>> Pasted markdown is converted to formatted text on the way in — headings, lists, tables and
  code land as real nodes instead of raw `#` and `*`.

  >>> Link comes from StarterKit (v3 ships it); adding the extension again registers it twice.
*/

/* Text colours a writer can pick. They are the DOCUMENT's content (kept in the exported .docx), not UI colours. */
const TEXT_COLORS = ["#111827", "#2f5bd3", "#0891b2", "#1a7f37", "#8a5a00", "#c62828", "#7c3aed", "#6b7280"];
const HIGHLIGHT = "#fde68a";

export function DocEditor({ value, onChange, placeholder, projectId }: {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  projectId?: string | null;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [uploads, setUploads] = useState(0), uploading = uploads > 0;
  const fileRef = useRef<HTMLInputElement>(null);
  const last = useRef(value);
  // What the handlers tiptap was created with must read fresh. Written in an effect, read after commit.
  const live = useRef({ onChange, projectId, editor: null as Editor | null });

  /*
    >>> An upload can finish AFTER the editor is gone (another page, the note closed). Calling
    `.chain()` on a destroyed instance throws, so the liveness check belongs to the insert.
  */
  async function insertImages(files: File[], via: UploadVia) {
    const { editor: ed, projectId } = live.current;
    setUploads((n) => n + 1);
    for (const file of files) {
      const r = await uploadImage(file, { projectId, via });
      if ("error" in r) { toast(r.error, "error"); continue; }
      if (!ed || ed.isDestroyed) { toast("The upload finished after you left this page. Insert the image again.", "warning"); return; }
      // >>> WHY: Tiptap selects a newly inserted block image. Append after it so the next image keeps both.
      const { from, to } = ed.state.selection;
      ed.chain().focus().insertContentAt(ed.isActive("image") ? to : { from, to },
        { type: "image", attrs: { src: r.url, alt: file.name } }).run();
    }
    setUploads((n) => n - 1);
  }

  const drop = useImageDrop((files) => void insertImages(files, "drop"));
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false } }),
      Placeholder.configure({ placeholder: placeholder || "Write the document. Pasted markdown is converted." }),
      TaskList, TaskItem.configure({ nested: true }),
      Image.configure({ inline: false }),
      TableKit.configure({ table: { resizable: true } }),
      TextStyle, Color, Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
    ],
    content: value,
    editorProps: {
      attributes: { class: "phd-rich phd-doc" },
      handlePaste(_view, event) {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        const html = event.clipboardData?.getData("text/html") ?? "";
        if (!html && text && looksLikeMarkdown(text)) {
          event.preventDefault();
          live.current.editor?.chain().focus().insertContent(markdownToHtml(text)).run();
          return true;
        }
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
        if (files.length) { event.preventDefault(); void insertImages(files, "paste"); return true; }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => { const html = e.getHTML(); last.current = html; live.current.onChange(html); },
  });
  useEffect(() => { live.current = { onChange, projectId, editor }; });

  // The owner swapped the content (another tab or page of the document).
  useEffect(() => {
    if (editor && value !== last.current) { last.current = value; editor.commands.setContent(value || "", { emitUpdate: false }); }
  }, [value, editor]);

  if (!editor) return <div className="editor"><div className="editor-body muted">Loading the editor</div></div>;

  const on = (name: string, attrs?: Record<string, unknown>) => editor.isActive(name, attrs);
  const cmd = () => editor.chain().focus();
  function applyLink() {
    const url = (linkUrl || "").trim();
    if (url) cmd().setLink({ href: url }).run(); else cmd().unsetLink().run();
    setLinkUrl(null);
  }

  return (
    <div className={drop.over ? "editor is-over" : "editor"} {...drop.handlers}>
      <div className="editor-head">
        <div className="editor-bar" role="toolbar" aria-label="Formatting">
          <ToolButton label="Undo" onClick={() => cmd().undo().run()}><Undo2 size={16} /></ToolButton>
          <ToolButton label="Redo" onClick={() => cmd().redo().run()}><Redo2 size={16} /></ToolButton>
          <span className="editor-sep" aria-hidden />
          <ToolButton label="Bold" pressed={on("bold")} onClick={() => cmd().toggleBold().run()}><Bold size={16} /></ToolButton>
          <ToolButton label="Italic" pressed={on("italic")} onClick={() => cmd().toggleItalic().run()}><Italic size={16} /></ToolButton>
          <ToolButton label="Strikethrough" pressed={on("strike")} onClick={() => cmd().toggleStrike().run()}><Strikethrough size={16} /></ToolButton>
          <ToolButton label="Inline code" pressed={on("code")} onClick={() => cmd().toggleCode().run()}><Code size={16} /></ToolButton>
          <span className="editor-sep" aria-hidden />
          <ToolButton label="Heading 1" pressed={on("heading", { level: 1 })} onClick={() => cmd().toggleHeading({ level: 1 }).run()}><Heading1 size={16} /></ToolButton>
          <ToolButton label="Heading 2" pressed={on("heading", { level: 2 })} onClick={() => cmd().toggleHeading({ level: 2 }).run()}><Heading2 size={16} /></ToolButton>
          <ToolButton label="Bullet list" pressed={on("bulletList")} onClick={() => cmd().toggleBulletList().run()}><List size={16} /></ToolButton>
          <ToolButton label="Numbered list" pressed={on("orderedList")} onClick={() => cmd().toggleOrderedList().run()}><ListOrdered size={16} /></ToolButton>
          <ToolButton label="Checklist" pressed={on("taskList")} onClick={() => cmd().toggleTaskList().run()}><ListChecks size={16} /></ToolButton>
          <ToolButton label="Quote" pressed={on("blockquote")} onClick={() => cmd().toggleBlockquote().run()}><Quote size={16} /></ToolButton>
          <span className="editor-sep" aria-hidden />
          <ToolButton label="Align left" pressed={editor.isActive({ textAlign: "left" })} onClick={() => cmd().setTextAlign("left").run()}><AlignLeft size={16} /></ToolButton>
          <ToolButton label="Align centre" pressed={editor.isActive({ textAlign: "center" })} onClick={() => cmd().setTextAlign("center").run()}><AlignCenter size={16} /></ToolButton>
          <ToolButton label="Align right" pressed={editor.isActive({ textAlign: "right" })} onClick={() => cmd().setTextAlign("right").run()}><AlignRight size={16} /></ToolButton>
          <span className="editor-sep" aria-hidden />
          <span className="row" role="group" aria-label="Text colour">
            {TEXT_COLORS.map((c) => (
              // A colour the writer picks for their own text: content, not a UI colour.
              <button key={c} type="button" className="color-chip" aria-label={`Text colour ${c}`} style={{ background: c }}
                onMouseDown={(e) => e.preventDefault()} onClick={() => cmd().setColor(c).run()} />
            ))}
          </span>
          <ToolButton label="Highlight" pressed={on("highlight")} onClick={() => cmd().toggleHighlight({ color: HIGHLIGHT }).run()}><Highlighter size={16} /></ToolButton>
          <span className="editor-sep" aria-hidden />
          <ToolButton label="Insert table" onClick={() => cmd().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><TableIcon size={16} /></ToolButton>
          {on("table") && (
            <>
              <ToolButton label="Add row below" onClick={() => cmd().addRowAfter().run()}><ArrowDownToLine size={16} /></ToolButton>
              <ToolButton label="Add column after" onClick={() => cmd().addColumnAfter().run()}><ArrowRightToLine size={16} /></ToolButton>
              <ToolButton label="Delete row" danger onClick={() => cmd().deleteRow().run()}><Rows3 size={16} /></ToolButton>
              <ToolButton label="Delete column" danger onClick={() => cmd().deleteColumn().run()}><Columns3 size={16} /></ToolButton>
              <ToolButton label="Delete table" danger onClick={() => cmd().deleteTable().run()}><Trash2 size={16} /></ToolButton>
            </>
          )}
          <span className="editor-sep" aria-hidden />
          <ToolButton label="Link" pressed={on("link")} onClick={() => setLinkUrl((editor.getAttributes("link").href as string | undefined) || "")}><Link2 size={16} /></ToolButton>
          <ToolButton label="Insert image" onClick={() => fileRef.current?.click()}><ImagePlus size={16} /></ToolButton>
          <input ref={fileRef} type="file" hidden accept="image/*" multiple
            onChange={(e) => { const files = Array.from(e.target.files ?? []); if (files.length) void insertImages(files, "pick"); e.target.value = ""; }} />
        </div>
        <span className={uploading ? "editor-hint is-busy" : "editor-hint"} role="status">{uploading ? "Uploading image" : "Drop images here"}</span>
      </div>
      {linkUrl !== null && (
        <div className="editor-row">
          <input autoFocus className="input input-sm" aria-label="Link address" placeholder="https://example.com" value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyLink(); } if (e.key === "Escape") { e.stopPropagation(); setLinkUrl(null); } }} />
          <button type="button" className="btn btn-sm" onClick={applyLink}>Apply</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => { cmd().unsetLink().run(); setLinkUrl(null); }}>Remove link</button>
        </div>
      )}

      {/*
        Right-click inside a table for the row and column actions: table editing is positional
        ("a column after THIS one"), so the controls belong where the pointer already is. Outside a
        table the browser's own menu is still the right one. The toolbar carries the same actions
        for touch and keyboard.
      */}
      <div className="editor-body" onContextMenu={(e) => { if (!editor.isActive("table")) return; e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
        <EditorContent editor={editor} />
      </div>
      {menu && <TableMenu editor={editor} at={menu} close={() => setMenu(null)} />}
    </div>
  );
}

function MenuRow({ icon, label, onPick, danger }: { icon: ReactNode; label: string; onPick: () => void; danger?: boolean }) {
  return <button type="button" role="menuitem" className={`menu-item${danger ? " is-danger" : ""}`} onClick={onPick}>{icon} {label}</button>;
}

/** The table's context menu: rows, columns, merge and split, delete. */
function TableMenu({ editor, at, close }: { editor: Editor; at: { x: number; y: number }; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // A menu that outlives its moment is a bug: the next click, Escape or a scroll closes it.
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as globalThis.Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", key); window.removeEventListener("scroll", close, true); };
  }, [close]);
  // Kept on screen when the click lands near the right or bottom edge (the menu is about 220 × 400).
  const x = Math.max(8, Math.min(at.x, window.innerWidth - 228)), y = Math.max(8, Math.min(at.y, window.innerHeight - 340));
  const run = (fn: () => void) => () => { fn(); close(); };
  const cmd = () => editor.chain().focus();
  return (
    <div ref={ref} className="menu" role="menu" aria-label="Table" style={{ left: x, top: y }}>
      <div className="menu-label">Row</div>
      <MenuRow icon={<ArrowUpToLine size={14} />} label="Insert row above" onPick={run(() => cmd().addRowBefore().run())} />
      <MenuRow icon={<ArrowDownToLine size={14} />} label="Insert row below" onPick={run(() => cmd().addRowAfter().run())} />
      <MenuRow icon={<Trash2 size={14} />} label="Delete row" danger onPick={run(() => cmd().deleteRow().run())} />
      <div className="menu-sep" />
      <div className="menu-label">Column</div>
      <MenuRow icon={<ArrowLeftToLine size={14} />} label="Insert column left" onPick={run(() => cmd().addColumnBefore().run())} />
      <MenuRow icon={<ArrowRightToLine size={14} />} label="Insert column right" onPick={run(() => cmd().addColumnAfter().run())} />
      <MenuRow icon={<Trash2 size={14} />} label="Delete column" danger onPick={run(() => cmd().deleteColumn().run())} />
      <div className="menu-sep" />
      <MenuRow icon={<Merge size={14} />} label="Merge cells" onPick={run(() => cmd().mergeCells().run())} />
      <MenuRow icon={<Split size={14} />} label="Split cell" onPick={run(() => cmd().splitCell().run())} />
      <MenuRow icon={<Rows3 size={14} />} label="Toggle header row" onPick={run(() => cmd().toggleHeaderRow().run())} />
      <MenuRow icon={<Columns3 size={14} />} label="Toggle header column" onPick={run(() => cmd().toggleHeaderColumn().run())} />
      <div className="menu-sep" />
      <MenuRow icon={<Trash2 size={14} />} label="Delete table" danger onPick={run(() => cmd().deleteTable().run())} />
    </div>
  );
}
