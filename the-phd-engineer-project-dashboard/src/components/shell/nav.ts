import { Blocks, BookOpen, Cable, Files, FolderGit2, HardDrive, House, KeyRound, Laptop, MessagesSquare, Server, Settings, SquareKanban, Trash2, type LucideIcon } from "lucide-react";

/*
  The navigation — ONE definition, read by the sidebar, the icon rail, the phone drawer and the
  top bar's title.

  >>> RULE: this is the GLOBAL surface only. Anything that belongs to one project lives on that
  project's page. Abbreviations live inside Settings; there is no separate entry.
  >>> RULE: labels are plain nouns in sentence case, and they are also the page titles.
*/

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Only shown when sign-in is on (there is nobody to manage otherwise). */
  authOnly?: boolean;
  /** Only shown where this server has a machine view (`machineViewOn()` in lib/runtime.ts). */
  machineOnly?: boolean;
}
export interface NavGroup { label: string | null; items: NavItem[] }

export const NAV_GROUPS: NavGroup[] = [
  { label: null, items: [
    { href: "/", label: "Home", icon: House },
    { href: "/projects", label: "Projects", icon: FolderGit2 },
    { href: "/boards", label: "Boards", icon: SquareKanban },
  ] },
  { label: "Claude", items: [
    { href: "/sessions", label: "Sessions", icon: MessagesSquare },
    { href: "/devices", label: "Devices", icon: Laptop },
    // The machine this dashboard runs on, beside the devices that sync to it. Whether an entry
    // is offered is decided in ONE place: navVisible.ts.
    { href: "/machine", label: "Machine", icon: Server, machineOnly: true },
    { href: "/skills", label: "Skills", icon: Blocks },
    { href: "/connect", label: "Connect", icon: Cable },
  ] },
  { label: "Library", items: [
    { href: "/drive", label: "Drive", icon: HardDrive },
    { href: "/files", label: "Files", icon: Files },
    { href: "/guide", label: "Guide", icon: BookOpen },
  ] },
];

export const NAV_BOTTOM: NavItem[] = [
  { href: "/access", label: "Access", icon: KeyRound, authOnly: true },
  { href: "/settings", label: "Settings", icon: Settings },
  { href: "/bin", label: "Bin", icon: Trash2 },
];

/** Home is active only on "/"; every other item is active on its route and everything under it. */
export function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/** Routes that sit under a nav item without living under its path. */
const ALSO: Record<string, string> = { "/abbreviations": "Settings", "/activate": "Connect" };

/** The section a path belongs to — what the phone's top bar shows. */
export function titleFor(pathname: string): string {
  const all = [...NAV_GROUPS.flatMap((g) => g.items), ...NAV_BOTTOM];
  return all.find((i) => isActive(pathname, i.href))?.label ?? ALSO[pathname] ?? "PhD Engineer";
}
