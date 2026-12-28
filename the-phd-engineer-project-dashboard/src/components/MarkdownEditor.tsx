"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import {
  Bold, Code, Columns2, Eye, Heading, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered, Maximize2, Minimize2,
  PanelBottom, Pencil, Quote, Shapes, Table,
} from "lucide-react";
import { createPortal } from "react-dom";
import { useModal } from "./ui/useModal";
import { renderMarkdown } from "@/lib/markdown";
import { wrapSelection } from "@/lib/mdInline";
import { toast } from "./Toaster";
import { IconPicker, iconMarkdown } from "./IconPicker";
import { useImageDrop } from "./ui/useFileDrop";
import { ToolButton } from "./ui/ToolButton";
import { uploadImage, type UploadVia } from "./ui/uploadImage";
import { getJson } from "./ui/useFetched";
import {
  applyPick, findTrigger, matchSkills, pickerKey, pickerStatus, toPickerSkills,
  type PickerLoad, type PickerSkill, type SkillTrigger,
} from "./skills/skillPicker";

/*
  The markdown field: write, preview or both side by side; a toolbar of the common blocks; a "/"
  menu of every block; and three sizes (it grows with its text, half the window, the whole window).
  Controlled: `value` + `onChange`. Raw markdown in, rendered through `renderMarkdown`.

  >>> A pasted or dropped IMAGE is uploaded and lands as ordinary markdown — `![name](url)` — so
  the text stays portable. `projectId` says which project it belongs to (see ui/uploadImage).

  >>> `skillPicker`: "//" at the start of a word opens a searchable list of the published skills
  (the App global skills) and inserts a reference Claude acts on, `skill:<name>` as inline code.
  Every decision is in skills/skillPicker.ts (tested); this file draws it. The block menu and the
  skill list share ONE positioned element, so the caret position stays the file's one inline style.
*/

/*
  The published skills, fetched once for every editor on the page and kept a minute.
  >>> WHY `published=1&state=published`: a reference only helps when Claude can load it, and Claude
  is only ever given published versions. A failure is not kept, so the next "//" asks again.
*/
let skillsCache: { at: number; skills: PickerSkill[] } | null = null;
async function loadSkills(): Promise<PickerSkill[] | null> {
  if (skillsCache && Date.now() - skillsCache.at < 60_000) return skillsCache.skills;
  const { data, status } = await getJson("/api/skills?published=1&state=published");
  if (status !== null) return null;
  skillsCache = { at: Date.now(), skills: toPickerSkills(data) };
  return skillsCache.skills;
}

type Mode = "edit" | "preview" | "split";
type Size = "normal" | "half" | "full";

/** `wrap` surrounds the selection, `prefix` starts each selected line, `snippet` is inserted as it is. */
interface Action {
  id: string; label: string; hint: string; Icon?: ComponentType<{ size?: number }>;
  wrap?: [string, string, string]; prefix?: string; snippet?: string;
}
const ACTIONS: Action[] = [
  { id: "h1", label: "Heading 1", hint: "# ", prefix: "# " },
  { id: "h2", label: "Heading 2", hint: "## ", Icon: Heading, prefix: "## " },
  { id: "h3", label: "Heading 3", hint: "### ", prefix: "### " },
  { id: "bold", label: "Bold", hint: "**b**", Icon: Bold, wrap: ["**", "**", "bold"] },
  { id: "italic", label: "Italic", hint: "*i*", Icon: Italic, wrap: ["*", "*", "italic"] },
  { id: "code", label: "Inline code", hint: "`c`", Icon: Code, wrap: ["`", "`", "code"] },
  { id: "codeblock", label: "Code block", hint: "```", wrap: ["```\n", "\n```", "code"] },
  { id: "ul", label: "Bullet list", hint: "- ", Icon: List, prefix: "- " },
  { id: "ol", label: "Numbered list", hint: "1. ", Icon: ListOrdered, prefix: "1. " },
  { id: "check", label: "Checklist", hint: "- [ ] ", Icon: ListChecks, prefix: "- [ ] " },
  { id: "quote", label: "Quote", hint: "> ", Icon: Quote, prefix: "> " },
  { id: "link", label: "Link", hint: "[]()", Icon: Link2, wrap: ["[", "](https://)", "text"] },
  { id: "table", label: "Table", hint: "| |", Icon: Table, snippet: "\n| Col A | Col B |\n| --- | --- |\n| a | b |\n" },
  { id: "hr", label: "Divider", hint: "---", snippet: "\n\n---\n\n" },
];
const TOOLBAR = ["h2", "bold", "italic", "code", "ul", "ol", "check", "quote", "link", "table"]
  .map((id) => ACTIONS.find((a) => a.id === id)).filter((a): a is Action => !!a);
