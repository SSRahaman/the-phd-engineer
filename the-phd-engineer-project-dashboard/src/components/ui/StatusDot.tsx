export type DotTone = "ok" | "warn" | "danger" | "muted";

/**
 * A status dot WITH its words — colour is never the only signal.
 * `hideLabel` keeps the words for screen readers and a hover title only (the phone top bar,
 * where there is room for the dot alone).
 */
export function StatusDot({ tone, label, hideLabel = false }: { tone: DotTone; label: string; hideLabel?: boolean }) {
  return (
    <span className="status" title={hideLabel ? label : undefined}>
      <span className={`dot dot-${tone}`} aria-hidden />
      <span className={hideLabel ? "sr-only" : "status-label"}>{label}</span>
    </span>
  );
}
