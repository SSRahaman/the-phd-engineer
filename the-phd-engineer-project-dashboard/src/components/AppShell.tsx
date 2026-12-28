"use client";
import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Menu, Search } from "lucide-react";
import { useLive } from "@/lib/useLive";
import { GithubHealthProvider } from "./GithubHealth";
import { useRuntime } from "./RuntimeProvider";
import { toast } from "./Toaster";
import { Drawer } from "./ui/Drawer";
import { watchFocus } from "./ui/keepFocus";
import { watchLimits } from "./ui/fieldLimits";
import { BrandMark } from "./shell/BrandMark";
import { CommandPalette } from "./shell/CommandPalette";
import { DashboardUpdate } from "./shell/DashboardUpdate";
import { LiveIndicator } from "./shell/LiveIndicator";
import { PageWait } from "./shell/PageWait";
import { ServerAway } from "./shell/ServerAway";
import { SidebarNav } from "./shell/SidebarNav";
import { SignedOut } from "./shell/SignedOut";
import { titleFor } from "./shell/nav";

/*
  The shell around every page (docs/ui-spec.md §4, §4b). Three layouts, by WIDTH only:

    > 1024px     the full sidebar
    881–1024px   the same sidebar as a 64px icon rail (labels become tooltips)
    ≤ 880px      no sidebar: a 48px top bar (menu button, section title, live dot); the menu button
                 opens the navigation as a drawer from the left

  The widths live in globals.css; this component renders one sidebar and one top bar and lets the
  media queries choose. The drawer and the command palette are the only parts driven from here.

  >>> WHY the palette's `open` lives here and not inside the palette: three things open it (the key,
  the Search button in the sidebar, the Search button in the top bar) and they sit in different
  places of this tree.

  >>> WHY the pages before sign-in get no shell: a sidebar of links that all bounce to /login is
  a lie about what the visitor can reach. /login and /setup — and any page rendered while sign-in
  is required and nobody is signed in — get the bare page.
*/

const BARE = new Set(["/login", "/setup", "/shared"]);
const OFF_CANVAS = "(max-width: 880px)";

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { authRequired, user } = useRuntime();
  useEffect(watchFocus, []);   // on the pages before sign-in too: a wrong password must not cost the place of the keyboard
  useEffect(watchLimits, []);
  if (BARE.has(pathname) || (authRequired && !user)) return <main id="main" className="shell-bare">{children}</main>;
  return <Shell pathname={pathname}>{children}</Shell>;
}

function Shell({ pathname, children }: { pathname: string; children: ReactNode }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // >>> Opening search from the phone's drawer closes the drawer in the same step: two overlays on
  // a phone is one too many, and the row you pick must land on a page you can see.
  const openSearch = () => { setMenuOpen(false); setSearchOpen(true); };

  /*
    >>> The shell listens on EVERY page, for two reasons: coming back to any page must also tell it of
    a new release (DashboardUpdate), and with live updates on this is where a change made by Claude
    is announced and the indicator tells the truth wherever you are. Only card
    events are announced (a card filed, a card moved to UAT): Claude logs every small step, and a
    toast per log line would bury the page.
    Your own actions are not announced — the control you used already confirmed them.
  */
  useLive({ areas: ["cards"] }, (ev) => {
    if (ev.action === "tell" && ev.text && ev.by === "ai") toast(ev.text, "info");
  });

  // The drawer only exists below the off-canvas width; rotating a tablet past it must not leave it open.
  useEffect(() => {
    const mq = window.matchMedia(OFF_CANVAS);
    const onChange = () => { if (!mq.matches) setMenuOpen(false); };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return (
    <div className="shell">
      <a href="#main" className="btn skip-link">Skip to content</a>
      <aside className="sidebar">
        <SidebarNav pathname={pathname} onSearch={openSearch} />
      </aside>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="Open menu" aria-haspopup="dialog" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>
          <Menu size={18} aria-hidden />
        </button>
        <span className="topbar-title truncate">{titleFor(pathname)}</span>
        <button type="button" className="icon-btn" aria-label="Search" aria-haspopup="dialog" onClick={openSearch}>
          <Search size={18} aria-hidden />
        </button>
        <LiveIndicator compact />
      </header>
      <Drawer open={menuOpen} onClose={() => setMenuOpen(false)} side="left" title={<span className="row"><BrandMark /> PhD Engineer</span>}>
        <SidebarNav pathname={pathname} brand={false} onNavigate={() => setMenuOpen(false)} onSearch={openSearch} />
      </Drawer>
      <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} />
      <PageWait />
      <main id="main" className="shell-main" tabIndex={-1}><DashboardUpdate /><ServerAway /><SignedOut /><GithubHealthProvider>{children}</GithubHealthProvider></main>
    </div>
  );
}
