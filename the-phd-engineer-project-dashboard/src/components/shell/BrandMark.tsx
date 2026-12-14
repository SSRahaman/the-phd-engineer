/**
 * The mark: a mortarboard, drawn in the current text colour. The same shape is the app icon
 * (app/icon.svg and the PNGs beside it) — change them together.
 */
export function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden focusable="false">
      <path d="M12 4 22 9l-10 5L2 9z" />
      <path d="M6.5 12.9V16c0 1.5 2.5 2.8 5.5 2.8s5.5-1.3 5.5-2.8v-3.1L12 15.7z" />
      <rect x="20.3" y="9" width="1.4" height="6.2" rx=".7" />
    </svg>
  );
}
