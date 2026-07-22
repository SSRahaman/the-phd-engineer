"use client";
import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle, XCircle, Info, X } from "lucide-react";

/*
  Custom animated toasts — the house replacement for the browser's native
  `alert()` (user directive: whole app uses custom alerts, never "127.0.0.1 says…").
  Call `toast(message, type)` from anywhere; the <Toaster/> mounted in the layout
  renders it. Reduced-motion aware.
*/

export type ToastType = "success" | "error" | "warning" | "info";
interface Toast { id: number; msg: string; type: ToastType }

let counter = 0;
export function toast(msg: string, type: ToastType = "info") {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("phd-toast", { detail: { id: ++counter, msg, type } }));
}

const ICON = { success: CheckCircle2, error: XCircle, warning: AlertTriangle, info: Info };
const COLOR = { success: "var(--ok)", error: "var(--danger)", warning: "var(--warn)", info: "var(--accent)" };

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    function on(e: Event) {
      const t = (e as CustomEvent<Toast>).detail;
      setItems((p) => [...p, t]);
      setTimeout(() => setItems((p) => p.filter((x) => x.id !== t.id)), 4000);
    }
    window.addEventListener("phd-toast", on as EventListener);
    return () => window.removeEventListener("phd-toast", on as EventListener);
  }, []);

  return (
    <div style={{ position: "fixed", top: 16, right: 16, zIndex: 1000, display: "grid", gap: ".5rem", maxWidth: 360 }}>
      {items.map((t) => {
        const Icon = ICON[t.type];
        return (
          <div key={t.id} className="card phd-toast" style={{ padding: ".7rem .85rem", display: "flex", alignItems: "flex-start", gap: ".55rem", borderLeft: `3px solid ${COLOR[t.type]}` }}>
            <Icon size={17} color={COLOR[t.type]} style={{ flexShrink: 0, marginTop: 1 }} />
            <span style={{ flex: 1, fontSize: ".85rem" }}>{t.msg}</span>
            <button onClick={() => setItems((p) => p.filter((x) => x.id !== t.id))} className="btn btn-ghost" style={{ padding: 2 }}><X size={14} className="muted" /></button>
          </div>
        );
      })}
    </div>
  );
}
