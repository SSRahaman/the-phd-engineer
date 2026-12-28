"use client";
import Link from "next/link";
import { Search } from "lucide-react";
import { useRuntime } from "../RuntimeProvider";
import { ThemeToggle } from "../ThemeToggle";
import { Tooltip } from "../Tooltip";
import { Kbd } from "../ui/Kbd";
import { BrandMark } from "./BrandMark";
import { useMac } from "./CommandPalette";
import { LiveIndicator } from "./LiveIndicator";
import { UserMenu } from "./UserMenu";
import { NAV_BOTTOM, NAV_GROUPS, isActive, type NavItem } from "./nav";
import { navVisible } from "./navVisible";
import { shortcutLabel } from "./paletteModel";

/**
 * The navigation itself — the same markup in the sidebar, the icon rail (881–1024px, where the
 * labels are hidden by CSS and shown as tooltips) and the phone's left drawer.
 *
 * `onNavigate` lets the drawer close when a link is followed. `onSearch` opens the command palette;
 * the button is the first thing in the navigation, so search is one Tab away from "Skip to content".
 */
export function SidebarNav({ pathname, onNavigate, onSearch, brand = true }: { pathname: string; onNavigate?: () => void; onSearch?: () => void; brand?: boolean }) {
  const runtime = useRuntime();
  const { authRequired, user } = runtime;
  const mac = useMac();
  const offered = (item: NavItem) => navVisible(item, runtime);

  const link = (item: NavItem) => {
    const active = isActive(pathname, item.href);
    return (
      <Tooltip key={item.href} label={item.label} side="right" className="rail-tip">
        <Link href={item.href} className="nav-item" aria-current={active ? "page" : undefined} onClick={onNavigate}>
          <item.icon size={16} aria-hidden />
          <span className="nav-label">{item.label}</span>
        </Link>
      </Tooltip>
    );
  };

  return (
    <div className="sidenav">
      {brand && (
        <Link href="/" className="brand" onClick={onNavigate}>
          <BrandMark /> <span className="brand-name">PhD Engineer</span>
        </Link>
      )}
      {onSearch && (
        <Tooltip label="Search" side="right" className="rail-tip">
          {/* >>> A button that LOOKS like the field it opens. The key is named beside it (and told to
              assistive technology with aria-keyshortcuts), so the shortcut is learned by seeing it. */}
          <button type="button" className="nav-item nav-search" aria-haspopup="dialog" aria-keyshortcuts={mac ? "Meta+K" : "Control+K"} onClick={onSearch}>
            <Search size={16} aria-hidden />
            <span className="nav-label">Search</span>
            <span className="nav-kbd" aria-hidden><Kbd>{shortcutLabel(mac)}</Kbd></span>
          </button>
        </Tooltip>
      )}
      <nav className="sidenav-scroll" aria-label="Main">
        {NAV_GROUPS.map((g) => (
          <div key={g.label ?? "main"} className="sidenav-group" role="group" aria-label={g.label ?? undefined}>
            {g.label && <div className="nav-group-label" aria-hidden>{g.label}</div>}
            {g.items.filter(offered).map(link)}
          </div>
        ))}
      </nav>
      <nav className="sidenav-bottom" aria-label="Workspace">
        {NAV_BOTTOM.filter(offered).map(link)}
      </nav>
      <div className="sidenav-foot">
        <LiveIndicator />
        <span className="grow" />
        <ThemeToggle />
        {/* The menu is about an account, and without sign-in nobody has one. */}
        {authRequired && user && <UserMenu id={user.id} name={user.name} email={user.email} />}
      </div>
    </div>
  );
}
