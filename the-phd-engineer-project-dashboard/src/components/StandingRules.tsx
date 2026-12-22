"use client";
import { MarkdownViewer } from "./MarkdownViewer";

/*
  The rules Claude gets with every SOP and prompt of this project (lib/standingRules.ts).

  >>> WHY closed until asked for: they are long, and the same for every project of a kind. What a
  person comes to these tabs for is their own steps, and on a phone the rules filled the screen.
  >>> No Edit button, because an edited SOP or prompt cannot lose them.
*/
export function StandingRules({ rules }: { rules: string[] }) {
  if (rules.length === 0) return null;
  return (
    <details>
      <summary className="link">Always included in Claude’s instructions ({rules.length})</summary>
      <MarkdownViewer value={rules.join("\n\n")} title="Always included in Claude’s instructions" />
    </details>
  );
}
