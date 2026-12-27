"use client";
import { useEffect, useState } from "react";
import { GCP_ICON_BY_CODE } from "./gcpIcons";

/*
  Render a Google Cloud product icon by its stable CODE (e.g. "gcp:cloud_run").

  >>> WHY a code and not a file: the CODE + NAME are the identity and never change,
  the ARTWORK is replaceable. If Google rebrands a product, the owner uploads new SVG
  art for that code once (Settings → Cloud icons) and EVERY place the code is used —
  every note, every doc, the icon picker — picks it up automatically. Nothing
  references a filename, so nothing breaks and nothing needs re-linking. Users may
  replace the artwork but NOT rename a product (the name is Google's, and renaming
  would break the "Claude picks by name" contract).

  Resolution order: override (uploaded, served from /api/gcp-icons/{code}) → the
  built-in artwork generated from Google's official sets → nothing.
*/

/** Codes whose artwork the owner has overridden — fetched once per page. */
let overridePromise: Promise<Set<string>> | null = null;
function loadOverrides(): Promise<Set<string>> {
  if (!overridePromise) {
    overridePromise = fetch("/api/gcp-icons/overrides")
      .then((r) => (r.ok ? (r.json() as Promise<{ codes?: string[] }>) : Promise.reject(new Error(String(r.status)))))
      .then((j) => new Set(j.codes ?? []))
      .catch(() => { overridePromise = null; return new Set<string>(); });   // not kept: the next icon that is drawn asks again
  }
  return overridePromise;
}
/** Call after uploading/removing an override so open views re-resolve. */
export function invalidateGcpIconOverrides() {
  overridePromise = null;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("phd-gcp-icons-changed"));
}

export function GcpGlyph({ code, size = 40, title }: { code: string; size?: number; title?: string }) {
  const [overridden, setOverridden] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    loadOverrides().then((s) => { if (alive) setOverridden(s.has(code)); });
    const onChange = () => setTick((t) => t + 1);
    window.addEventListener("phd-gcp-icons-changed", onChange);
    return () => { alive = false; window.removeEventListener("phd-gcp-icons-changed", onChange); };
  }, [code, tick]);

  const icon = GCP_ICON_BY_CODE.get(code);
  const label = title ?? icon?.name ?? code;

  // Overridden artwork is user-uploaded → served sandboxed as an image, never inlined.
  if (overridden) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={`/api/gcp-icons/${encodeURIComponent(code)}?v=${tick}`} alt={label} title={label}
      width={size} height={size} className="gcp-glyph" style={{ width: size, height: size }} />;
  }
  if (!icon) return null;
  return (
    <svg viewBox={icon.viewBox} width={size} height={size} role="img" aria-label={label} className="gcp-glyph"
      dangerouslySetInnerHTML={{ __html: icon.body }} />
  );
}
