"use client";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Link from "@tiptap/extension-link";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { TextStyle } from "@tiptap/extension-text-style";
import { Color } from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import { useEffect, useRef, useState } from "react";
import {
  Bold, Italic, Strikethrough, Code, Heading1, Heading2, List, ListOrdered, ListChecks, Quote,
  Link2, ImagePlus, Table as TableIcon, Rows3, Columns3, Trash2, Baseline, Highlighter,
  AlignLeft, AlignCenter, AlignRight, Undo2, Redo2,
  ArrowUpToLine, ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, Merge, Split,
} from "lucide-react";
import { markdownToHtml, looksLikeMarkdown } from "@/lib/mdToHtml";
import { toast } from "./Toaster";

/*
  The DOC editor — a document surface for format="doc" notes.

  On top of the ordinary rich text it adds what a document needs: TABLES (insert, add/remove rows
  and columns, header row), COLOUR (text + highlight), and ALIGNMENT. Page furniture (header /
  footer) and the tab/page structure live one level up in NotesTab, because they are DOCUMENT
  PROPERTIES rather than editor marks — they become real parts of the exported .docx.

  >>> PASTING MARKDOWN: a pasted .md file (or any markdown-looking text) is converted to formatted
  rich text on the way in — headings, lists, tables, code, quotes and links all land as real nodes
  instead of raw `#`/`*` characters.
*/

const SWATCHES = ["#111827", "#4f46e5", "#0891b2", "#059669", "#d97706", "#dc2626", "#7c3aed", "#6b7280"];

async function uploadImage(file: File): Promise<string | null> {
  try {
    const res = await fetch(`/api/uploads?name=${encodeURIComponent(file.name || "image")}`, {
      method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file,
    });
    if (!res.ok) return null;
    return (await res.json()).url as string;
  } catch { return null; }
}

