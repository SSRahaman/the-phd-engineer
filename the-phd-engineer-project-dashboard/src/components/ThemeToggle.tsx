"use client";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { Moon, Sun } from "lucide-react";
import { Tooltip } from "./Tooltip";
import { THEME_COLOR, THEME_KEY } from "./ui/tokens";

/*
  Light / dark. The theme itself is the `data-theme` attribute on <html>:
  the inline script in app/layout.tsx stamps it before first paint (the saved choice, else the OS
  preference), and this button flips it and saves the choice.

  >>> The attribute is the single source of truth — this component only READS it (through
  useSyncExternalStore, so there is no "wrong icon, then the right one" after hydration) and
  writes it on click. It does not decide the initial theme. `ThemeKept` below does, for the one page where
  that script cannot run.
*/

type Theme = "light" | "dark";
const listeners = new Set<() => void>();

const current = (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* private mode: the choice lasts for this page */ }
  // The browser chrome (and an installed app's status bar) follows the choice, not the OS.
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => { m.content = THEME_COLOR[theme]; });
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/**
 * The theme on a page that was not found: the saved choice, else the OS preference, as in app/layout.tsx.
 * >>> WHY: Next sends that page without its frame, React makes the frame in the browser, and a script that React
 * makes does not run. The whole dashboard was light from then on, until a reload.
 */
export function ThemeKept() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme) return;
    let saved: string | null = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch { /* private mode: nothing was saved */ }
    root.dataset.theme = saved === "dark" || saved === "light" ? saved : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    for (const fn of listeners) fn();
  }, []);
  return null;
}

/** `showLabel` renders a labelled button (for a settings row); the default is the icon button in the shell. */
export function ThemeToggle({ showLabel = false }: { showLabel?: boolean }) {
  const theme = useSyncExternalStore<Theme>(subscribe, current, () => "light");
  const next: Theme = theme === "dark" ? "light" : "dark";
  const name = `Use ${next} theme`;
  const icon = theme === "dark" ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />;
  if (showLabel) return <button type="button" className="btn" onClick={() => apply(next)}>{icon} {name}</button>;
  return (
    <Tooltip label={name}>
      <button type="button" className="icon-btn" aria-label={name} onClick={() => apply(next)}>{icon}</button>
    </Tooltip>
  );
}
