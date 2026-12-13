"use client";
import { useLayoutEffect, useRef, useState } from "react";
import {
  Pencil, Eye, Columns2, Bold, Italic, Heading, List, ListOrdered, ListChecks,
  Code, Quote, Link2, Table, Minus, Maximize2, Minimize2, X, Slash, Sparkles,
} from "lucide-react";
import { renderMarkdown } from "@/lib/markdown";
import { toast } from "./Toaster";
import { IconPicker, iconMarkdown } from "./IconPicker";

/*
  The app's markdown field — big by default, with Edit / Preview / Split modes, a
  syntax toolbar, a "/" slash menu of blocks (the auto-suggest), and Normal /
  Half-page / Full-page sizing. Raw markdown in, rendered via renderMarkdown.
  Controlled: `value` + `onChange`. Used for Drive .md docs, project docs, memory.
*/

type Mode = "edit" | "preview" | "split";
type Size = "normal" | "half" | "full";

/** A markdown block the toolbar/slash-menu can insert. `wrap` surrounds the
 *  selection; `prefix` prepends each selected line; `snippet` inserts literal text. */
interface Action {
  id: string; label: string; hint: string; Icon?: React.ComponentType<{ size?: number }>;
  wrap?: [string, string, string]; prefix?: string; snippet?: string;
}
const ACTIONS: Action[] = [
  { id: "h1", label: "Heading 1", hint: "# ", Icon: Heading, prefix: "# " },
  { id: "h2", label: "Heading 2", hint: "## ", Icon: Heading, prefix: "## " },
  { id: "h3", label: "Heading 3", hint: "### ", prefix: "### " },
  { id: "bold", label: "Bold", hint: "**b**", Icon: Bold, wrap: ["**", "**", "bold"] },
  { id: "italic", label: "Italic", hint: "*i*", Icon: Italic, wrap: ["*", "*", "italic"] },
  { id: "code", label: "Inline code", hint: "`c`", Icon: Code, wrap: ["`", "`", "code"] },
  { id: "codeblock", label: "Code block", hint: "``` ```", Icon: Code, wrap: ["```\n", "\n```", "code"] },
  { id: "ul", label: "Bullet list", hint: "- ", Icon: List, prefix: "- " },
  { id: "ol", label: "Numbered list", hint: "1. ", Icon: ListOrdered, prefix: "1. " },
  { id: "check", label: "Checklist", hint: "- [ ] ", Icon: ListChecks, prefix: "- [ ] " },
  { id: "quote", label: "Quote", hint: "> ", Icon: Quote, prefix: "> " },
  { id: "link", label: "Link", hint: "[]()", Icon: Link2, wrap: ["[", "](https://)", "text"] },
  { id: "table", label: "Table", hint: "grid", Icon: Table, snippet: "\n| Col A | Col B |\n| --- | --- |\n| a | b |\n" },
  { id: "hr", label: "Divider", hint: "---", Icon: Minus, snippet: "\n\n---\n\n" },
];
const TOOLBAR = ["h2", "bold", "italic", "code", "ul", "ol", "check", "quote", "link", "table"];

/** Caret pixel position inside a textarea, via a mirror element (for the slash menu). */
function caretCoords(ta: HTMLTextAreaElement): { top: number; left: number } {
  const div = document.createElement("div");
  const s = getComputedStyle(ta);
  ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "paddingTop",
    "paddingLeft", "paddingRight", "paddingBottom", "borderWidth", "boxSizing"].forEach(
    (p) => { (div.style as unknown as Record<string, string>)[p] = s.getPropertyValue(p.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())); });
  div.style.position = "absolute"; div.style.visibility = "hidden"; div.style.whiteSpace = "pre-wrap";
  div.style.wordWrap = "break-word"; div.style.width = ta.clientWidth + "px";
  div.textContent = ta.value.substring(0, ta.selectionStart);
  const span = document.createElement("span"); span.textContent = "."; div.appendChild(span);
  document.body.appendChild(div);
  const top = span.offsetTop - ta.scrollTop, left = span.offsetLeft - ta.scrollLeft;
  document.body.removeChild(div);
  return { top, left };
}

