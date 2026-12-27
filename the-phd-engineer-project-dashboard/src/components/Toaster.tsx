"use client";
import { useEffect, useState } from "react";
import { CircleCheck, CircleX, Info, TriangleAlert, X } from "lucide-react";
import { endedNoticeText, readEndedNotice, withoutEndedNotice } from "@/lib/auth/endedNotice";

/*
  Toasts — the house replacement for the browser's native `alert()` (house rule: never a native
  dialog). Call `toast(message, type)` from anywhere; the <Toaster/> mounted once in the layout
  shows it. Top-right on a desktop; along the bottom, above the home indicator, on a phone, and
  there under the head of an open window, whose buttons are at the bottom.

  A toast is announced to a screen reader (errors assertively) and leaves by itself after a few
  seconds — so it is for confirmation, never for something the person must act on.
*/

export type ToastType = "success" | "error" | "warning" | "info";
interface Toast { id: number; msg: string; type: ToastType }

let counter = 0;
export function toast(msg: string, type: ToastType = "info") {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("phd-toast", { detail: { id: ++counter, msg, type } }));
}

const ICON = { success: CircleCheck, error: CircleX, warning: TriangleAlert, info: Info };
const TONE = { success: "toast-ok", error: "toast-danger", warning: "toast-warn", info: "toast-info" };
/** An error stays longer: it usually says what to do next. */
const LIFE_MS = { success: 4000, info: 5000, warning: 6000, error: 8000 };

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    function on(e: Event) {
      const t = (e as CustomEvent<Toast>).detail;
      setItems((p) => [...p.slice(-3), t]);
      setTimeout(() => setItems((p) => p.filter((x) => x.id !== t.id)), LIFE_MS[t.type]);
    }
    window.addEventListener("phd-toast", on);
    // A sign-in that ended older sessions (the workspace's limit) lands with `?signed_out=N`: say so
    // once, and take it off the address so a reload or a copied link does not say it again.
    const ended = readEndedNotice(window.location.search);
    if (ended) {
      window.history.replaceState(window.history.state, "", withoutEndedNotice(window.location.href));
      on(new CustomEvent("phd-toast", { detail: { id: ++counter, msg: endedNoticeText(ended), type: "info" } }));
    }
    return () => window.removeEventListener("phd-toast", on);
  }, []);

  return (
    <div className="toaster" aria-live="polite">
      {items.map((t) => {
        const Icon = ICON[t.type];
        return (
          <div key={t.id} className={`toast ${TONE[t.type]}`} role={t.type === "error" ? "alert" : "status"}>
            <Icon size={16} aria-hidden />
            <span className="grow">{t.msg}</span>
            <button type="button" className="icon-btn icon-btn-sm" aria-label="Dismiss" onClick={() => setItems((p) => p.filter((x) => x.id !== t.id))}><X size={14} /></button>
          </div>
        );
      })}
    </div>
  );
}
