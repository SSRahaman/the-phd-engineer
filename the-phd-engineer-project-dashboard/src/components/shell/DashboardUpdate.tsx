"use client";
import { useEffect, useRef, useState } from "react";
import { useLiveRevision } from "@/lib/useLive";
import { useRuntime } from "../RuntimeProvider";

// >>> Keep the boot revision even when Next refreshes server props. A new bundle needs
// a full navigation. Only untouched tabs can do this without interrupting someone's work.
const interactions = ["input", "change", "keydown", "pointerdown", "paste", "drop", "submit"];
const lastReload = "phd.dashboard.reload";

export function DashboardUpdate() {
  const { revision } = useRuntime();
  const [boot] = useState(revision);
  const live = useLiveRevision();
  const touched = useRef(false);
  const pending = boot && live && boot !== live;

  useEffect(() => {
    const protect = () => { touched.current = true; };
    for (const name of interactions) document.addEventListener(name, protect, true);
    return () => {
      for (const name of interactions) document.removeEventListener(name, protect, true);
    };
  }, []);

  useEffect(() => {
    if (!pending || document.hidden || touched.current) return;
    if (document.querySelector('dialog[open], [role="dialog"], [aria-busy="true"], textarea, [contenteditable="true"], input:focus')) return;
    // A slow rollout or split traffic must never cause an endless reload loop.
    try {
      if (Date.now() - Number(sessionStorage.getItem(lastReload)) < 120_000) return;
      sessionStorage.setItem(lastReload, String(Date.now()));
    } catch { return; }
    window.location.reload();
  }, [pending]);

  if (!pending) return null;
  return (
    <div className="page">
      <div className="notice notice-action" role="status">
        <span><strong>Dashboard update available.</strong> Save any edits before reloading.</span>
        <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>Reload dashboard</button>
      </div>
    </div>
  );
}
