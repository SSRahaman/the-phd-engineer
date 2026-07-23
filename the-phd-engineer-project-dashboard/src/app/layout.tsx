import type { Metadata } from "next";
import Link from "next/link";
import { Brain, LayoutDashboard, Waypoints, KanbanSquare, FolderGit2, KeyRound, SquarePen, Zap, HardDrive } from "lucide-react";
import "./globals.css";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Toaster } from "@/components/Toaster";
import { ActivityBell } from "@/components/ActivityBell";
import { AppContextMenu } from "@/components/AppContextMenu";

export const metadata: Metadata = {
  title: "The PhD Engineer",
  description: "The engineer's big-brain dashboard — mind-map, boards, architecture.",
};

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/flow", label: "Mind-map", icon: Waypoints },
  { href: "/boards", label: "Boards", icon: KanbanSquare },
  { href: "/projects", label: "Projects", icon: FolderGit2 },
  { href: "/drive", label: "Drive", icon: HardDrive },
  { href: "/raise", label: "Raise task/issue", icon: SquarePen },
  { href: "/abbreviations", label: "Abbreviations", icon: Zap },
  { href: "/keys", label: "API keys", icon: KeyRound },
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
            <div style={{ position: "absolute", bottom: "1rem", left: ".75rem", right: ".75rem", display: "grid", gap: 2 }}>
              <ActivityBell />
              <ThemeToggle />
            </div>
          </aside>
          <main style={{ flex: 1, padding: "2rem", maxWidth: 1200, margin: "0 auto", width: "100%" }}>
            {children}
          </main>
        </div>
        <Toaster />
        <AppContextMenu />
      </body>
    </html>
  );
}
