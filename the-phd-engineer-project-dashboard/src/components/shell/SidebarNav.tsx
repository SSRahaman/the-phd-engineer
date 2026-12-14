"use client";
import Link from "next/link";
import { useRuntime } from "../RuntimeProvider";
import { ThemeToggle } from "../ThemeToggle";
import { Tooltip } from "../Tooltip";
import { BrandMark } from "./BrandMark";
import { LiveIndicator } from "./LiveIndicator";
import { UserMenu } from "./UserMenu";
import { NAV_BOTTOM, NAV_GROUPS, isActive, type NavItem } from "./nav";

/**
 * The navigation itself — the same markup in the sidebar, the icon rail (881–1024px, where the
 * labels are hidden by CSS and shown as tooltips) and the phone's left drawer.
 *
 * `onNavigate` lets the drawer close when a link is followed.
 */
export function SidebarNav({ pathname, onNavigate, brand = true }: { pathname: string; onNavigate?: () => void; brand?: boolean }) {
  const { authRequired, user } = useRuntime();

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
      <nav className="sidenav-scroll" aria-label="Main">
        {NAV_GROUPS.map((g) => (
          <div key={g.label ?? "main"} className="sidenav-group" role="group" aria-label={g.label ?? undefined}>
            {g.label && <div className="nav-group-label" aria-hidden>{g.label}</div>}
            {g.items.map(link)}
          </div>
        ))}
      </nav>
      <nav className="sidenav-bottom" aria-label="Workspace">
        {NAV_BOTTOM.filter((i) => !i.authOnly || authRequired).map(link)}
      </nav>
      <div className="sidenav-foot">
        <LiveIndicator />
        <span className="grow" />
        <ThemeToggle />
        {/* A menu whose only item is "Sign out" has no use when nobody signs in. */}
        {authRequired && user && <UserMenu name={user.name} email={user.email} />}
      </div>
    </div>
  );
}