export function MarkdownEditor({ value, onChange, placeholder, minHeight = 320 }: {
  value: string; onChange: (v: string) => void; placeholder?: string; minHeight?: number;
}) {
  const [mode, setMode] = useState<Mode>("edit");
  const [size, setSize] = useState<Size>("normal");
  const [slash, setSlash] = useState<{ from: number; top: number; left: number; query: string } | null>(null);
  const [pick, setPick] = useState(0);
  const [iconOpen, setIconOpen] = useState(false); // shared IconPicker (toolbar ✨)
  const [uploading, setUploading] = useState(false);
  const valueRef = useRef(value); valueRef.current = value; // latest value for the post-upload swap
  const taRef = useRef<HTMLTextAreaElement>(null);
  const selRef = useRef<[number, number] | null>(null); // selection to restore after a controlled update

  // Restore the caret/selection after a programmatic value change (controlled textarea).
  useLayoutEffect(() => {
    if (selRef.current && taRef.current) { const [a, b] = selRef.current; taRef.current.focus(); taRef.current.setSelectionRange(a, b); selRef.current = null; }
  });

  // >>> In NORMAL size, GROW the textarea to fit its content, so a long value is never
  // hidden below a fixed height. macOS hides the scrollbar, so an overflowing fixed-height
  // textarea reads as "the content got cut and I can't scroll to check it" (reported 3×).
  // Half/full keep a fixed, flex-filled scroll pane.
  useLayoutEffect(() => {
    const ta = taRef.current; if (!ta) return;
    if (size === "normal") { ta.style.height = "auto"; ta.style.height = `${Math.max(minHeight, ta.scrollHeight)}px`; }
    else ta.style.height = "100%"; // half/full: fill the fixed-height card and scroll inside it
  });

  /** Insert plain text at the caret — the seam the icon picker (and anything like it) uses. */
  function insertText(text: string) {
    const ta = taRef.current; if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd;
    selRef.current = [s + text.length, s + text.length];
    onChange(value.slice(0, s) + text + value.slice(e));
  }

  /*
    Paste or drop an IMAGE straight into the field.

    >>> WHY it was missing: this is a plain <textarea>, which silently ignores image
    data on paste — a screenshot simply vanished. Only RichEditor ever handled it, so
    every markdown field in the app (docs, memory, resource notes, Drive, the prompt
    template) had the same dead end. Uploading here fixes all of them at once.

    The bytes go to /api/uploads (images only, ≤10 MB, SVG scrubbed) and what lands in
    the document is ordinary markdown — `![name](url)` — so the text stays portable and
    survives export, exactly like a typed image link.
  */
  async function insertImages(files: File[]) {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    setUploading(true);
    // a visible placeholder, so a slow upload doesn't look like nothing happened
    const marker = `![uploading ${images.length > 1 ? `${images.length} images` : images[0].name}…]()`;
    insertText(marker);
    try {
      const urls: string[] = [];
      for (const f of images) {
        const res = await fetch(`/api/uploads?name=${encodeURIComponent(f.name || "image.png")}`, {
          method: "POST", headers: { "content-type": f.type || "application/octet-stream" }, body: await f.arrayBuffer(),
        });
        if (res.ok) urls.push((await res.json()).url);
      }
      const md = urls.map((u, i) => `![${images[i]?.name?.replace(/\.[^.]+$/, "") || "image"}](${u})`).join("\n") + (urls.length ? "\n" : "");
      // swap the placeholder for the real links (or drop it if every upload failed)
      onChange(valueRef.current.replace(marker, md));
      if (!urls.length) toast("Could not upload that image", "error");
    } catch { onChange(valueRef.current.replace(marker, "")); toast("Could not upload that image", "error"); }
    finally { setUploading(false); }
  }

  function apply(a: Action) {
    const ta = taRef.current; if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd, v = value;
    let next = v, caret: [number, number];
    if (a.wrap) {
      const [pre, post, ph] = a.wrap; const inner = v.slice(s, e) || ph;
      next = v.slice(0, s) + pre + inner + post + v.slice(e);
      caret = [s + pre.length, s + pre.length + inner.length];
    } else if (a.prefix) {
      const ls = v.lastIndexOf("\n", s - 1) + 1; // start of the first selected line
      const block = v.slice(ls, e); const prefixed = block.split("\n").map((l) => a.prefix + l).join("\n");
      next = v.slice(0, ls) + prefixed + v.slice(e);
      caret = [ls + prefixed.length, ls + prefixed.length];
    } else {
      const snip = a.snippet || ""; next = v.slice(0, s) + snip + v.slice(e); caret = [s + snip.length, s + snip.length];
    }
    selRef.current = caret; onChange(next);
  }

  // Slash-menu: open on "/" at a word boundary; filter blocks by what follows.
  function onInput(v: string) {
    onChange(v);
    const ta = taRef.current; if (!ta) { setSlash(null); return; }
    const before = v.slice(0, ta.selectionStart);
    const m = /(^|\s)\/([a-z0-9]*)$/i.exec(before);
    if (!m) { setSlash(null); return; }
    const from = ta.selectionStart - m[2].length - 1; // the '/' index
    const c = caretCoords(ta);
    setSlash({ from, top: c.top, left: c.left, query: m[2].toLowerCase() }); setPick(0);
  }
  const matches = slash ? ACTIONS.filter((a) => a.id.includes(slash.query) || a.label.toLowerCase().includes(slash.query)) : [];
  function runSlash(a: Action) {
    const ta = taRef.current; if (!ta || !slash) return;
    const v = value; const next = v.slice(0, slash.from) + v.slice(ta.selectionStart); // remove the "/query"
    selRef.current = [slash.from, slash.from]; onChange(next); setSlash(null);
    // apply the block on the next tick, once the "/query" is gone and caret restored
    requestAnimationFrame(() => { if (taRef.current) { taRef.current.setSelectionRange(slash.from, slash.from); apply(a); } });
  }
  function onKeyDown(e: React.KeyboardEvent) {
    if (!slash || !matches.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setPick((i) => (i + 1) % matches.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setPick((i) => (i - 1 + matches.length) % matches.length); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); runSlash(matches[pick]); }
    else if (e.key === "Escape") { e.preventDefault(); setSlash(null); }
  }

  const tbBtn = (a: Action) => (
    <button key={a.id} type="button" className="btn btn-ghost" title={a.label} onClick={() => apply(a)}
      style={{ padding: ".3rem .4rem", color: "var(--muted)" }}>
      {a.Icon ? <a.Icon size={15} /> : <span style={{ fontSize: ".72rem", fontWeight: 700 }}>{a.hint.trim()}</span>}
    </button>
  );
  const modeBtn = (m: Mode, Icon: React.ComponentType<{ size?: number }>, label: string) => (
    <button type="button" className="btn btn-ghost" title={label} onClick={() => setMode(m)}
      style={{ padding: ".3rem .45rem", color: mode === m ? "var(--accent)" : "var(--muted)", background: mode === m ? "color-mix(in srgb, var(--accent) 12%, transparent)" : undefined }}>
      <Icon size={15} />
    </button>
  );

  const filled = size !== "normal"; // half/full give the card a fixed height and let panes stretch
  const paneH = filled ? "100%" : minHeight;
  const showEdit = mode !== "preview", showView = mode !== "edit";

  return (
    <div className="card" style={{
      padding: 0, overflow: "hidden", display: "flex", flexDirection: "column",
      position: size === "full" ? "fixed" : "relative",
      ...(size === "full" ? { inset: 0, zIndex: 60, borderRadius: 0, margin: 0 } : {}),
      height: size === "full" ? "100vh" : size === "half" ? "58vh" : undefined,
    }}>
      {/* toolbar */}
      <div style={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center", padding: ".35rem", borderBottom: "1px solid var(--line)" }}>
        {modeBtn("edit", Pencil, "Edit")}
        {modeBtn("preview", Eye, "Preview")}
        {modeBtn("split", Columns2, "Split")}
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 .25rem" }} />
        {TOOLBAR.map((id) => tbBtn(ACTIONS.find((a) => a.id === id)!))}
        <button type="button" className="btn btn-ghost" title="Insert a cloud icon"
          onClick={() => setIconOpen((v) => !v)}
          style={{ padding: ".3rem .4rem", color: iconOpen ? "var(--accent)" : "var(--muted)", background: iconOpen ? "color-mix(in srgb, var(--accent) 12%, transparent)" : undefined }}>
          <Sparkles size={15} />
        </button>
        <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: ".2rem", fontSize: ".68rem", marginLeft: ".2rem" }}><Slash size={11} /> for blocks{uploading ? " · uploading image…" : " · paste an image"}</span>
        <span style={{ marginLeft: "auto", display: "flex", gap: 2 }}>
          <button type="button" className="btn btn-ghost" title="Half page" onClick={() => setSize((z) => (z === "half" ? "normal" : "half"))} style={{ padding: ".3rem .4rem", color: size === "half" ? "var(--accent)" : "var(--muted)" }}><Minimize2 size={15} /></button>
          <button type="button" className="btn btn-ghost" title="Full page" onClick={() => setSize((z) => (z === "full" ? "normal" : "full"))} style={{ padding: ".3rem .4rem", color: size === "full" ? "var(--accent)" : "var(--muted)" }}><Maximize2 size={15} /></button>
          {size === "full" && <button type="button" className="btn btn-ghost" title="Close full page" onClick={() => setSize("normal")} style={{ padding: ".3rem .4rem" }}><X size={15} /></button>}
        </span>
        {iconOpen && (
          <IconPicker style={{ top: 40, left: 8 }}
            onClose={() => setIconOpen(false)}
            onPick={(icon) => { insertText(iconMarkdown(icon) + " "); setIconOpen(false); }} />
        )}
      </div>

      {/* body — a flex row; each pane flexes to a 50/50 split, or fills when solo */}
      <div style={{ display: "flex", flex: filled ? 1 : undefined, minHeight: 0, background: "var(--surface)" }}>
        {showEdit && (
          <div style={{ position: "relative", flex: 1, minWidth: 0, minHeight: 0, borderRight: showView ? "1px solid var(--line)" : undefined }}>
            <textarea
              ref={taRef} className="input" value={value} placeholder={placeholder || "Write markdown…  press / for blocks"}
              onChange={(e) => onInput(e.target.value)} onKeyDown={onKeyDown} onBlur={() => setTimeout(() => setSlash(null), 120)}
              onPaste={(e) => { const f = Array.from(e.clipboardData?.files || []); if (f.some((x) => x.type.startsWith("image/"))) { e.preventDefault(); insertImages(f); } }}
              onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
              onDrop={(e) => { const f = Array.from(e.dataTransfer.files || []); if (f.some((x) => x.type.startsWith("image/"))) { e.preventDefault(); insertImages(f); } }}
              style={{ fontFamily: "ui-monospace, monospace", fontSize: ".84rem", lineHeight: 1.6, height: paneH, minHeight: filled ? 0 : minHeight, width: "100%", display: "block", border: 0, borderRadius: 0, resize: "none", background: "var(--surface)" }}
            />
            {slash && matches.length > 0 && (
              <ul role="listbox" className="phd-menu phd-fade-in" style={{ position: "absolute", top: slash.top + 22, left: Math.min(slash.left, 240), minWidth: 200 }}>
                {matches.map((a, i) => (
                  <li key={a.id} role="option" aria-selected={i === pick} className={`phd-menu-item${i === pick ? " is-active" : ""}`}
                    onMouseEnter={() => setPick(i)} onMouseDown={(ev) => { ev.preventDefault(); runSlash(a); }}>
                    {a.Icon ? <a.Icon size={13} /> : <span style={{ width: 13 }} />}
                    <span style={{ flex: 1 }}>{a.label}</span>
                    <code style={{ fontSize: ".68rem", opacity: .7 }}>{a.hint}</code>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {showView && (
          <div className="phd-rich" style={{ flex: 1, minWidth: 0, padding: ".7rem .9rem", overflowY: "auto", height: paneH, minHeight: minHeight }}
            dangerouslySetInnerHTML={{ __html: renderMarkdown(value) || "<p class='muted'>Nothing to preview yet.</p>" }} />
        )}
      </div>
    </div>
  );
}
