/** Something is loading. Small, beside the thing that is loading — never in place of the page. */
export function Spinner({ label = "Loading" }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />;
}
