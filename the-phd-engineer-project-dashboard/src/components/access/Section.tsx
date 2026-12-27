import { useId, type ReactNode } from "react";
import { Spinner } from "../ui/Spinner";

/** A list that could not be read, and the way to ask for it again. `stale`: the rows on the screen were loaded before. */
export function Unread({ error, stale, onRetry }: { error: string; stale: boolean; onRetry: () => void }) {
  return (
    <div className="notice notice-action" role="alert">
      <p>{error}{stale && " You see what was loaded before."}</p>
      <button type="button" className="btn btn-sm" onClick={onRetry}>Try again</button>
    </div>
  );
}

/**
 * One list on the Access page: a panel with a title, at most one action, and the list — or what
 * stands in for it while it loads, when it could not be read, and when it is empty.
 * `failure` is the last action that did not go through; it sits above the panel so it is read
 * before the list it concerns.
 */
export function Section({ title, action, loaded, error, onRetry, failure, isEmpty, empty, children }: {
  title: string;
  action?: ReactNode;
  loaded: boolean;
  /** the list could not be (re)loaded */
  error: string;
  onRetry: () => void;
  failure?: string;
  isEmpty: boolean;
  empty: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const stale = Boolean(error) && !isEmpty;
  const unread = <Unread error={error} stale={stale} onRetry={onRetry} />;
  return (
    <div className="stack-sm">
      {failure && <p className="error-text" role="alert">{failure}</p>}
      {stale && unread}
      <section className="panel" aria-labelledby={id}>
        <div className="panel-header">
          <h2 id={id} className="section-title">{title}</h2>
          {action}
        </div>
        {!loaded ? <p className="cluster muted"><Spinner /> Loading</p>
          : isEmpty ? (error ? unread : empty)
          : children}
      </section>
    </div>
  );
}