const MODES: { id: Mode; label: string; Icon: ComponentType<{ size?: number }> }[] = [
  { id: "edit", label: "Write", Icon: Pencil }, { id: "preview", label: "Preview", Icon: Eye }, { id: "split", label: "Side by side", Icon: Columns2 },
];

/** Where the caret is inside a textarea, measured with a hidden mirror (for the "/" menu). */
function caretCoords(ta: HTMLTextAreaElement): { top: number; left: number } {
  const div = document.createElement("div");
  const s = getComputedStyle(ta);
  for (const p of ["font-family", "font-size", "font-weight", "line-height", "letter-spacing", "padding-top", "padding-left", "padding-right", "padding-bottom", "border-width", "box-sizing"]) {
    div.style.setProperty(p, s.getPropertyValue(p));
  }
  div.style.position = "absolute"; div.style.visibility = "hidden"; div.style.whiteSpace = "pre-wrap";
  div.style.overflowWrap = "break-word"; div.style.width = `${ta.clientWidth}px`;
  div.textContent = ta.value.substring(0, ta.selectionStart);
  const span = document.createElement("span"); span.textContent = "."; div.appendChild(span);
  document.body.appendChild(div);
  const at = { top: span.offsetTop - ta.scrollTop, left: span.offsetLeft - ta.scrollLeft };
  div.remove();
  return at;
}

