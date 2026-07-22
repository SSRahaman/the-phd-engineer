"use client";
import { useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { toast } from "./Toaster";

/*
  Live-change watcher + twinkle bell (user directive: when the AI changes something
  while the UI is open, a ring twinkles and an alert says what happened). Polls the
  in-memory activity feed; new events toast AND pulse the bell + a count badge.
*/

const KIND_TO_TOAST: Record<string, "info" | "success" | "warning"> = { task: "info", issue: "warning", index: "success", flow: "info", board: "info", memory: "info", log: "info" };

export function ActivityBell() {
  const since = useRef(0);
  const [count, setCount] = useState(0);
  const [twinkle, setTwinkle] = useState(false);

  useEffect(() => {
    let alive = true;
    // baseline: learn the latest id WITHOUT replaying history
    fetch("/api/activity?since=0").then((r) => r.json()).then((d) => { since.current = d.lastId || 0; }).catch(() => {});
    const tick = async () => {
      try {
        const d = await fetch(`/api/activity?since=${since.current}`).then((r) => r.json());
        if (alive && Array.isArray(d.events) && d.events.length) {
          for (const e of d.events) toast(e.action, KIND_TO_TOAST[e.kind] || "info");
          setCount((c) => c + d.events.length);
          setTwinkle(true); setTimeout(() => setTwinkle(false), 1600);
        }
        if (d.lastId) since.current = d.lastId;
      } catch { /* offline — try again next tick */ }
    };
    const iv = setInterval(tick, 4000);
    return () => { alive = false; clearInterval(iv); };
  }, []);

  return (
    <button className="btn btn-ghost" style={{ position: "relative", justifyContent: "flex-start", width: "100%" }} onClick={() => setCount(0)} title="Recent activity">
      <span className={twinkle ? "phd-twinkle" : ""} style={{ display: "inline-flex", borderRadius: 999 }}><Bell size={17} color={count ? "var(--accent)" : undefined} /></span>
      Activity
      {count > 0 && <span className="chip" style={{ marginLeft: "auto" }}>{count}</span>}
    </button>
  );
}
