import type { Metadata } from "next";
import Link from "next/link";
import { Brain, LayoutDashboard, Waypoints, KanbanSquare, FolderGit2, Zap, HardDrive, Settings, BookOpen, Bot, Trash2, Plug } from "lucide-react";
import "./globals.css";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Toaster } from "@/components/Toaster";
import { AppContextMenu } from "@/components/AppContextMenu";

export const metadata: Metadata = {
  title: "The PhD Engineer",
  description: "The engineer's big-brain dashboard — mind-map, boards, architecture.",
};

/*
  >>> The sidebar is the GLOBAL surface only. "All work" and "Raise task/issue" were dropped from it
  (user directive): both already exist PER PROJECT — the project's "Tasks & Issues" tab lists its work
  and raises new items in place (scoped to the right project, and to the right Frappe app). A global
  duplicate made you pick the project twice. The /work and /raise routes still exist for a direct
  link; they're simply not navigation.
*/
const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/flow", label: "Mind-map", icon: Waypoints },
  { href: "/boards", label: "Boards", icon: KanbanSquare },
  { href: "/projects", label: "Projects", icon: FolderGit2 },
  { href: "/drive", label: "Drive", icon: HardDrive },
  { href: "/ports", label: "Ports", icon: Plug },
  { href: "/claude", label: ".claude", icon: Bot },
  { href: "/abbreviations", label: "Abbreviations", icon: Zap },
  { href: "/guide", label: "Guide", icon: BookOpen },
  { href: "/settings", label: "Settings", icon: Settings },
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <div style={{ display: "flex", minHeight: "100vh" }}>
          <aside style={{ width: 220, borderRight: "1px solid var(--line)", padding: "1rem .75rem", position: "sticky", top: 0, height: "100vh", background: "var(--surface)" }}>
            <Link href="/" style={{ display: "flex", alignItems: "center", gap: ".5rem", fontWeight: 700, padding: ".4rem .5rem 1rem" }}>
              <Brain size={20} color="var(--accent)" /> PhD Engineer
            </Link>
            <nav style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {NAV.map(({ href, label, icon: Icon }) => (
                <Link key={href} href={href} className="btn btn-ghost" style={{ justifyContent: "flex-start" }}>
                  <Icon size={17} /> {label}
                </Link>
              ))}
            </nav>
            {/* Bottom of the sidebar: the Bin (everything deleted, restorable) + the theme toggle. */}
            <div style={{ position: "absolute", bottom: "1rem", left: ".75rem", right: ".75rem", display: "grid", gap: 2 }}>
              <Link href="/bin" className="btn btn-ghost" style={{ justifyContent: "flex-start" }}>
                <Trash2 size={17} /> Bin
              </Link>
              <ThemeToggle />
            </div>
          </aside>
          {/*
            >>> FULL WIDTH, not a centred 1200px column. The old `maxWidth: 1200; margin: 0 auto`
            pinned every page into a narrow strip and left large dead gutters on both sides of a
            wide screen — wasted space on exactly the views that want it most (the board's lanes,
            the projects/mind-map/drive grids, wide tables). `minWidth: 0` keeps flex/grid children
            shrinkable so nothing overflows the viewport; long PROSE still self-limits where it
            matters (a doc's reading column), which is a per-view decision, not a global cap.
          */}
          <main style={{ flex: 1, minWidth: 0, padding: "2rem 2.25rem", width: "100%" }}>
            {children}
          </main>
        </div>
        <Toaster />
        <AppContextMenu />
      </body>
    </html>
  );
}
