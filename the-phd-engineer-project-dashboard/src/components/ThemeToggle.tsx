"use client";
import { useSyncExternalStore } from "react";
import { Moon, Sun } from "lucide-react";
import { Tooltip } from "./Tooltip";
import { THEME_COLOR, THEME_KEY } from "./ui/tokens";

/*
  Light / dark. The theme itself is the `data-theme` attribute on <html>:
  the inline script in app/layout.tsx stamps it before first paint (the saved choice, else the OS
  preference), and this button flips it and saves the choice.

  >>> The attribute is the single source of truth — this component only READS it (through
  useSyncExternalStore, so there is no "wrong icon, then the right one" after hydration) and
  writes it on click. Nothing here decides the initial theme.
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
