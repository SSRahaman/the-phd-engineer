"use client";
import { useState } from "react";
import { BookOpen, Rocket, Plug, RefreshCcw, Terminal, KanbanSquare, HardDrive, Info, Wrench, FolderGit2 } from "lucide-react";
import { GUIDE } from "@/lib/guide";
import { renderMarkdown } from "@/lib/markdown";

/*
  Guide book — the in-app onboarding manual: set the app up (dev / non-dev),
  create a project, connect Claude (CLI / Desktop / Chrome), the working loop that
  keeps context, and a reference of every command + MCP tool. A left section rail +
  the rendered markdown (tables and all). Same source is served to Claude via
  /api/guide, so the AI can re-read it in any surface.
*/

const ICONS: Record<string, React.ComponentType<{ size?: number; color?: string }>> = {
  overview: Info, install: Wrench, "quick-start": Rocket, connect: Plug, sop: RefreshCcw,
  commands: Terminal, boards: KanbanSquare, "claude-workspace": FolderGit2, backups: HardDrive,
};

export function GuideView() {
  const [active, setActive] = useState(GUIDE[0].id);
  const section = GUIDE.find((s) => s.id === active) ?? GUIDE[0];
  const Icon = ICONS[section.id] ?? BookOpen;

  return (
    <div>
      <header style={{ marginBottom: "1.1rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, display: "flex", alignItems: "center", gap: ".5rem" }}>
          <BookOpen size={22} color="var(--accent)" /> Guide
        </h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>Set up the app, connect Claude, and work so context is never lost. Claude can read this too (it&apos;s at <code>/api/guide</code>).</p>
      </header>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 220px) 1fr", gap: "1.5rem", alignItems: "start" }}>
        {/* section rail */}
        <nav style={{ position: "sticky", top: 12, display: "grid", gap: 2 }}>
          {GUIDE.map((s) => {
            const I = ICONS[s.id] ?? BookOpen;
            const on = s.id === active;
            return (
              <button key={s.id} onClick={() => setActive(s.id)} className="btn btn-ghost"
                style={{ justifyContent: "flex-start", textAlign: "left", fontSize: ".82rem", padding: ".45rem .6rem",
                  color: on ? "var(--accent)" : "var(--ink)", background: on ? "color-mix(in srgb, var(--accent) 12%, transparent)" : undefined, fontWeight: on ? 600 : 500 }}>
                <I size={15} /> {s.title}
              </button>
            );
          })}
        </nav>

        {/* content */}
        <article className="card phd-fade-in" key={section.id} style={{ padding: "1.4rem 1.6rem", maxWidth: 780 }}>
          <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".8rem" }}>
            <Icon size={18} color="var(--accent)" />
            <h2 style={{ fontSize: "1.2rem", fontWeight: 700 }}>{section.title}</h2>
          </div>
          <div className="phd-rich" dangerouslySetInnerHTML={{ __html: renderMarkdown(section.body) }} />
        </article>
      </div>
    </div>
  );
}
