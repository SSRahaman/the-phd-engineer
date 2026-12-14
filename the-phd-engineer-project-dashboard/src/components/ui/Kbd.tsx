import type { ReactNode } from "react";

/** A key on the keyboard, in words or letters ("Esc", "Enter") — never a glyph standing in for one. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}