export function DocEditor({ value, onChange, placeholder }: { value: string; onChange: (html: string) => void; placeholder?: string }) {
  const last = useRef(value);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit,
      Placeholder.configure({ placeholder: placeholder || "Write the document…  (paste markdown and it converts automatically)" }),
      Link.configure({ openOnClick: false }),
      TaskList, TaskItem.configure({ nested: true }),
      Image.configure({ inline: false }),
      TableKit.configure({ table: { resizable: true } }),
      TextStyle, Color, Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
    ],
    content: value,
    editorProps: {
      attributes: { class: "phd-rich phd-doc", style: "outline:none;min-height:320px" },
      /* Markdown paste → formatted rich text. */
      handlePaste(view, event) {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        const html = event.clipboardData?.getData("text/html") ?? "";
        if (!html && text && looksLikeMarkdown(text)) {
          event.preventDefault();
          editorRef.current?.chain().focus().insertContent(markdownToHtml(text)).run();
          toast("Markdown converted to document formatting.", "success");
          return true;
        }
        const file = Array.from(event.clipboardData?.files ?? [])[0];
        if (file?.type.startsWith("image/")) {
          event.preventDefault();
          uploadImage(file).then((url) => insertImage(url));
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => { const html = e.getHTML(); last.current = html; onChange(html); },
  });
  /*
    The live editor, reachable from an async callback. Written in an EFFECT, not during render:
    a ref mutated while rendering is read-torn under concurrent rendering, and the linter is right
    to refuse it. The paste/upload handlers only ever run after commit, so an effect is soon enough.
  */
  const editorRef = useRef(editor);
  useEffect(() => { editorRef.current = editor; }, [editor]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  /*
    >>> An upload can finish AFTER the editor is gone (switch page, close the note). Calling
    .chain() on a destroyed tiptap instance throws and the image is lost with no explanation —
    so the liveness check is the insert's job, not each call site's.
  */
  const insertImage = (url: string | null) => {
    const e = editorRef.current;
    if (!url) { toast("That image could not be uploaded.", "error"); return; }
    if (!e || e.isDestroyed) { toast("The upload finished after you left this page — insert it again.", "warning"); return; }
    e.chain().focus().setImage({ src: url }).run();
  };

  // Re-sync when the caller swaps the content (switching tab or page).
  useEffect(() => {
    if (editor && value !== last.current) { last.current = value; editor.commands.setContent(value || "", { emitUpdate: false }); }
  }, [value, editor]);

  if (!editor) return <div className="card" style={{ padding: "1rem" }}><span className="muted" style={{ fontSize: ".8rem" }}>Loading editor…</span></div>;

  return (
    <div className="card" style={{ padding: 0, overflow: "hidden" }}>
      {/* toolbar */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: ".1rem", alignItems: "center", padding: ".35rem .5rem", borderBottom: "1px solid var(--line)", background: "var(--surface)" }}>
        <B title="Undo" act={() => editor.chain().focus().undo().run()}><Undo2 size={14} /></B>
        <B title="Redo" act={() => editor.chain().focus().redo().run()}><Redo2 size={14} /></B>
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 .25rem" }} />
        <B title="Bold" on={editor.isActive("bold")} act={() => editor.chain().focus().toggleBold().run()}><Bold size={14} /></B>
        <B title="Italic" on={editor.isActive("italic")} act={() => editor.chain().focus().toggleItalic().run()}><Italic size={14} /></B>
        <B title="Strikethrough" on={editor.isActive("strike")} act={() => editor.chain().focus().toggleStrike().run()}><Strikethrough size={14} /></B>
        <B title="Inline code" on={editor.isActive("code")} act={() => editor.chain().focus().toggleCode().run()}><Code size={14} /></B>
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 .25rem" }} />
        <B title="Heading 1" on={editor.isActive("heading", { level: 1 })} act={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}><Heading1 size={14} /></B>
        <B title="Heading 2" on={editor.isActive("heading", { level: 2 })} act={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={14} /></B>
        <B title="Bullet list" on={editor.isActive("bulletList")} act={() => editor.chain().focus().toggleBulletList().run()}><List size={14} /></B>
        <B title="Numbered list" on={editor.isActive("orderedList")} act={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered size={14} /></B>
        <B title="Checklist" on={editor.isActive("taskList")} act={() => editor.chain().focus().toggleTaskList().run()}><ListChecks size={14} /></B>
        <B title="Quote" on={editor.isActive("blockquote")} act={() => editor.chain().focus().toggleBlockquote().run()}><Quote size={14} /></B>
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 .25rem" }} />
        <B title="Align left" act={() => editor.chain().focus().setTextAlign("left").run()}><AlignLeft size={14} /></B>
        <B title="Align centre" act={() => editor.chain().focus().setTextAlign("center").run()}><AlignCenter size={14} /></B>
        <B title="Align right" act={() => editor.chain().focus().setTextAlign("right").run()}><AlignRight size={14} /></B>
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 .25rem" }} />

        {/* colour + highlight */}
        <span style={{ display: "inline-flex", alignItems: "center", gap: ".15rem" }} title="Text colour">
          <Baseline size={14} className="muted" />
          {SWATCHES.map((c) => (
            <button key={c} type="button" title={c} onClick={() => editor.chain().focus().setColor(c).run()}
              style={{ width: 13, height: 13, borderRadius: 3, background: c, border: "1px solid var(--line)", cursor: "pointer" }} />
          ))}
        </span>
        <B title="Highlight" on={editor.isActive("highlight")} act={() => editor.chain().focus().toggleHighlight({ color: "#fde68a" }).run()}><Highlighter size={14} /></B>
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 .25rem" }} />

        {/* table */}
        <B title="Insert table" act={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><TableIcon size={14} /></B>
        {editor.isActive("table") && (
          <>
            <B title="Add row below" act={() => editor.chain().focus().addRowAfter().run()}><Rows3 size={14} /></B>
            <B title="Add column after" act={() => editor.chain().focus().addColumnAfter().run()}><Columns3 size={14} /></B>
            <B title="Delete row" act={() => editor.chain().focus().deleteRow().run()}><Rows3 size={14} color="var(--danger)" /></B>
            <B title="Delete column" act={() => editor.chain().focus().deleteColumn().run()}><Columns3 size={14} color="var(--danger)" /></B>
            <B title="Delete table" act={() => editor.chain().focus().deleteTable().run()}><Trash2 size={14} color="var(--danger)" /></B>
          </>
        )}
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 .25rem" }} />
        <B title="Link" act={() => { const url = window.prompt("Link URL"); if (url) editor.chain().focus().setLink({ href: url }).run(); }}><Link2 size={14} /></B>
        <B title="Insert image" act={() => {
          const input = document.createElement("input"); input.type = "file"; input.accept = "image/*";
          input.onchange = async () => { const f = input.files?.[0]; if (f) insertImage(await uploadImage(f)); };
          input.click();
        }}><ImagePlus size={14} /></B>
      </div>

      {/*
        RIGHT-CLICK INSIDE A TABLE for the row/column actions. Table editing is positional — "add a
        column after THIS one" — so the controls belong where the pointer already is, not on a
        toolbar the user has to travel to and then aim from.
      */}
      <div style={{ padding: ".85rem 1rem" }}
        onContextMenu={(e) => {
          if (!editor.isActive("table")) return;      // outside a table, the browser menu is still the right one
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}>
        <EditorContent editor={editor} />
      </div>

      {menu && <TableMenu editor={editor} at={menu} close={() => setMenu(null)} />}
    </div>
  );
}

/** A toolbar button. Hoisted for the same reason as MenuItem — a component defined inside a render
    is a brand-new type each pass, so React remounts it and every hover/focus state is lost. */
function B({ on, title, children, act }: { on?: boolean; title: string; children: React.ReactNode; act: () => void }) {
  return (
    <button type="button" className="btn btn-ghost" title={title} onClick={act}
      style={{ padding: ".22rem .4rem", ...(on ? { color: "var(--accent)", background: "color-mix(in srgb,var(--accent) 12%,transparent)" } : {}) }}>
      {children}
    </button>
  );
}

/** One row of the table context menu. Hoisted: a component defined inside a render is a new type
    on every pass, which remounts it and loses focus/hover state. */
function MenuItem({ icon, label, onPick, danger }: { icon: React.ReactNode; label: string; onPick: () => void; danger?: boolean }) {
  return (
    <button type="button" className="btn btn-ghost" onClick={onPick}
      style={{ justifyContent: "flex-start", width: "100%", padding: ".3rem .55rem", fontSize: ".78rem", gap: ".45rem", ...(danger ? { color: "var(--danger)" } : {}) }}>
      {icon} {label}
    </button>
  );
}
const MenuSep = () => <div style={{ height: 1, background: "var(--line)", margin: ".2rem 0" }} />;
const MenuHead = ({ children }: { children: React.ReactNode }) => (
  <span className="muted" style={{ fontSize: ".64rem", fontWeight: 650, letterSpacing: ".05em", textTransform: "uppercase", padding: ".25rem .55rem" }}>{children}</span>
);

/** The table context menu: add/remove rows and columns, merge/split, delete the table. */
function TableMenu({ editor, at, close }: { editor: Editor; at: { x: number; y: number }; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Close on the next click anywhere, on Escape, or on scroll — a menu that outlives its moment is a bug.
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as globalThis.Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", key); window.removeEventListener("scroll", close, true); };
  }, [close]);

  // Keep the menu on screen when the click lands near the right or bottom edge.
  const [pos, setPos] = useState(at);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.min(at.x, Math.max(8, window.innerWidth - r.width - 8)),
      y: Math.min(at.y, Math.max(8, window.innerHeight - r.height - 8)),
    });
  }, [at]);

  const run = (fn: () => void) => () => { fn(); close(); };
  return (
    <div ref={ref} className="card" role="menu"
      style={{ position: "fixed", left: pos.x, top: pos.y, zIndex: 60, padding: ".25rem", minWidth: 208, display: "grid", gap: ".05rem", boxShadow: "0 10px 30px rgba(0,0,0,.18)" }}>
      <MenuHead>Row</MenuHead>
      <MenuItem icon={<ArrowUpToLine size={13} />} label="Insert row above" onPick={run(() => editor.chain().focus().addRowBefore().run())} />
      <MenuItem icon={<ArrowDownToLine size={13} />} label="Insert row below" onPick={run(() => editor.chain().focus().addRowAfter().run())} />
      <MenuItem icon={<Trash2 size={13} />} label="Delete row" danger onPick={run(() => editor.chain().focus().deleteRow().run())} />
      <MenuSep />
      <MenuHead>Column</MenuHead>
      <MenuItem icon={<ArrowLeftToLine size={13} />} label="Insert column left" onPick={run(() => editor.chain().focus().addColumnBefore().run())} />
      <MenuItem icon={<ArrowRightToLine size={13} />} label="Insert column right" onPick={run(() => editor.chain().focus().addColumnAfter().run())} />
      <MenuItem icon={<Trash2 size={13} />} label="Delete column" danger onPick={run(() => editor.chain().focus().deleteColumn().run())} />
      <MenuSep />
      <MenuItem icon={<Merge size={13} />} label="Merge cells" onPick={run(() => editor.chain().focus().mergeCells().run())} />
      <MenuItem icon={<Split size={13} />} label="Split cell" onPick={run(() => editor.chain().focus().splitCell().run())} />
      <MenuItem icon={<Rows3 size={13} />} label="Toggle header row" onPick={run(() => editor.chain().focus().toggleHeaderRow().run())} />
      <MenuItem icon={<Columns3 size={13} />} label="Toggle header column" onPick={run(() => editor.chain().focus().toggleHeaderColumn().run())} />
      <MenuSep />
      <MenuItem icon={<Trash2 size={13} />} label="Delete table" danger onPick={run(() => editor.chain().focus().deleteTable().run())} />
    </div>
  );
}
