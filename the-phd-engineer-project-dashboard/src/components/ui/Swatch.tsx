/**
 * A project's colour as a small square, beside its name.
 *
 * >>> The ONE place a colour does not come from a token: it is the user's own data (the project's
 * brand colour), so it has to be an inline value. Anything that is not a plain hex colour is
 * ignored and the neutral swatch shows instead — a stored value never reaches CSS unchecked.
 */
export function Swatch({ color }: { color?: string | null }) {
  const hex = color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : null;
  return <span className="swatch" style={hex ? { background: hex } : undefined} aria-hidden />;
}
