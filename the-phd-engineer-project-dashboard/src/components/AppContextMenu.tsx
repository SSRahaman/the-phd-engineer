"use client";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard, Waypoints, KanbanSquare, FolderGit2, SquarePen, Zap, KeyRound, RefreshCw,
} from "lucide-react";

/*
  Custom right-click menu whose options adapt to the module you're in (user
  directive). Shift+right-click always yields the native browser menu (escape
  hatch). Options are navigation-first so they work app-wide without per-page
  wiring; the module-specific action leads the list.
*/

type Opt = { label: string; icon: React.ComponentType<{ size?: number }>; href?: string; event?: string };

function optionsFor(path: string): Opt[] {
  const common: Opt[] = [
    { label: "Dashboard", icon: LayoutDashboard, href: "/" },
    { label: "Mind-maps", icon: Waypoints, href: "/flow" },
    { label: "Boards", icon: KanbanSquare, href: "/boards" },
    { label: "Projects", icon: FolderGit2, href: "/projects" },
    { label: "Raise task/issue", icon: SquarePen, href: "/raise" },
    { label: "Abbreviations", icon: Zap, href: "/abbreviations" },
    { label: "API keys", icon: KeyRound, href: "/keys" },
  ];
  // lead with the module-specific action
  if (path.startsWith("/projects/") && path.length > "/projects/".length)
    return [{ label: "Re-index this project", icon: RefreshCw, event: "phd-reindex" }, { label: "Raise task/issue", icon: SquarePen, href: "/raise" }, ...common.slice(0, 5)];
  if (path.startsWith("/flow")) return [{ label: "New mind-map", icon: Waypoints, event: "phd-new-flow" }, ...common];
  // Boards are auto-created per project — no manual "add board".
  return common;
}

export function AppContextMenu() {
  const path = usePathname();
  const router = useRouter();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    function onCtx(e: MouseEvent) {
      if (e.shiftKey) return;               // Shift+right-click → native menu
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY });
    }
    function onClick() { setMenu(null); }
    document.addEventListener("contextmenu", onCtx);
    document.addEventListener("click", onClick);
    return () => { document.removeEventListener("contextmenu", onCtx); document.removeEventListener("click", onClick); };
  }, []);

  if (!menu) return null;
  const opts = optionsFor(path);
  return (
    <div className="card" style={{ position: "fixed", top: Math.min(menu.y, window.innerHeight - opts.length * 34 - 20), left: Math.min(menu.x, window.innerWidth - 220), zIndex: 900, padding: ".3rem", minWidth: 200, boxShadow: "var(--shadow)" }}>
      {opts.map((o) => (
        <div key={o.label} onMouseDown={(e) => { e.preventDefault(); if (o.href) router.push(o.href); else if (o.event) window.dispatchEvent(new CustomEvent(o.event)); setMenu(null); }}
          style={{ display: "flex", alignItems: "center", gap: ".55rem", padding: ".4rem .55rem", borderRadius: 6, cursor: "pointer", fontSize: ".85rem" }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--sunken)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
          <o.icon size={15} /> {o.label}
        </div>
      ))}
    </div>
  );
}
