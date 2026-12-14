"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";

/*
  Custom right-click menu: quick navigation from anywhere on a page.

  >>> It steps aside wherever the browser's own menu is the useful one — on a link (open in a new
  tab), in a field or an editor (paste, spellcheck), on an image, over selected text (copy) — and
  on a long-press, which is how a phone selects text. Shift + right-click always gives the native
  menu. Hijacking those would trade real features for a list of links.
*/

interface Opt { label: string; href: string }

const PLACES: Opt[] = [
  { label: "Home", href: "/" },
  { label: "Projects", href: "/projects" },
  { label: "Boards", href: "/boards" },
  { label: "Sessions", href: "/sessions" },
  { label: "Drive", href: "/drive" },
  { label: "Settings", href: "/settings" },
];

const NATIVE = "a, input, textarea, select, img, video, [contenteditable='true'], .phd-rich, pre, code";

export function AppContextMenu() {
  const path = usePathname();
  const router = useRouter();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const opts = PLACES.filter((o) => o.href !== path);

  useEffect(() => {
    function onCtx(e: MouseEvent) {
      if (e.shiftKey || (e as PointerEvent).pointerType === "touch") return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest(NATIVE) || window.getSelection()?.toString()) return;
      e.preventDefault();
      setMenu({ x: Math.min(e.clientX, window.innerWidth - 200), y: Math.min(e.clientY, window.innerHeight - PLACES.length * 34 - 16) });
    }
    const close = () => setMenu(null);
    document.addEventListener("contextmenu", onCtx);
    document.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("contextmenu", onCtx);
      document.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, []);
  useEffect(() => { if (menu) box.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus(); }, [menu]);

  if (!menu) return null;
  function onKey(e: React.KeyboardEvent) {
    const els = [...(box.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); setMenu(null); }
    else if (e.key === "ArrowDown") { e.preventDefault(); els[(i + 1) % els.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); els[(i - 1 + els.length) % els.length]?.focus(); }
  }
  return (
    <div ref={box} className="menu" role="menu" aria-label="Go to" style={{ top: Math.max(8, menu.y), left: Math.max(8, menu.x) }} onKeyDown={onKey}>
      {opts.map((o) => (
        <button key={o.href} type="button" role="menuitem" className="menu-item" onClick={() => { setMenu(null); router.push(o.href); }}>{o.label}</button>
      ))}
    </div>
  );
}
