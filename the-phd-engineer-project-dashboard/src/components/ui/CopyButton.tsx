"use client";
import { useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Tooltip } from "../Tooltip";

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not a secure context — fall through */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.className = "sr-only";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}

/**
 * Copy `text` to the clipboard. With a `label` it is a small button that says what it copies
 * ("Copy command"); without one it is an icon button named "Copy".
 * It confirms in place ("Copied") for a moment — no toast for something this small.
 */
export function CopyButton({ text, label, name = "Copy" }: { text: string; label?: string; name?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  async function copy() {
    if (!(await copyText(text))) return;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }
  const icon = copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />;
  if (label) {
    return <button type="button" className="btn btn-sm" onClick={copy}>{icon} <span aria-live="polite">{copied ? "Copied" : label}</span></button>;
  }
  return (
    <Tooltip label={copied ? "Copied" : name}>
      <button type="button" className="icon-btn icon-btn-sm" aria-label={copied ? "Copied" : name} onClick={copy}>{icon}</button>
    </Tooltip>
  );
}