export function MarkdownEditor({ value, onChange, placeholder, rows = 12, projectId, skillPicker = false, autoFocus, id, "aria-labelledby": labelledBy, preview }: {
  id?: string;
  "aria-labelledby"?: string;
  preview?: (value: string) => string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  /** The least height, in lines of text. It grows with its content from there. */
  rows?: number;
  projectId?: string | null;
  /** "//" opens the skill picker (the project prompt). Off elsewhere. */
  skillPicker?: boolean;
  /** A person has just opened it: the keyboard goes on behind the text. Not for one that opens by itself with unsaved words. */
  autoFocus?: boolean;
}) {
  const [mode, setMode] = useState<Mode>("edit");
  const [size, setSize] = useState<Size>("normal");
  const [slash, setSlash] = useState<{ from: number; top: number; left: number; query: string } | null>(null);
  const [pick, setPick] = useState(0);
  const [skill, setSkill] = useState<(SkillTrigger & { top: number; left: number }) | null>(null);
  const [library, setLibrary] = useState<{ load: PickerLoad; skills: PickerSkill[] }>({ load: "loading", skills: [] });
  const listId = useId();
  const [iconOpen, setIconOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  useModal(frame, size === "full", () => setSize("normal"));
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const drop = useImageDrop((files) => void insertImages(files, "drop"), mode === "preview" || uploading);
  const latest = useRef({ value, onChange });        // what an upload finds when it finishes
  const placeholderRef = useRef("");                 // what stands in the text while an upload is under way
  const selRef = useRef<[number, number] | null>(autoFocus ? [value.length, value.length] : null);   // the selection to set: at the start, and after a programmatic change
  useEffect(() => { latest.current = { value, onChange }; });
  /*
    >>> RULE: an editor that is gone writes nothing (#card1372). The words can have gone on in another one by the time its
    upload ends, and the text of that time would replace them. So the placeholder goes with the editor.
  */
  useLayoutEffect(() => () => {
    const marker = placeholderRef.current;
    placeholderRef.current = "";
    if (marker) latest.current.onChange(latest.current.value.replace(marker, ""));
  }, []);

  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    if (selRef.current) { const [a, b] = selRef.current; ta.focus(); ta.setSelectionRange(a, b); selRef.current = null; }
    /*
      >>> At its normal size the field GROWS with its text. A fixed height with a hidden scrollbar
      (macOS) reads as "my text was cut off". The half and full sizes scroll inside instead.
    */
    ta.style.height = "";
    if (size === "normal") ta.style.height = `${ta.scrollHeight}px`;
  });

  function insertText(text: string) {
    const ta = taRef.current;
    if (!ta) return;
    const s = ta.selectionStart;
    selRef.current = [s + text.length, s + text.length];
    onChange(value.slice(0, s) + text + value.slice(ta.selectionEnd));
  }

  async function insertImages(files: File[], via: UploadVia) {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    setUploading(true);
    // A visible placeholder, so a slow upload does not look like nothing happened.
    const marker = `![uploading ${images.length > 1 ? `${images.length} images` : images[0].name}]()`;
    insertText(marker);
    placeholderRef.current = marker;
    const lines: string[] = [];
    let failed = "";
    for (const f of images) {
      const r = await uploadImage(f, { projectId, via });
      if ("error" in r) failed = r.error;
      else lines.push(`![${f.name.replace(/\.[^.]+$/, "") || "image"}](${r.url})`);
    }
    const gone = !placeholderRef.current;
    placeholderRef.current = "";
    if (!gone) latest.current.onChange(latest.current.value.replace(marker, lines.length ? `${lines.join("\n")}\n` : ""));
    if (failed) toast(failed, "error");
    else if (gone) toast("The upload finished after you left this page. Insert the image again.", "warning");
    setUploading(false);
  }

  function apply(a: Action) {
    const ta = taRef.current;
    if (!ta) return;
    // >>> WHY from the field and not from `value`: the "/" menu removes the typed command first and calls this a
    // moment later, when `value` here is still the text with the command in it.
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    if (a.wrap) {
      const wrapped = wrapSelection(v, s, e, a.wrap);
      selRef.current = wrapped.select;
      onChange(wrapped.value);
    } else if (a.prefix) {
      const ls = v.lastIndexOf("\n", s - 1) + 1;   // start of the first selected line
      const block = v.slice(ls, e).split("\n").map((l) => a.prefix + l).join("\n");
      selRef.current = [ls + block.length, ls + block.length];
      onChange(v.slice(0, ls) + block + v.slice(e));
    } else {
      const snip = a.snippet || "";
      selRef.current = [s + snip.length, s + snip.length];
      onChange(v.slice(0, s) + snip + v.slice(e));
    }
  }

  // Where a menu opens: under the caret, in viewport coordinates — the menu is `position: fixed`,
  // so nothing around the field can clip it.
  function spot(ta: HTMLTextAreaElement, width: number): { top: number; left: number } {
    const box = ta.getBoundingClientRect(), caret = caretCoords(ta);
    return { top: box.top + caret.top + 24, left: Math.max(8, Math.min(box.left + caret.left, window.innerWidth - width)) };
  }

  // "//" at the start of a word opens the skill picker; "/" the block menu. Both filter by what follows.
  function onInput(v: string) {
    onChange(v);
    const ta = taRef.current;
    const t = ta && skillPicker ? findTrigger(v, ta.selectionStart) : null;
    if (ta && t) {
      if (!skill) {
        setPick(0);
        setLibrary((l) => (l.load === "ready" ? l : { load: "loading", skills: l.skills }));
        void loadSkills().then((skills) => setLibrary(skills ? { load: "ready", skills } : { load: "failed", skills: [] }));
      } else if (t.query !== skill.query) setPick(0);
      // The list stays where it opened while the name is typed; only a new "//" places it again.
      setSkill({ ...t, ...(skill ? { top: skill.top, left: skill.left } : spot(ta, 340)) });
      setSlash(null);
      return;
    }
    setSkill(null);
    const m = ta ? /(^|\s)\/([a-z0-9]*)$/i.exec(v.slice(0, ta.selectionStart)) : null;
    if (!ta || !m) { setSlash(null); return; }
    setSlash({ from: ta.selectionStart - m[2].length - 1, query: m[2].toLowerCase(), ...spot(ta, 230) });
    setPick(0);
  }
  const found = skill ? matchSkills(library.skills, skill.query) : { shown: [], total: 0 };
  function insertSkill(s: PickerSkill) {
    const ta = taRef.current;
    if (!ta || !skill) return;
    const next = applyPick(value, ta.selectionStart, skill, s.name);
    selRef.current = [next.caret, next.caret];
    onChange(next.text);
    setSkill(null);
  }
  const matches = slash ? ACTIONS.filter((a) => a.id.includes(slash.query) || a.label.toLowerCase().includes(slash.query)) : [];
  function runSlash(a: Action) {
    const ta = taRef.current;
    if (!ta || !slash) return;
    const from = slash.from;
    selRef.current = [from, from];
    onChange(value.slice(0, from) + value.slice(ta.selectionStart));   // remove the "/query"
    setSlash(null);
    // Apply the block once the "/query" is gone and the caret is back.
    requestAnimationFrame(() => { if (taRef.current) { taRef.current.setSelectionRange(from, from); apply(a); } });
  }
  function onKeyDown(e: KeyboardEvent) {
    if (skill) {
      const k = pickerKey(e.key, pick, found.shown.length);
      if (!k) { if (e.key === "Enter") setSkill(null); return; }
      e.preventDefault();
      if (k.type === "close") { e.stopPropagation(); setSkill(null); }
      else if (k.type === "move") setPick(k.index);
      else insertSkill(found.shown[k.index]);
      return;
    }
    if (e.key === "Escape" && size === "full" && !slash) { e.stopPropagation(); setSize("normal"); return; }
    if (!slash || !matches.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setPick((i) => (i + 1) % matches.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setPick((i) => (i - 1 + matches.length) % matches.length); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); runSlash(matches[pick]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setSlash(null); }
  }
  // One positioned list: the skills while "//" is open, else the blocks while "/" has matches.
  const menu = skill ?? (slash && matches.length > 0 ? slash : null);
  const hasImage = (files: FileList | undefined | null) => Array.from(files || []).some((x) => x.type.startsWith("image/"));

  const full = size === "full";
  const editor = (
    <div ref={frame} role={full ? "dialog" : undefined} aria-modal={full || undefined} aria-label={full ? "Markdown editor" : undefined}
      tabIndex={full ? -1 : undefined}
      onKeyDown={(event) => {
        if (full && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          setSize("normal");
        }
      }} {...drop.handlers} className={`editor${drop.over ? " is-over" : ""}${size === "half" ? " is-half" : size === "full" ? " is-full" : ""}`}>
      <div className="editor-head">
        <div className="editor-bar" role="toolbar" aria-label="Markdown">
          {MODES.map(({ id, label, Icon }) => (
            <ToolButton key={id} label={label} pressed={mode === id} onClick={() => setMode(id)}><Icon size={16} /></ToolButton>
          ))}
          <span className="row">
            <ToolButton label="Half the window" pressed={size === "half"} onClick={() => setSize((z) => (z === "half" ? "normal" : "half"))}><PanelBottom size={16} /></ToolButton>
            <ToolButton label={size === "full" ? "Exit full screen" : "Full screen"} pressed={size === "full"} onClick={() => setSize((z) => (z === "full" ? "normal" : "full"))}>
              {size === "full" ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </ToolButton>
          </span>
          <span className="editor-sep" aria-hidden />
          {TOOLBAR.map((a) => (
            <ToolButton key={a.id} label={a.label} onClick={() => apply(a)}>{a.Icon ? <a.Icon size={16} /> : a.hint.trim()}</ToolButton>
          ))}
          <ToolButton label="Insert image" disabled={mode === "preview" || uploading} onClick={() => fileRef.current?.click()}><ImagePlus size={16} /></ToolButton>
          <input ref={fileRef} type="file" hidden accept="image/*" multiple
            onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; if (files.length) void insertImages(files, "pick"); }} />
          <ToolButton label="Insert icon" pressed={iconOpen} onClick={() => setIconOpen((v) => !v)}><Shapes size={16} /></ToolButton>
        </div>
        <span className={uploading ? "editor-hint is-busy" : "editor-hint"} role="status">
          {uploading ? "Uploading image"
            : skill ? pickerStatus(library.load, skill.query, found, library.skills.length)
              : mode === "preview" ? "Choose Write to add images"
                : skillPicker ? "Drop images or type / for blocks, // for skills" : "Drop images or type / for blocks"}
        </span>
      </div>
      {iconOpen && (
        <IconPicker onClose={() => setIconOpen(false)} onPick={(icon) => { insertText(`${iconMarkdown(icon)} `); setIconOpen(false); }} />
      )}

      <div className="editor-panes">
        {mode !== "preview" && (
          <div className="editor-pane">
            <textarea
              ref={taRef} id={id} aria-labelledby={labelledBy} className="editor-text" rows={rows} value={value} aria-label={placeholder || "Markdown"} placeholder={placeholder || "Write markdown"}
              aria-autocomplete="list" aria-controls={menu ? listId : undefined}
              aria-activedescendant={menu && (skill ? found.shown.length : matches.length) > 0 ? `${listId}-${pick}` : undefined}
              onChange={(e) => onInput(e.target.value)} onKeyDown={onKeyDown} onBlur={() => setTimeout(() => { setSlash(null); setSkill(null); }, 120)}
              onPaste={(e) => { if (hasImage(e.clipboardData?.files)) { e.preventDefault(); void insertImages(Array.from(e.clipboardData.files), "paste"); } }}
            />
            {menu && (
              // Placed at the caret: the one position that cannot be a class.
              <ul id={listId} role="listbox" aria-label={skill ? "Skills" : "Blocks"} className={`menu${skill ? " skill-menu" : ""}`} style={{ top: menu.top, left: menu.left }}>
                {skill ? (
                  found.shown.length === 0 ? (
                    <li role="option" aria-selected={false} aria-disabled="true" className="menu-item">
                      {pickerStatus(library.load, skill.query, found, library.skills.length)}
                    </li>
                  ) : found.shown.map((s, i) => (
                    <li key={s.name} id={`${listId}-${i}`} role="option" aria-selected={i === pick} className={`menu-item${i === pick ? " is-active" : ""}`}
                      onMouseMove={() => { if (i !== pick) setPick(i); }} onMouseDown={(ev) => { ev.preventDefault(); insertSkill(s); }}>
                      <span className="grow skill-option">
                        <span className="truncate">{s.title}</span>
                        {s.description && <span className="meta truncate">{s.description}</span>}
                      </span>
                      <code className="meta">{s.name}</code>
                    </li>
                  ))
                ) : matches.map((a, i) => (
                  <li key={a.id} id={`${listId}-${i}`} role="option" aria-selected={i === pick} className={`menu-item${i === pick ? " is-active" : ""}`}
                    onMouseMove={() => { if (i !== pick) setPick(i); }} onMouseDown={(ev) => { ev.preventDefault(); runSlash(a); }}>
                    <span className="grow">{a.label}</span>
                    <code className="meta">{a.hint.trim()}</code>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {mode !== "edit" && (
          <div className="editor-pane editor-preview phd-rich"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(preview ? preview(value) : value) || "<p>Nothing to preview yet.</p>" }} />
        )}
      </div>
    </div>
  );
  return full ? createPortal(editor, document.body) : editor;
}
